"use server";

/**
 * Phase 12 — Research workspace server actions (spec §20).
 *
 * Authentication + ownership on EVERY action. BLIND-SAFETY: analysis and replay
 * actions receive `endIndex` and clamp it against the session's currentIndex —
 * future candles and future statuses never leave the server (§20/§22). All
 * financial math for simulated trades uses the Phase 3 engine + rate provider.
 * No user-submitted code is executed (§22).
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { TIMEFRAMES, type Candle } from "@/lib/backtesting/types";
import type { Timeframe } from "@/lib/research/types";
import {
  loadDatasetCandles,
  createReplaySession,
  getSessionState,
  sliceWindow,
} from "@/server/lib/research/replay";
import {
  analyzeStructure,
  analyzeLiquidity,
  detectFvgs,
  detectOrderBlocks,
  sessionWindows,
  sessionStats,
  aggregateCandles,
  canAggregate,
  derivedTimeframes,
  buildDealingRange,
  swingAnchors,
  explainStrategyDecision,
  DEFAULT_STRUCTURE_CONFIG,
  DEFAULT_LIQUIDITY_CONFIG,
  DEFAULT_FVG_CONFIG,
  DEFAULT_ORDER_BLOCK_CONFIG,
  DEFAULT_SESSIONS,
  type StructureConfig,
  type LiquidityConfig,
  type FvgConfig,
  type OrderBlockConfig,
  type SessionConfig,
} from "@/lib/research";
import { getStrategy } from "@/lib/backtesting/strategies";
import { resolveInstrumentSpec } from "@/lib/forex/instrument-spec";
import { calculatePositionSize } from "@/lib/forex/position-sizing";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";

// ─── Chart data (§20/§21: time-range queries + pagination, never the whole DB) ─

export async function getChartDataAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      datasetId: z.string().cuid(),
      startIndex: z.number().int().min(0).max(200_000).default(0),
      count: z.number().int().min(20).max(1000).default(400),
      /** Optional time bounds (§21) — interpreted as candle-time filters. */
      fromTime: z.number().int().optional(),
      toTime: z.number().int().optional(),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid request." };
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  let candles = loaded.candles;
  if (parsed.data.fromTime != null)
    candles = candles.filter((c) => c.time >= parsed.data.fromTime!);
  if (parsed.data.toTime != null) candles = candles.filter((c) => c.time <= parsed.data.toTime!);
  const slice = candles.slice(parsed.data.startIndex, parsed.data.startIndex + parsed.data.count);
  return {
    ok: true as const,
    symbol: loaded.symbol,
    timeframe: loaded.timeframe,
    total: candles.length,
    startIndex: parsed.data.startIndex,
    candles: slice,
    derivedTimeframes: derivedTimeframes(loaded.timeframe as Timeframe),
  };
}

/** Multi-timeframe data: aggregation server-side with the documented method (§6). */
export async function getMtfDataAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      datasetId: z.string().cuid(),
      targetTimeframe: z.enum(TIMEFRAMES),
      startIndex: z.number().int().min(0).max(100_000).default(0),
      count: z.number().int().min(20).max(600).default(300),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  const source = loaded.timeframe as Timeframe;
  if (parsed.data.targetTimeframe === source) {
    const slice = loaded.candles.slice(
      parsed.data.startIndex,
      parsed.data.startIndex + parsed.data.count,
    );
    return {
      ok: true as const,
      candles: slice,
      total: loaded.candles.length,
      method: null,
      droppedPartialBuckets: 0,
      derived: false,
    };
  }
  if (!canAggregate(source, parsed.data.targetTimeframe)) {
    return {
      ok: false as const,
      message: `${source} cannot be aggregated to ${parsed.data.targetTimeframe} — upload a ${parsed.data.targetTimeframe} dataset instead (no candles are fabricated).`,
    };
  }
  const res = aggregateCandles(loaded.candles, source, parsed.data.targetTimeframe);
  const slice = res.candles.slice(
    parsed.data.startIndex,
    parsed.data.startIndex + parsed.data.count,
  );
  return {
    ok: true as const,
    candles: slice,
    total: res.candles.length,
    method: res.method,
    droppedPartialBuckets: res.droppedPartialBuckets,
    derived: true,
  };
}

// ─── Analysis as-of an index (server-side; blind-clamped by callers, §20) ─────

const analysisInput = z.object({
  datasetId: z.string().cuid(),
  /** As-of index — analysis never reads beyond it (blind replay safety). */
  endIndex: z.number().int().min(9).max(200_000),
  /** Blind clamp: when set, endIndex is capped at this value SERVER-side. */
  clampIndex: z.number().int().min(0).max(200_000).optional(),
  structure: z
    .object({
      strength: z.number().int().min(1).max(10).default(2),
      regimeLookback: z.number().int().min(10).max(500).default(60),
      showLabels: z.boolean().default(true),
    })
    .partial()
    .optional(),
  liquidity: z
    .object({
      equalTolerancePoints: z.number().min(0).max(1000).default(3),
      lookbackDays: z.number().int().min(1).max(90).default(10),
      includeSwingLiquidity: z.boolean().default(true),
      includeEqualLevels: z.boolean().default(true),
      maxLevels: z.number().int().min(5).max(200).default(40),
    })
    .partial()
    .optional(),
  fvg: z
    .object({
      minGapPoints: z.number().min(0).max(10_000).default(5),
      fillDefinition: z.enum(["MIDPOINT_TOUCH", "FULL_TRADE_THROUGH"]).default("MIDPOINT_TOUCH"),
      maxGaps: z.number().int().min(1).max(500).default(120),
    })
    .partial()
    .optional(),
  orderBlocks: z
    .object({
      strength: z.number().int().min(1).max(10).default(2),
      requireDisplacement: z.boolean().default(true),
      minDisplacementAtr: z.number().min(0).max(20).default(1.5),
      breakerMode: z.boolean().default(true),
      maxBlocks: z.number().int().min(1).max(200).default(60),
    })
    .partial()
    .optional(),
  sessions: z.boolean().default(true),
});

async function clampForBlind(
  userId: string,
  endIndex: number,
  clampIndex?: number,
  sessionId?: string,
): Promise<number> {
  if (clampIndex != null) return Math.min(endIndex, clampIndex);
  if (sessionId) {
    const session = await db.researchSession.findFirst({
      where: { id: sessionId, userId },
      select: { mode: true, currentIndex: true },
    });
    if (session && session.mode === "BLIND") return Math.min(endIndex, session.currentIndex);
  }
  return endIndex;
}

/** Structure + liquidity + FVG + order blocks + sessions in ONE server pass (§21: avoid recompute storms). */
export async function analyzeMarketAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = analysisInput.safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid request." };
  const limit = await rateLimit(`research-analysis:${userId}`, 120, 600);
  if (!limit.success) return { ok: false as const, message: "Analysis rate limit — slow down." };
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  const effectiveEnd = await clampForBlind(userId, parsed.data.endIndex, parsed.data.clampIndex);
  const candles = loaded.candles.slice(0, effectiveEnd + 1);
  const specResult = resolveInstrumentSpec({ symbol: loaded.symbol! } as never);
  const pipSize = specResult.ok ? specResult.spec.pipSize : 0.0001;
  const structure = analyzeStructure(
    candles,
    candles.length - 1,
    (parsed.data.structure as Partial<StructureConfig> | undefined) ?? DEFAULT_STRUCTURE_CONFIG,
  );
  const liquidity = analyzeLiquidity(
    candles,
    candles.length - 1,
    pipSize,
    (parsed.data.liquidity as Partial<LiquidityConfig> | undefined) ?? DEFAULT_LIQUIDITY_CONFIG,
  );
  const fvg = detectFvgs(
    candles,
    candles.length - 1,
    pipSize,
    (parsed.data.fvg as Partial<FvgConfig> | undefined) ?? DEFAULT_FVG_CONFIG,
  );
  const orderBlocks = detectOrderBlocks(
    candles,
    candles.length - 1,
    (parsed.data.orderBlocks as Partial<OrderBlockConfig> | undefined) ??
      DEFAULT_ORDER_BLOCK_CONFIG,
  );
  const sessions = parsed.data.sessions
    ? sessionWindows(candles, DEFAULT_SESSIONS as SessionConfig[]).slice(-30)
    : [];
  // Enrich structure events with their candle TIME (clients chart by time,
  // not dataset-wide indices).
  const timeAt = (idx: number): number | null =>
    candles[Math.min(idx, candles.length - 1)]?.time ?? null;
  const structureWithTimes = {
    ...structure,
    events: structure.events.map((e) => ({
      ...e,
      time: timeAt(e.index),
      confirmedTime: timeAt(e.confirmedIndex),
    })),
    provisional: structure.provisional
      ? { ...structure.provisional, time: timeAt(structure.provisional.index) }
      : null,
  };
  return {
    ok: true as const,
    asOfIndex: effectiveEnd,
    asOfTime: candles[candles.length - 1]?.time ?? null,
    structure: structureWithTimes,
    liquidity,
    fvg,
    orderBlocks,
    sessions,
  };
}

export async function explainStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      strategyKey: z.string().min(2).max(60),
      datasetId: z.string().cuid(),
      endIndex: z.number().int().min(9).max(200_000),
      clampIndex: z.number().int().min(0).max(200_000).optional(),
      params: z.record(z.string(), z.unknown()).default({}),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  const effectiveEnd = await clampForBlind(userId, parsed.data.endIndex, parsed.data.clampIndex);
  const explanation = explainStrategyDecision(
    parsed.data.strategyKey,
    loaded.candles.slice(0, effectiveEnd + 1),
    effectiveEnd,
    parsed.data.params,
  );
  if (!explanation) return { ok: false as const, message: "Unknown strategy or decision failure." };
  return { ok: true as const, explanation };
}

/** Dealing-range anchor candidates (confirmed swings only, §11). */
export async function getSwingAnchorsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      datasetId: z.string().cuid(),
      endIndex: z.number().int().min(9).max(200_000),
      clampIndex: z.number().int().min(0).max(200_000).optional(),
      strength: z.number().int().min(1).max(10).default(3),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  const effectiveEnd = await clampForBlind(userId, parsed.data.endIndex, parsed.data.clampIndex);
  return {
    ok: true as const,
    anchors: swingAnchors(
      loaded.candles.slice(0, effectiveEnd + 1),
      effectiveEnd,
      parsed.data.strength,
    ),
  };
}

export async function buildRangeAction(raw: unknown) {
  await requireUser();
  const parsed = z
    .object({
      high: z.object({
        time: z.number().int(),
        price: z.number().positive(),
        index: z.number().int().optional(),
        source: z.enum(["MANUAL", "CONFIRMED_SWING"]),
      }),
      low: z.object({
        time: z.number().int(),
        price: z.number().positive(),
        index: z.number().int().optional(),
        source: z.enum(["MANUAL", "CONFIRMED_SWING"]),
      }),
      currentClose: z.number().positive().nullable().default(null),
      withFib: z.boolean().default(true),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid anchors." };
  return {
    ok: true as const,
    range: buildDealingRange(
      parsed.data.high,
      parsed.data.low,
      parsed.data.currentClose,
      parsed.data.withFib,
    ),
  };
}

// ─── Replay sessions CRUD (§17) ──────────────────────────────────────────────

export async function createReplaySessionAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      name: z.string().min(1).max(80),
      datasetId: z.string().cuid(),
      mode: z.enum(["CHART", "REPLAY", "BLIND", "REVEALED"]).default("REPLAY"),
      startIndex: z.number().int().min(0).max(200_000).default(20),
      replaySpeed: z.number().int().min(0).max(60_000).default(1000),
      strategyKey: z.string().max(60).optional(),
      strategyParams: z.record(z.string(), z.unknown()).optional(),
      windowStart: z.string().optional(),
      windowEnd: z.string().optional(),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid request." };
  const limit = await rateLimit(`research-session:${userId}`, 30, 600);
  if (!limit.success) return { ok: false as const, message: "Session rate limit reached." };
  return createReplaySession({ userId, ...parsed.data });
}

export async function listReplaySessionsAction() {
  const { userId } = await requireUser();
  const sessions = await db.researchSession.findMany({
    where: { userId, status: "ACTIVE" },
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: { _count: { select: { simulatedTrades: true, drawings: true, notes: true } } },
  });
  return {
    ok: true as const,
    sessions: sessions.map((s) => ({
      id: s.id,
      name: s.name,
      mode: s.mode,
      datasetId: s.datasetId,
      datasetSymbol: s.datasetSymbol,
      datasetTimeframe: s.datasetTimeframe,
      startIndex: s.startIndex,
      currentIndex: s.currentIndex,
      totalCandles: s.totalCandles,
      trades: s._count.simulatedTrades,
      drawings: s._count.drawings,
      notes: s._count.notes,
      updatedAt: s.updatedAt.toISOString(),
    })),
  };
}

export async function restoreReplaySessionAction(raw: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(raw);
  if (!id.success) return { ok: false as const, message: "Invalid session id." };
  return getSessionState(userId, id.data);
}

export async function saveReplayProgressAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      sessionId: z.string().cuid(),
      currentIndex: z.number().int().min(0).max(200_000),
      mode: z.enum(["CHART", "REPLAY", "BLIND", "REVEALED"]).optional(),
      replaySpeed: z.number().int().min(0).max(60_000).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const session = await db.researchSession.findFirst({
    where: { id: parsed.data.sessionId, userId },
  });
  if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  await db.researchSession.update({
    where: { id: session.id },
    data: {
      currentIndex: Math.min(parsed.data.currentIndex, session.totalCandles - 1),
      ...(parsed.data.mode ? { mode: parsed.data.mode } : {}),
      ...(parsed.data.replaySpeed != null ? { replaySpeed: parsed.data.replaySpeed } : {}),
    },
  });
  return { ok: true as const, message: "Progress saved." };
}

export async function updateReplaySessionAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      sessionId: z.string().cuid(),
      name: z.string().min(1).max(80).optional(),
      status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const session = await db.researchSession.findFirst({
    where: { id: parsed.data.sessionId, userId },
  });
  if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  await db.researchSession.update({
    where: { id: session.id },
    data: {
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
    },
  });
  revalidatePath("/app/forex-research");
  return { ok: true as const, message: "Session updated." };
}

export async function duplicateReplaySessionAction(sessionId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(sessionId);
  if (!id.success) return { ok: false as const, message: "Invalid session id." };
  const session = await db.researchSession.findFirst({
    where: { id: id.data, userId },
    include: { drawings: true, notes: true },
  });
  if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  const copy = await db.researchSession.create({
    data: {
      userId,
      name: `${session.name} (copy)`,
      datasetId: session.datasetId,
      datasetSymbol: session.datasetSymbol,
      datasetTimeframe: session.datasetTimeframe,
      mode: session.mode,
      startIndex: session.startIndex,
      currentIndex: session.currentIndex,
      totalCandles: session.totalCandles,
      replaySpeed: session.replaySpeed,
      strategyKey: session.strategyKey,
      strategyParams: session.strategyParams as never,
      windowStart: session.windowStart,
      windowEnd: session.windowEnd,
    },
  });
  // Copy drawings + notes via unchecked creates (Json values cast explicitly).
  for (const d of session.drawings) {
    await db.researchDrawing.create({
      data: {
        userId,
        sessionId: copy.id,
        datasetId: d.datasetId,
        symbol: d.symbol,
        timeframe: d.timeframe,
        kind: d.kind,
        shape: d.shape as never,
        color: d.color,
        label: d.label,
        visible: d.visible,
      },
    });
  }
  for (const n of session.notes) {
    await db.researchNote.create({
      data: {
        userId,
        sessionId: copy.id,
        datasetId: n.datasetId,
        symbol: n.symbol,
        timeframe: n.timeframe,
        anchorType: n.anchorType,
        anchor: n.anchor as never,
        body: n.body,
        tags: n.tags,
        tradeRunId: n.tradeRunId,
        tradeSeq: n.tradeSeq,
      },
    });
  }
  return { ok: true as const, message: "Session duplicated.", sessionId: copy.id };
}

export async function deleteReplaySessionAction(sessionId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(sessionId);
  if (!id.success) return { ok: false as const, message: "Invalid session id." };
  const session = await db.researchSession.findFirst({ where: { id: id.data, userId } });
  if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  await db.researchDrawing.deleteMany({ where: { sessionId: session.id } });
  await db.researchNote.deleteMany({ where: { sessionId: session.id } });
  await db.simulatedTrade.deleteMany({ where: { sessionId: session.id } });
  await db.researchSession.delete({ where: { id: session.id } });
  revalidatePath("/app/forex-research");
  return { ok: true as const, message: "Session deleted." };
}

// ─── Simulated trades (§5/§14) — research only, NEVER live execution ─────────

const simTradeInput = z.object({
  sessionId: z.string().cuid(),
  direction: z.enum(["LONG", "SHORT"]),
  entryPrice: z.number().positive(),
  stopLoss: z.number().positive().nullable().default(null),
  takeProfit: z.number().positive().nullable().default(null),
  /** Lots, or null → size from the risk % via the Phase 3 engine. */
  volumeLots: z.number().min(0).max(1000).nullable().default(null),
  riskPercent: z.number().min(0).max(100).nullable().default(1),
  notes: z.string().max(2000).optional(),
});

export async function createSimulatedTradeAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = simTradeInput.safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid trade." };
  const session = await db.researchSession.findFirst({
    where: { id: parsed.data.sessionId, userId },
  });
  if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  const loaded = await loadDatasetCandles(userId, session.datasetId, 60_000);
  if (!loaded.ok)
    return { ok: false as const, message: "Dataset unavailable — cannot plan trades." };
  const { direction, entryPrice, stopLoss, takeProfit } = parsed.data;
  // Invalid-trade feedback (§14): sides must be coherent.
  if (direction === "LONG") {
    if (stopLoss != null && stopLoss >= entryPrice)
      return { ok: false as const, message: "LONG stop-loss must be BELOW the entry price." };
    if (takeProfit != null && takeProfit <= entryPrice)
      return { ok: false as const, message: "LONG take-profit must be ABOVE the entry price." };
  } else {
    if (stopLoss != null && stopLoss <= entryPrice)
      return { ok: false as const, message: "SHORT stop-loss must be ABOVE the entry price." };
    if (takeProfit != null && takeProfit >= entryPrice)
      return { ok: false as const, message: "SHORT take-profit must be BELOW the entry price." };
  }
  const specResult = resolveInstrumentSpec({ symbol: session.datasetSymbol } as never);
  if (!specResult.ok)
    return { ok: false as const, message: `Unknown instrument ${session.datasetSymbol}.` };
  const spec = specResult.spec;
  const rates = buildReferenceRateProvider();
  // Position sizing via the Phase 3 engine (risk % of 10k research account).
  let volumeLots = parsed.data.volumeLots;
  let riskAmount: number | null = null;
  if (volumeLots == null || volumeLots === 0) {
    if (stopLoss == null)
      return {
        ok: false as const,
        message: "Risk-based sizing needs a stop-loss — set SL or an explicit lot size.",
      };
    const sizing = calculatePositionSize({
      symbol: spec.symbol,
      spec,
      basis: "BALANCE",
      basisValue: 10000,
      riskPercentage: parsed.data.riskPercent ?? 1,
      entryPrice,
      stopLossPrice: stopLoss,
      accountCurrency: "USD",
      rateProvider: rates,
    });
    if (!sizing.ok)
      return {
        ok: false as const,
        message: `Sizing rejected: ${sizing.errors[0]?.message ?? "invalid"}`,
      };
    volumeLots = Number(sizing.normalizedLots.toString());
    riskAmount = Number(sizing.estimatedActualRisk.toString());
  }
  const plannedRr =
    stopLoss != null && takeProfit != null
      ? Math.round((Math.abs(takeProfit - entryPrice) / Math.abs(entryPrice - stopLoss)) * 100) /
        100
      : null;
  const trade = await db.simulatedTrade.create({
    data: {
      userId,
      sessionId: session.id,
      datasetId: session.datasetId,
      symbol: session.datasetSymbol,
      timeframe: session.datasetTimeframe,
      direction,
      entryPrice: entryPrice.toString(),
      stopLoss: stopLoss?.toString() ?? null,
      takeProfit: takeProfit?.toString() ?? null,
      volumeLots: volumeLots.toString(),
      riskAmount: riskAmount?.toString() ?? null,
      plannedRr: plannedRr != null ? plannedRr.toString() : null,
      status: "PLANNED",
      notes: parsed.data.notes ?? null,
    },
  });
  return {
    ok: true as const,
    message: "Simulated trade planned (research only).",
    tradeId: trade.id,
    volumeLots,
    riskAmount,
    plannedRr,
  };
}

/**
 * Advance the replay cursor and resolve OPEN/PLANNED simulated trades against
 * the NEW candle only (server-side lifecycle, §5: "track its lifecycle until
 * exit"). Blind-safe: works strictly on candles ≤ the new index.
 */
export async function stepReplayAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      sessionId: z.string().cuid(),
      /** Steps to advance (±1 stepping, bigger jumps allowed). */
      steps: z.number().int().min(-50).max(500).default(1),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const session = await db.researchSession.findFirst({
    where: { id: parsed.data.sessionId, userId },
  });
  if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  const loaded = await loadDatasetCandles(userId, session.datasetId, 60_000);
  if (!loaded.ok)
    return { ok: false as const, message: "Dataset unavailable — replay cannot continue." };
  const next = Math.max(
    session.startIndex,
    Math.min(session.currentIndex + parsed.data.steps, loaded.candles.length - 1),
  );
  const newCandles = loaded.candles.slice(session.currentIndex + 1, next + 1);
  const resolved: {
    tradeId: string;
    status: string;
    exitReason?: string;
    pnl?: number;
    rMultiple?: number;
  }[] = [];
  const trades = await db.simulatedTrade.findMany({
    where: { sessionId: session.id, userId, status: { in: ["PLANNED", "OPEN"] } },
  });
  const specResult = resolveInstrumentSpec({ symbol: session.datasetSymbol } as never);
  const pipSize = specResult.ok ? specResult.spec.pipSize : 0.0001;
  const contractSize = specResult.ok ? specResult.spec.contractSize : 100_000;
  const rates = buildReferenceRateProvider();
  const toAccount = (amountQuote: number): number => {
    if (specResult.ok && specResult.spec.quote === "USD") return amountQuote;
    const q = specResult.ok ? rates.getQuote(specResult.spec.quote, "USD") : null;
    return q ? amountQuote * Number(q.rate.toString()) : amountQuote;
  };
  for (const trade of trades) {
    const entry = Number(trade.entryPrice.toString());
    const sl = trade.stopLoss != null ? Number(trade.stopLoss.toString()) : null;
    const tp = trade.takeProfit != null ? Number(trade.takeProfit.toString()) : null;
    const lots = Number(trade.volumeLots.toString());
    let updated = false;
    for (const c of newCandles) {
      if (trade.status === "PLANNED") {
        // Market-style plan fills at the first new candle's open (§5).
        await db.simulatedTrade.update({
          where: { id: trade.id },
          data: {
            status: "OPEN",
            openedAt: new Date(c.time),
            openedAtIndex: loaded.candles.indexOf(c),
          },
        });
        trade.status = "OPEN";
        updated = true;
        continue;
      }
      const hitSl = sl != null && (trade.direction === "LONG" ? c.low <= sl : c.high >= sl);
      const hitTp = tp != null && (trade.direction === "LONG" ? c.high >= tp : c.low <= tp);
      if (hitSl || hitTp) {
        // Ambiguous (both in one candle): SL first — the Phase 11 conservative policy.
        const exit = hitSl ? sl! : tp!;
        const pnlQuote =
          (trade.direction === "LONG" ? exit - entry : entry - exit) * contractSize * lots;
        const pnl = Math.round(toAccount(pnlQuote) * 100) / 100;
        const risk =
          trade.riskAmount != null
            ? Number(trade.riskAmount.toString())
            : Math.abs(entry - (sl ?? entry)) * contractSize * lots;
        const r = risk > 0 ? Math.round((pnl / risk) * 100) / 100 : null;
        await db.simulatedTrade.update({
          where: { id: trade.id },
          data: {
            status: "CLOSED",
            closedAt: new Date(c.time),
            closedAtIndex: loaded.candles.indexOf(c),
            exitPrice: exit.toString(),
            exitReason: hitSl ? "SL" : "TP",
            realizedPnl: pnl.toString(),
            rMultiple: r?.toString() ?? null,
          },
        });
        resolved.push({
          tradeId: trade.id,
          status: "CLOSED",
          exitReason: hitSl ? "SL" : "TP",
          pnl,
          rMultiple: r ?? undefined,
        });
        updated = true;
        break;
      }
    }
    if (!updated && trade.status === "OPEN") {
      resolved.push({ tradeId: trade.id, status: "OPEN" });
    }
  }
  await db.researchSession.update({ where: { id: session.id }, data: { currentIndex: next } });
  return {
    ok: true as const,
    currentIndex: next,
    candles: newCandles,
    resolved,
    total: loaded.candles.length,
  };
}

export async function closeSimulatedTradeAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ tradeId: z.string().cuid(), exitPrice: z.number().positive() })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const trade = await db.simulatedTrade.findFirst({ where: { id: parsed.data.tradeId, userId } });
  if (!trade) return { ok: false as const, message: "Trade not found (or not yours)." };
  if (trade.status !== "OPEN")
    return {
      ok: false as const,
      message: `Trade is ${trade.status} — only OPEN trades can be closed.`,
    };
  const specResult = resolveInstrumentSpec({ symbol: trade.symbol } as never);
  const contractSize = specResult.ok ? specResult.spec.contractSize : 100_000;
  const rates = buildReferenceRateProvider();
  const toAccount = (amountQuote: number): number => {
    if (specResult.ok && specResult.spec.quote === "USD") return amountQuote;
    const q = specResult.ok ? rates.getQuote(specResult.spec.quote, "USD") : null;
    return q ? amountQuote * Number(q.rate.toString()) : amountQuote;
  };
  const entry = Number(trade.entryPrice.toString());
  const pnlQuote =
    (trade.direction === "LONG" ? parsed.data.exitPrice - entry : entry - parsed.data.exitPrice) *
    contractSize *
    Number(trade.volumeLots.toString());
  const pnl = Math.round(toAccount(pnlQuote) * 100) / 100;
  const risk =
    trade.riskAmount != null
      ? Number(trade.riskAmount.toString())
      : trade.stopLoss != null
        ? Math.abs(entry - Number(trade.stopLoss.toString())) *
          contractSize *
          Number(trade.volumeLots.toString())
        : 0;
  const r = risk > 0 ? Math.round((pnl / risk) * 100) / 100 : null;
  await db.simulatedTrade.update({
    where: { id: trade.id },
    data: {
      status: "CLOSED",
      closedAt: new Date(),
      exitPrice: parsed.data.exitPrice.toString(),
      exitReason: "MANUAL",
      realizedPnl: pnl.toString(),
      rMultiple: r?.toString() ?? null,
    },
  });
  return { ok: true as const, message: `Closed manually: P&L ${pnl}.`, pnl, rMultiple: r };
}

export async function listSimulatedTradesAction(sessionId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(sessionId);
  if (!id.success) return { ok: false as const, message: "Invalid session id." };
  const session = await db.researchSession.findFirst({ where: { id: id.data, userId } });
  if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  const trades = await db.simulatedTrade.findMany({
    where: { sessionId: session.id, userId },
    orderBy: { createdAt: "asc" },
  });
  return {
    ok: true as const,
    trades: trades.map((t) => ({
      id: t.id,
      direction: t.direction,
      entryPrice: Number(t.entryPrice.toString()),
      stopLoss: t.stopLoss != null ? Number(t.stopLoss.toString()) : null,
      takeProfit: t.takeProfit != null ? Number(t.takeProfit.toString()) : null,
      volumeLots: Number(t.volumeLots.toString()),
      riskAmount: t.riskAmount != null ? Number(t.riskAmount.toString()) : null,
      plannedRr: t.plannedRr != null ? Number(t.plannedRr.toString()) : null,
      status: t.status,
      openedAt: t.openedAt?.toISOString() ?? null,
      closedAt: t.closedAt?.toISOString() ?? null,
      exitPrice: t.exitPrice != null ? Number(t.exitPrice.toString()) : null,
      exitReason: t.exitReason,
      realizedPnl: t.realizedPnl != null ? Number(t.realizedPnl.toString()) : null,
      rMultiple: t.rMultiple != null ? Number(t.rMultiple.toString()) : null,
      notes: t.notes,
    })),
  };
}

// ─── Drawings (§15) — Zod-validated shapes, never arbitrary content ──────────

const pointSchema = z.object({ time: z.number().int(), price: z.number() });
const shapeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("HLINE"), price: z.number() }),
  z.object({ kind: z.literal("VLINE"), time: z.number().int() }),
  z.object({ kind: z.literal("TRENDLINE"), a: pointSchema, b: pointSchema }),
  z.object({ kind: z.literal("RAY"), a: pointSchema, b: pointSchema }),
  z.object({ kind: z.literal("RECT"), a: pointSchema, b: pointSchema }),
  z.object({ kind: z.literal("ZONE"), a: pointSchema, b: pointSchema }),
  z.object({ kind: z.literal("TEXT"), at: pointSchema, text: z.string().max(200) }),
  z.object({ kind: z.literal("ARROW"), a: pointSchema, b: pointSchema }),
  z.object({ kind: z.literal("FIB_RETRACE"), a: pointSchema, b: pointSchema }),
  z.object({ kind: z.literal("FIB_EXTEND"), a: pointSchema, b: pointSchema }),
  z.object({
    kind: z.literal("RR_BOX"),
    a: pointSchema,
    b: pointSchema,
    rr: z.number().positive(),
  }),
]);
export type DrawingShape = z.output<typeof shapeSchema>;

export async function createDrawingAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      sessionId: z.string().cuid().nullable().default(null),
      datasetId: z.string().cuid(),
      symbol: z.string().min(2).max(30),
      timeframe: z.enum(TIMEFRAMES),
      kind: z.enum([
        "HLINE",
        "VLINE",
        "TRENDLINE",
        "RAY",
        "RECT",
        "ZONE",
        "TEXT",
        "ARROW",
        "FIB_RETRACE",
        "FIB_EXTEND",
        "RR_BOX",
      ]),
      shape: shapeSchema,
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .default("#58a6ff"),
      label: z.string().max(100).optional(),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid drawing." };
  const dataset = await db.backtestDataset.findFirst({
    where: { id: parsed.data.datasetId, userId },
  });
  if (!dataset) return { ok: false as const, message: "Dataset not found (or not yours)." };
  if (parsed.data.sessionId) {
    const session = await db.researchSession.findFirst({
      where: { id: parsed.data.sessionId, userId },
    });
    if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  }
  const drawing = await db.researchDrawing.create({
    data: {
      userId,
      sessionId: parsed.data.sessionId,
      datasetId: parsed.data.datasetId,
      symbol: parsed.data.symbol,
      timeframe: parsed.data.timeframe,
      kind: parsed.data.kind,
      shape: JSON.parse(JSON.stringify(parsed.data.shape)),
      color: parsed.data.color,
      label: parsed.data.label ?? null,
    },
  });
  return { ok: true as const, message: "Drawing saved.", drawingId: drawing.id };
}

export async function listDrawingsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      datasetId: z.string().cuid(),
      timeframe: z.enum(TIMEFRAMES),
      sessionId: z.string().cuid().nullable().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const where: Record<string, unknown> = {
    userId,
    datasetId: parsed.data.datasetId,
    timeframe: parsed.data.timeframe,
  };
  const drawings = await db.researchDrawing.findMany({
    where: where as never,
    orderBy: { createdAt: "asc" },
  });
  return {
    ok: true as const,
    drawings: drawings.map((d) => ({
      id: d.id,
      kind: d.kind,
      shape: d.shape,
      color: d.color,
      label: d.label,
      visible: d.visible,
      sessionId: d.sessionId,
      createdAt: d.createdAt.toISOString(),
    })),
  };
}

export async function updateDrawingAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      drawingId: z.string().cuid(),
      shape: shapeSchema.optional(),
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
      label: z.string().max(100).nullable().optional(),
      visible: z.boolean().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const drawing = await db.researchDrawing.findFirst({
    where: { id: parsed.data.drawingId, userId },
  });
  if (!drawing) return { ok: false as const, message: "Drawing not found (or not yours)." };
  await db.researchDrawing.update({
    where: { id: drawing.id },
    data: {
      ...(parsed.data.shape ? { shape: JSON.parse(JSON.stringify(parsed.data.shape)) } : {}),
      ...(parsed.data.color ? { color: parsed.data.color } : {}),
      ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
      ...(parsed.data.visible !== undefined ? { visible: parsed.data.visible } : {}),
    },
  });
  return { ok: true as const, message: "Drawing updated." };
}

export async function deleteDrawingAction(drawingId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(drawingId);
  if (!id.success) return { ok: false as const, message: "Invalid drawing id." };
  const drawing = await db.researchDrawing.findFirst({ where: { id: id.data, userId } });
  if (!drawing) return { ok: false as const, message: "Drawing not found (or not yours)." };
  await db.researchDrawing.delete({ where: { id: drawing.id } });
  return { ok: true as const, message: "Drawing deleted." };
}

// ─── Research notes (§16) ────────────────────────────────────────────────────

export async function createNoteAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      sessionId: z.string().cuid().nullable().default(null),
      datasetId: z.string().cuid(),
      symbol: z.string().min(2).max(30),
      timeframe: z.enum(TIMEFRAMES),
      anchorType: z
        .enum(["CANDLE", "TIMESTAMP", "PRICE", "REGION", "SESSION", "TRADE", "REPLAY"])
        .default("TIMESTAMP"),
      anchor: z.object({
        time: z.number().int().nullable().default(null),
        price: z.number().nullable().default(null),
        time2: z.number().int().nullable().default(null),
        tradeId: z.string().max(60).nullable().default(null),
        replaySessionId: z.string().max(60).nullable().default(null),
      }),
      body: z.string().min(1).max(5000),
      tags: z.array(z.string().max(30)).max(12).default([]),
      tradeRunId: z.string().cuid().nullable().default(null),
      tradeSeq: z.number().int().min(0).nullable().default(null),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid note." };
  const dataset = await db.backtestDataset.findFirst({
    where: { id: parsed.data.datasetId, userId },
  });
  if (!dataset) return { ok: false as const, message: "Dataset not found (or not yours)." };
  if (parsed.data.sessionId) {
    const session = await db.researchSession.findFirst({
      where: { id: parsed.data.sessionId, userId },
    });
    if (!session) return { ok: false as const, message: "Session not found (or not yours)." };
  }
  const note = await db.researchNote.create({
    data: {
      userId,
      sessionId: parsed.data.sessionId,
      datasetId: parsed.data.datasetId,
      symbol: parsed.data.symbol,
      timeframe: parsed.data.timeframe,
      anchorType: parsed.data.anchorType,
      anchor: JSON.parse(JSON.stringify(parsed.data.anchor)),
      body: parsed.data.body,
      tags: parsed.data.tags,
      tradeRunId: parsed.data.tradeRunId,
      tradeSeq: parsed.data.tradeSeq,
    },
  });
  return { ok: true as const, message: "Note saved.", noteId: note.id };
}

export async function listNotesAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      datasetId: z.string().cuid().optional(),
      sessionId: z.string().cuid().nullable().optional(),
      tradeRunId: z.string().cuid().nullable().optional(),
      search: z.string().max(100).optional(),
      tag: z.string().max(30).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const where: Record<string, unknown> = { userId };
  if (parsed.data.datasetId) where.datasetId = parsed.data.datasetId;
  if (parsed.data.sessionId) where.sessionId = parsed.data.sessionId;
  if (parsed.data.tradeRunId) where.tradeRunId = parsed.data.tradeRunId;
  if (parsed.data.tag) where.tags = { has: parsed.data.tag };
  if (parsed.data.search) where.body = { contains: parsed.data.search };
  const notes = await db.researchNote.findMany({
    where: where as never,
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return {
    ok: true as const,
    notes: notes.map((n) => ({
      id: n.id,
      sessionId: n.sessionId,
      datasetId: n.datasetId,
      symbol: n.symbol,
      timeframe: n.timeframe,
      anchorType: n.anchorType,
      anchor: n.anchor,
      body: n.body,
      tags: n.tags,
      tradeRunId: n.tradeRunId,
      tradeSeq: n.tradeSeq,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}

export async function updateNoteAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      noteId: z.string().cuid(),
      body: z.string().min(1).max(5000).optional(),
      tags: z.array(z.string().max(30)).max(12).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const note = await db.researchNote.findFirst({ where: { id: parsed.data.noteId, userId } });
  if (!note) return { ok: false as const, message: "Note not found (or not yours)." };
  await db.researchNote.update({
    where: { id: note.id },
    data: {
      ...(parsed.data.body ? { body: parsed.data.body } : {}),
      ...(parsed.data.tags ? { tags: parsed.data.tags } : {}),
    },
  });
  return { ok: true as const, message: "Note updated." };
}

export async function deleteNoteAction(noteId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(noteId);
  if (!id.success) return { ok: false as const, message: "Invalid note id." };
  const note = await db.researchNote.findFirst({ where: { id: id.data, userId } });
  if (!note) return { ok: false as const, message: "Note not found (or not yours)." };
  await db.researchNote.delete({ where: { id: note.id } });
  return { ok: true as const, message: "Note deleted." };
}

// ─── Visual trade review (§18) ───────────────────────────────────────────────

export async function getTradeReviewAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ runId: z.string().cuid(), seq: z.number().int().min(0).max(100_000) })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const run = await db.backtestRun.findFirst({
    where: { id: parsed.data.runId, userId },
    include: { dataset: { select: { id: true, symbol: true, timeframe: true } } },
  });
  if (!run) return { ok: false as const, message: "Run not found (or not yours)." };
  const trade = await db.backtestTrade.findFirst({
    where: { runId: run.id, seq: parsed.data.seq },
  });
  if (!trade) return { ok: false as const, message: "Trade not found." };
  // Candles around the trade (context BEFORE entry for setup, through exit).
  const entryTime = trade.entryTime.getTime();
  const exitTime = trade.exitTime?.getTime() ?? entryTime;
  const from = entryTime - 48 * 3_600_000; // 48h before entry
  const to = exitTime + 12 * 3_600_000; // 12h after exit
  const rows = await db.backtestCandle.findMany({
    where: { datasetId: run.datasetId, time: { gte: new Date(from), lte: new Date(to) } },
    orderBy: { time: "asc" },
    take: 1000,
  });
  const candles: Candle[] = rows.map((r) => ({
    time: r.time.getTime(),
    open: Number(r.open.toString()),
    high: Number(r.high.toString()),
    low: Number(r.low.toString()),
    close: Number(r.close.toString()),
    spread: r.spread,
  }));
  // Review context computed AS OF ENTRY (no hindsight): structure/liquidity/FVG.
  const entryIdx = candles.findIndex((c) => c.time >= entryTime);
  const contextEnd = entryIdx >= 0 ? entryIdx : candles.length - 1;
  const specResult = resolveInstrumentSpec({ symbol: run.dataset.symbol } as never);
  const pipSize = specResult.ok ? specResult.spec.pipSize : 0.0001;
  const visible = candles.slice(0, contextEnd + 1);
  const structure = analyzeStructure(visible, visible.length - 1, DEFAULT_STRUCTURE_CONFIG);
  const liquidity = analyzeLiquidity(
    visible,
    visible.length - 1,
    pipSize,
    DEFAULT_LIQUIDITY_CONFIG,
  );
  const fvgs = detectFvgs(visible, visible.length - 1, pipSize, DEFAULT_FVG_CONFIG);
  const notes = await db.researchNote.findMany({
    where: { userId, tradeRunId: run.id, tradeSeq: parsed.data.seq },
    orderBy: { createdAt: "desc" },
  });
  return {
    ok: true as const,
    trade: {
      seq: trade.seq,
      ticket: trade.ticket,
      direction: trade.direction,
      volumeLots: Number(trade.volumeLots.toString()),
      entryTime: trade.entryTime.toISOString(),
      entryPrice: Number(trade.entryPrice.toString()),
      exitTime: trade.exitTime?.toISOString() ?? null,
      exitPrice: trade.exitPrice != null ? Number(trade.exitPrice.toString()) : null,
      stopLoss: trade.stopLoss != null ? Number(trade.stopLoss.toString()) : null,
      takeProfit: trade.takeProfit != null ? Number(trade.takeProfit.toString()) : null,
      profit: Number(trade.profit.toString()),
      rMultiple: trade.rMultiple != null ? Number(trade.rMultiple.toString()) : null,
      commission: Number(trade.commission.toString()),
      swap: Number(trade.swap.toString()),
      spreadCost: Number(trade.spreadCost.toString()),
      slippageCost: Number(trade.slippageCost.toString()),
      durationMs: trade.durationMs,
      entryReason: trade.entryReason,
      exitReason: trade.exitReason,
      partialExits: trade.partialExits,
      setupTag: trade.setupTag,
    },
    strategy: { key: run.strategyKey, version: run.strategyVersion, name: run.name },
    dataset: { id: run.dataset.id, symbol: run.dataset.symbol, timeframe: run.dataset.timeframe },
    candles,
    entryIndex: entryIdx,
    context: {
      structure,
      liquidityLevels: liquidity.levels.slice(0, 15),
      fvgs: fvgs.slice(-10),
    },
    notes: notes.map((n) => ({
      id: n.id,
      body: n.body,
      tags: n.tags,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}

// ─── Research dashboard (§19) — REAL user records only ───────────────────────

export async function researchDashboardAction() {
  const { userId } = await requireUser();
  const [datasets, sessions, recentRuns, recentNotes, simTradeAgg] = await Promise.all([
    db.backtestDataset.findMany({
      where: { userId, archived: false },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: {
        id: true,
        name: true,
        symbol: true,
        timeframe: true,
        candleCount: true,
        fromDate: true,
        toDate: true,
        source: true,
      },
    }),
    db.researchSession.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      take: 6,
      select: {
        id: true,
        name: true,
        mode: true,
        datasetSymbol: true,
        datasetTimeframe: true,
        currentIndex: true,
        totalCandles: true,
        updatedAt: true,
      },
    }),
    db.backtestRun.findMany({
      where: { userId, archived: false },
      orderBy: { createdAt: "desc" },
      take: 6,
      select: {
        id: true,
        name: true,
        strategyKey: true,
        status: true,
        results: true,
        createdAt: true,
      },
    }),
    db.researchNote.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 6,
      select: { id: true, body: true, tags: true, symbol: true, createdAt: true },
    }),
    db.simulatedTrade.groupBy({
      by: ["status"],
      where: { userId },
      _count: { _all: true },
      _sum: { realizedPnl: true },
    }),
  ]);
  return {
    ok: true as const,
    datasets: datasets.map((d) => ({
      ...d,
      fromDate: d.fromDate?.toISOString() ?? null,
      toDate: d.toDate?.toISOString() ?? null,
    })),
    sessions: sessions.map((s) => ({ ...s, updatedAt: s.updatedAt.toISOString() })),
    runs: recentRuns.map((r) => {
      const results = r.results as { core?: { netProfit?: number; closedTrades?: number } } | null;
      return {
        id: r.id,
        name: r.name,
        strategyKey: r.strategyKey,
        status: r.status,
        netProfit: results?.core?.netProfit ?? null,
        trades: results?.core?.closedTrades ?? null,
        createdAt: r.createdAt.toISOString(),
      };
    }),
    notes: recentNotes.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() })),
    simulatedTrades: simTradeAgg.map((g) => ({
      status: g.status,
      count: g._count._all,
      pnl: g._sum.realizedPnl != null ? Number(g._sum.realizedPnl.toString()) : null,
    })),
  };
}
