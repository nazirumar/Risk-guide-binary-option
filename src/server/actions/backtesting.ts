"use server";

/**
 * Phase 11 — Backtesting server actions (spec §18).
 *
 * Authentication + ownership on EVERY action; all metrics computed server-side
 * (client-submitted performance numbers are never trusted); resource limits on
 * datasets, runs and optimization; CSV injection-safe exports (§19).
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { TIMEFRAMES } from "@/lib/backtesting/types";
import type { AnalyticsResult } from "@/lib/backtesting/analytics";
import type { DataQualityReport } from "@/lib/backtesting/data-quality";
import {
  previewCsv,
  importCsvDataset,
  importMt5Dataset,
  listDatasets,
  deleteDataset,
  loadCandles,
} from "@/server/lib/backtesting/datasets";
import { executeBacktest, listRuns, comparisonWarnings } from "@/server/lib/backtesting/runner";
import { STRATEGY_REGISTRY, getStrategy } from "@/lib/backtesting/strategies";
import {
  optimizationRequestSchema,
  buildGrid,
  parameterStability,
  OVERFITTING_WARNINGS,
  MAX_COMBINATIONS,
} from "@/lib/backtesting/optimization";
import { runSimulation } from "@/lib/backtesting/simulator";
import { computeAnalytics, tradesToCsv } from "@/lib/backtesting/analytics";
import { resolveInstrumentSpec } from "@/lib/forex/instrument-spec";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import type { BacktestConfig } from "@/lib/backtesting/types";
import type { SimulationOutput } from "@/lib/backtesting/types";

// ─── Strategy catalog (§7) ───────────────────────────────────────────────────

export async function listStrategiesAction() {
  await requireUser();
  return {
    ok: true as const,
    strategies: Object.values(STRATEGY_REGISTRY).map((s) => ({
      key: s.key,
      name: s.name,
      description: s.description,
      version: s.version,
      defaultParams: s.defaultParams,
    })),
  };
}

// ─── Datasets (§5) ───────────────────────────────────────────────────────────

export async function previewCsvDatasetAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      csv: z.string().min(10),
      symbol: z.string().min(2).max(30),
      timeframe: z.enum(TIMEFRAMES),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  const limit = await rateLimit(`bt-preview:${userId}`, 20, 600);
  if (!limit.success)
    return { ok: false as const, message: "Rate limit reached — try again shortly." };
  const { parse, quality } = previewCsv(parsed.data.csv, parsed.data.symbol, parsed.data.timeframe);
  return {
    ok: parse.candles.length > 0,
    message: parse.candles.length
      ? `${parse.candles.length} valid candles parsed (${parse.errors.length} rejected rows).`
      : (parse.errors[0]?.message ?? "No candles parsed."),
    candleCount: parse.candles.length,
    rejectedRows: parse.errors.length,
    errors: parse.errors.slice(0, 50),
    mapping: parse.mapping,
    sampleRows: parse.sampleRows,
    quality,
    fromDate: parse.candles.length ? new Date(parse.candles[0].time).toISOString() : null,
    toDate: parse.candles.length
      ? new Date(parse.candles[parse.candles.length - 1].time).toISOString()
      : null,
  };
}

export async function importCsvDatasetAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      name: z.string().min(1).max(80),
      symbol: z.string().min(2).max(30),
      timeframe: z.enum(TIMEFRAMES),
      csv: z.string().min(10),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  const limit = await rateLimit(`bt-import:${userId}`, 10, 600);
  if (!limit.success)
    return { ok: false as const, message: "Import rate limit reached — try again shortly." };
  const result = await importCsvDataset({
    userId,
    name: parsed.data.name,
    symbol: parsed.data.symbol,
    timeframe: parsed.data.timeframe,
    content: parsed.data.csv,
  });
  revalidatePath("/app/forex-backtesting");
  return result;
}

export async function importMt5DatasetAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      name: z.string().min(1).max(80),
      connectionId: z.string().cuid(),
      symbol: z.string().min(2).max(30),
      timeframe: z.enum(TIMEFRAMES),
      startDate: z.string(),
      endDate: z.string(),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  const limit = await rateLimit(`bt-mt5import:${userId}`, 10, 600);
  if (!limit.success)
    return { ok: false as const, message: "Import rate limit reached — try again shortly." };
  const result = await importMt5Dataset({ userId, ...parsed.data });
  revalidatePath("/app/forex-backtesting");
  return result;
}

export async function listDatasetsAction() {
  const { userId } = await requireUser();
  const datasets = await listDatasets(userId);
  const connections = await db.mt5Connection.findMany({
    where: { userId },
    select: { id: true, name: true },
    orderBy: { createdAt: "desc" },
  });
  return { ok: true as const, datasets, connections };
}

export async function deleteDatasetAction(datasetId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(datasetId);
  if (!id.success) return { ok: false as const, message: "Invalid dataset id." };
  const result = await deleteDataset(userId, id.data);
  revalidatePath("/app/forex-backtesting");
  return result;
}

// ─── Runs (§6/§17/§18) ───────────────────────────────────────────────────────

export async function createBacktestRunAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ name: z.string().min(1).max(80), config: z.unknown() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`bt-run:${userId}`, 20, 600);
  if (!limit.success)
    return { ok: false as const, message: "Run rate limit reached — try again shortly." };
  const result = await executeBacktest({
    userId,
    config: parsed.data.config,
    name: parsed.data.name,
  });
  revalidatePath("/app/forex-backtesting");
  return result;
}

export async function listRunsAction() {
  const { userId } = await requireUser();
  return { ok: true as const, runs: await listRuns(userId) };
}

export async function getRunAction(runId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(runId);
  if (!id.success) return { ok: false as const, message: "Invalid run id." };
  const run = await db.backtestRun.findFirst({
    where: { id: id.data, userId },
    include: {
      dataset: {
        select: { name: true, symbol: true, timeframe: true, source: true, qualityReport: true },
      },
    },
  });
  if (!run) return { ok: false as const, message: "Run not found (or not yours)." };
  const equityPoints = await db.backtestEquityPoint.findMany({
    where: { runId: run.id },
    orderBy: { seq: "asc" },
  });
  return {
    ok: true as const,
    run: {
      id: run.id,
      name: run.name,
      status: run.status,
      strategyKey: run.strategyKey,
      strategyVersion: run.strategyVersion,
      config: run.configSnapshot as BacktestConfig,
      results: run.results as AnalyticsResult | null,
      assumptions: run.assumptions,
      warnings: run.warnings,
      dataQuality: run.dataQuality,
      error: run.error,
      createdAt: run.createdAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      dataset: {
        name: run.dataset.name,
        symbol: run.dataset.symbol,
        timeframe: run.dataset.timeframe,
        source: run.dataset.source,
        qualityReport: run.dataset.qualityReport as DataQualityReport | null,
      },
    },
    equityCurve: equityPoints.map((p) => ({
      time: p.time.toISOString(),
      equity: Number(p.equity.toString()),
      balance: Number(p.balance.toString()),
      drawdownPercent: Number(p.drawdown.toString()),
    })),
  };
}

export async function getRunTradesAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      runId: z.string().cuid(),
      page: z.number().int().min(1).max(2000).default(1),
      pageSize: z.number().int().min(1).max(100).default(25),
      direction: z.enum(["LONG", "SHORT"]).optional(),
      outcome: z.enum(["WIN", "LOSS", "BE"]).optional(),
      setup: z.string().max(60).optional(),
      sortBy: z.enum(["seq", "profit", "rMultiple", "durationMs"]).default("seq"),
      sortDir: z.enum(["asc", "desc"]).default("asc"),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid filters." };
  const run = await db.backtestRun.findFirst({
    where: { id: parsed.data.runId, userId },
    select: { id: true },
  });
  if (!run) return { ok: false as const, message: "Run not found (or not yours)." };
  const where: Record<string, unknown> = { runId: run.id };
  if (parsed.data.direction) where.direction = parsed.data.direction;
  if (parsed.data.setup) where.setupTag = parsed.data.setup;
  if (parsed.data.outcome === "WIN") where.profit = { gt: 0 };
  if (parsed.data.outcome === "LOSS") where.profit = { lt: 0 };
  if (parsed.data.outcome === "BE") where.profit = 0;
  const orderBy =
    parsed.data.sortBy === "seq"
      ? { seq: parsed.data.sortDir }
      : { [parsed.data.sortBy]: parsed.data.sortDir };
  const [rows, total] = await Promise.all([
    db.backtestTrade.findMany({
      where: where as never,
      orderBy: orderBy as never,
      skip: (parsed.data.page - 1) * parsed.data.pageSize,
      take: parsed.data.pageSize,
    }),
    db.backtestTrade.count({ where: where as never }),
  ]);
  return {
    ok: true as const,
    total,
    page: parsed.data.page,
    trades: rows.map((t) => ({
      id: t.id,
      seq: t.seq,
      ticket: t.ticket,
      direction: t.direction,
      volumeLots: Number(t.volumeLots.toString()),
      entryTime: t.entryTime.toISOString(),
      entryPrice: Number(t.entryPrice.toString()),
      exitTime: t.exitTime?.toISOString() ?? null,
      exitPrice: t.exitPrice != null ? Number(t.exitPrice.toString()) : null,
      stopLoss: t.stopLoss != null ? Number(t.stopLoss.toString()) : null,
      takeProfit: t.takeProfit != null ? Number(t.takeProfit.toString()) : null,
      profit: Number(t.profit.toString()),
      commission: Number(t.commission.toString()),
      swap: Number(t.swap.toString()),
      spreadCost: Number(t.spreadCost.toString()),
      slippageCost: Number(t.slippageCost.toString()),
      rMultiple: t.rMultiple != null ? Number(t.rMultiple.toString()) : null,
      status: t.status,
      entryReason: t.entryReason,
      exitReason: t.exitReason,
      partialExits: t.partialExits,
      durationMs: t.durationMs,
      setupTag: t.setupTag,
    })),
  };
}

export async function renameRunAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ runId: z.string().cuid(), name: z.string().min(1).max(80) })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid input." };
  const run = await db.backtestRun.findFirst({ where: { id: parsed.data.runId, userId } });
  if (!run) return { ok: false as const, message: "Run not found (or not yours)." };
  await db.backtestRun.update({ where: { id: run.id }, data: { name: parsed.data.name } });
  revalidatePath("/app/forex-backtesting");
  return { ok: true as const, message: "Renamed." };
}

export async function deleteRunAction(runId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(runId);
  if (!id.success) return { ok: false as const, message: "Invalid run id." };
  const run = await db.backtestRun.findFirst({ where: { id: id.data, userId } });
  if (!run) return { ok: false as const, message: "Run not found (or not yours)." };
  await db.backtestTrade.deleteMany({ where: { runId: run.id } });
  await db.backtestEquityPoint.deleteMany({ where: { runId: run.id } });
  await db.backtestRun.delete({ where: { id: run.id } });
  revalidatePath("/app/forex-backtesting");
  return { ok: true as const, message: "Run deleted." };
}

export async function archiveRunAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ runId: z.string().cuid(), archived: z.boolean() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid input." };
  const run = await db.backtestRun.findFirst({ where: { id: parsed.data.runId, userId } });
  if (!run) return { ok: false as const, message: "Run not found (or not yours)." };
  await db.backtestRun.update({ where: { id: run.id }, data: { archived: parsed.data.archived } });
  revalidatePath("/app/forex-backtesting");
  return { ok: true as const, message: parsed.data.archived ? "Archived." : "Restored." };
}

export async function exportRunCsvAction(runId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(runId);
  if (!id.success) return { ok: false as const, message: "Invalid run id." };
  const run = await db.backtestRun.findFirst({
    where: { id: id.data, userId },
    select: { id: true, name: true },
  });
  if (!run) return { ok: false as const, message: "Run not found (or not yours)." };
  const trades = await db.backtestTrade.findMany({
    where: { runId: run.id },
    orderBy: { seq: "asc" },
  });
  const csv = tradesToCsv(
    trades.map((t) => ({
      seq: t.seq,
      ticket: t.ticket,
      direction: t.direction as "LONG" | "SHORT",
      volumeLots: Number(t.volumeLots.toString()),
      entryTime: t.entryTime.getTime(),
      entryPrice: Number(t.entryPrice.toString()),
      exitTime: t.exitTime?.getTime() ?? null,
      exitPrice: t.exitPrice != null ? Number(t.exitPrice.toString()) : null,
      stopLoss: t.stopLoss != null ? Number(t.stopLoss.toString()) : null,
      takeProfit: t.takeProfit != null ? Number(t.takeProfit.toString()) : null,
      profit: Number(t.profit.toString()),
      grossProfit: Number(t.grossProfit.toString()),
      commission: Number(t.commission.toString()),
      swap: Number(t.swap.toString()),
      spreadCost: Number(t.spreadCost.toString()),
      slippageCost: Number(t.slippageCost.toString()),
      rMultiple: t.rMultiple != null ? Number(t.rMultiple.toString()) : null,
      status: t.status as "OPEN" | "CLOSED",
      entryReason: t.entryReason ?? "",
      exitReason: t.exitReason,
      partialExits: t.partialExits,
      durationMs: t.durationMs,
      setupTag: t.setupTag ?? undefined,
    })),
  );
  return {
    ok: true as const,
    filename: `${run.name.replace(/[^a-z0-9_-]+/gi, "_")}-trades.csv`,
    csv,
  };
}

// ─── Comparison (§15) ────────────────────────────────────────────────────────

export async function compareRunsAction(runIds: unknown) {
  const { userId } = await requireUser();
  const ids = z.array(z.string().cuid()).min(2).max(6).safeParse(runIds);
  if (!ids.success) return { ok: false as const, message: "Select 2–6 runs to compare." };
  const runs = await db.backtestRun.findMany({
    where: { id: { in: ids.data }, userId },
    include: { dataset: { select: { source: true } } },
  });
  if (runs.length < 2) return { ok: false as const, message: "Runs not found (or not yours)." };
  const summaries = runs.map((r) => ({
    id: r.id,
    name: r.name,
    strategyKey: r.strategyKey,
    results: r.results as AnalyticsResult | null,
    config: r.configSnapshot as BacktestConfig,
    datasetSource: r.dataset.source,
    costSummary: (r.results as AnalyticsResult | null)?.costSummary ?? null,
  }));
  const warnings = comparisonWarnings(
    summaries.map((s) => ({ config: s.config, datasetSource: s.datasetSource })),
  );
  return {
    ok: true as const,
    runs: summaries.map((s) => ({
      id: s.id,
      name: s.name,
      strategyKey: s.strategyKey,
      netProfit: s.results?.core.netProfit ?? null,
      returnPercent: s.results?.core.returnOnInitialCapitalPercent ?? null,
      profitFactor: s.results?.core.profitFactor ?? null,
      winRatePercent: s.results?.core.winRatePercent ?? null,
      expectancy: s.results?.core.expectancy ?? null,
      maxDrawdownPercent: s.results?.core.maxDrawdownPercent ?? null,
      averageR: s.results?.core.averageR ?? null,
      totalTrades: s.results?.core.closedTrades ?? null,
      costImpact: s.results?.costSummary.total ?? null,
      losingStreaks: s.results?.behavior.maxConsecutiveLosses ?? null,
      monthly: s.results?.monthlyReturns ?? null,
      trades: s.results?.core.closedTrades ?? 0,
    })),
    warnings,
    note: "No single metric crowns a winner — judge net return WITH drawdown, expectancy, cost impact and consistency together (§15).",
  };
}

// ─── Replay (§14) — future candles are NEVER sent past the current index ─────

export async function getReplayDataAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      datasetId: z.string().cuid(),
      endIndex: z.number().int().min(9).max(200_000),
      window: z.number().int().min(50).max(600).default(220),
      strategyKey: z.string().max(60).optional(),
      params: z.record(z.string(), z.unknown()).optional(),
    })
    .safeParse(raw);
  if (!parsed.success)
    return {
      ok: false as const,
      message: parsed.error.issues[0]?.message ?? "Invalid replay request.",
    };
  const loaded = await loadCandles({
    userId,
    datasetId: parsed.data.datasetId,
    maxCandles: 60_000,
  });
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset not found." };
  const end = Math.min(parsed.data.endIndex, loaded.candles.length - 1);
  const start = Math.max(0, end - parsed.data.window + 1);
  const visible = loaded.candles.slice(start, end + 1); // [start..end] ONLY — no future
  let decision: { action: string; reason: string; stopLoss?: number; takeProfit?: number } | null =
    null;
  if (parsed.data.strategyKey) {
    const strategy = getStrategy(parsed.data.strategyKey);
    if (strategy) {
      const paramsResult = strategy.paramsSchema.safeParse({
        ...strategy.defaultParams,
        ...(parsed.data.params ?? {}),
      });
      const params = paramsResult.success
        ? (paramsResult.data as Record<string, unknown>)
        : strategy.defaultParams;
      const indicators: Record<string, (number | null)[]> = {};
      for (const name of strategy.indicators) {
        const { computeIndicator } = await import("@/lib/backtesting/strategies");
        indicators[name] = computeIndicator(name, visible, params) ?? [];
      }
      const specResult = resolveInstrumentSpec({ symbol: loaded.dataset!.symbol } as never);
      try {
        const d = strategy.decide({
          candles: visible,
          index: visible.length - 1,
          indicators,
          account: { balance: 10000, equity: 10000 },
          openPositions: [],
          instrument: {
            symbol: loaded.dataset!.symbol,
            pipSize: specResult.ok ? specResult.spec.pipSize : 0.0001,
          },
          params,
        });
        decision = {
          action: d.action,
          reason: d.reason,
          stopLoss: d.stopLoss,
          takeProfit: d.takeProfit,
        };
      } catch {
        decision = null;
      }
    }
  }
  return {
    ok: true as const,
    dataset: {
      id: loaded.dataset!.id,
      symbol: loaded.dataset!.symbol,
      timeframe: loaded.dataset!.timeframe,
      source: loaded.dataset!.source,
    },
    totalCandles: loaded.candles.length,
    startIndex: start,
    endIndex: end,
    candles: visible,
    decision,
  };
}

// ─── Optimization (§16) — bounded, resumable, cancellable ────────────────────

export async function createOptimizationJobAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = optimizationRequestSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false as const,
      message: parsed.error.issues[0]?.message ?? "Invalid optimization request.",
    };
  const limit = await rateLimit(`bt-opt:${userId}`, 5, 3600);
  if (!limit.success)
    return { ok: false as const, message: "Optimization rate limit reached (5 per hour)." };
  const strategy = getStrategy(parsed.data.strategyKey);
  if (!strategy) return { ok: false as const, message: "Unknown strategy." };
  const dataset = await db.backtestDataset.findFirst({
    where: { id: parsed.data.datasetId, userId, archived: false },
  });
  if (!dataset) return { ok: false as const, message: "Dataset not found (or not yours)." };
  let grid: Record<string, number>[] = [];
  let capped = false;
  try {
    const built = buildGrid(parsed.data.params);
    grid = built.combos;
    capped = built.capped;
  } catch (err) {
    return { ok: false as const, message: err instanceof Error ? err.message : "Invalid grid." };
  }
  const job = await db.backtestOptimizationJob.create({
    data: {
      userId,
      name: `${strategy.name} — ${dataset.symbol} ${dataset.timeframe}`,
      strategyKey: parsed.data.strategyKey,
      datasetId: parsed.data.datasetId,
      baseConfig: JSON.parse(
        JSON.stringify({
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          inSampleEnd: parsed.data.inSampleEnd,
          dataset: { symbol: dataset.symbol, timeframe: dataset.timeframe },
        }),
      ),
      status: "QUEUED",
      combosTotal: grid.length,
      paramGrid: JSON.parse(JSON.stringify(parsed.data.params)),
    },
  });
  return {
    ok: true as const,
    jobId: job.id,
    combosTotal: grid.length,
    capped,
    warnings: OVERFITTING_WARNINGS,
    message: `Job created: ${grid.length} combination(s)${capped ? ` (capped at ${MAX_COMBINATIONS})` : ""}. Run it in chunks from the job panel.`,
  };
}

/**
 * Execute up to `chunkCombos` combinations (or until the time budget). The
 * client loops this action until the job is COMPLETED/PAUSED — bounded work
 * per request (§16/§18: prevent runaway jobs), cancellable between combos.
 */
export async function runOptimizationChunkAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ jobId: z.string().cuid(), chunkCombos: z.number().int().min(1).max(12).default(4) })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const job = await db.backtestOptimizationJob.findFirst({
    where: { id: parsed.data.jobId, userId },
  });
  if (!job) return { ok: false as const, message: "Job not found (or not yours)." };
  if (["COMPLETED", "CANCELLED", "FAILED"].includes(job.status)) {
    return {
      ok: true as const,
      status: job.status,
      combosDone: job.combosDone,
      combosTotal: job.combosTotal,
    };
  }
  if (job.cancelRequested) {
    await db.backtestOptimizationJob.update({
      where: { id: job.id },
      data: { status: "CANCELLED", finishedAt: new Date() },
    });
    return {
      ok: true as const,
      status: "CANCELLED",
      combosDone: job.combosDone,
      combosTotal: job.combosTotal,
    };
  }
  const budgetMs = 40_000;
  const started = Date.now();
  const grid = buildGrid(
    job.paramGrid as z.output<typeof import("@/lib/backtesting/optimization").paramRangeSchema>[],
  ).combos;
  const results =
    (
      job.results as {
        combos: {
          params: Record<string, number>;
          metrics: Record<string, number | null>;
          oosMetrics?: Record<string, number | null> | null;
          tradesSampled: number;
        }[];
      } | null
    )?.combos ?? [];
  const base = job.baseConfig as {
    startDate: string;
    endDate: string;
    inSampleEnd: string | null;
    dataset: { symbol: string; timeframe: string };
  };
  const specResult = resolveInstrumentSpec({ symbol: base.dataset.symbol } as never);
  if (!specResult.ok)
    return { ok: false as const, message: `Unknown instrument ${base.dataset.symbol}.` };
  const rates = buildReferenceRateProvider();
  let status = "RUNNING";

  // `results` is the PERSISTED list — it already includes every previously
  // processed combo, so the next combo index is results.length (never
  // job.combosDone + results.length, which double-counts). The chunk cap
  // counts only NEW combos computed in THIS request.
  let newThisChunk = 0;
  while (
    results.length < grid.length &&
    newThisChunk < parsed.data.chunkCombos &&
    Date.now() - started < budgetMs
  ) {
    if (job.cancelRequested) {
      status = "CANCELLED";
      break;
    }
    const combo = grid[results.length];
    newThisChunk++;
    // Full-range run (in-sample window when inSampleEnd is set).
    const isEnd = base.inSampleEnd ?? base.endDate;
    const isResult = await runOneCombo(
      job.datasetId,
      userId,
      job.strategyKey,
      combo,
      base.startDate,
      isEnd,
      specResult.spec,
      rates,
    );
    const oosResult = base.inSampleEnd
      ? await runOneCombo(
          job.datasetId,
          userId,
          job.strategyKey,
          combo,
          base.inSampleEnd,
          base.endDate,
          specResult.spec,
          rates,
        )
      : null;
    results.push({
      params: combo,
      metrics: summarize(isResult),
      oosMetrics: oosResult ? summarize(oosResult) : null,
      tradesSampled: isResult?.trades.length ?? 0,
    });
  }

  const combosDone = results.length;
  if (status !== "CANCELLED") {
    status = combosDone >= grid.length ? "COMPLETED" : "RUNNING";
  }
  await db.backtestOptimizationJob.update({
    where: { id: job.id },
    data: {
      status,
      combosDone,
      results: JSON.parse(JSON.stringify({ combos: results })),
      finishedAt: status === "COMPLETED" || status === "CANCELLED" ? new Date() : null,
    },
  });
  const stability =
    status === "COMPLETED"
      ? parameterStability(
          Object.keys(grid[0] ?? {}),
          results.map((r) => ({ params: r.params, objective: r.metrics.netProfit ?? 0 })),
        )
      : null;
  return {
    ok: true as const,
    status,
    combosDone,
    combosTotal: grid.length,
    newResults: results,
    stability,
    warnings: status === "COMPLETED" ? OVERFITTING_WARNINGS : undefined,
  };
}

export async function cancelOptimizationJobAction(jobId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(jobId);
  if (!id.success) return { ok: false as const, message: "Invalid job id." };
  const job = await db.backtestOptimizationJob.findFirst({ where: { id: id.data, userId } });
  if (!job) return { ok: false as const, message: "Job not found (or not yours)." };
  await db.backtestOptimizationJob.update({
    where: { id: job.id },
    data: { cancelRequested: true },
  });
  return {
    ok: true as const,
    message: "Cancellation requested — the next chunk boundary stops the job.",
  };
}

export async function listOptimizationJobsAction() {
  const { userId } = await requireUser();
  const jobs = await db.backtestOptimizationJob.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 30,
  });
  return {
    ok: true as const,
    jobs: jobs.map((j) => ({
      id: j.id,
      name: j.name,
      status: j.status,
      combosTotal: j.combosTotal,
      combosDone: j.combosDone,
      results: j.results,
      baseConfig: j.baseConfig,
      paramGrid: j.paramGrid,
      createdAt: j.createdAt.toISOString(),
      finishedAt: j.finishedAt?.toISOString() ?? null,
    })),
  };
}

type SimOrNull = SimulationOutput | null;

async function runOneCombo(
  datasetId: string,
  userId: string,
  strategyKey: string,
  combo: Record<string, number>,
  startDate: string,
  endDate: string,
  spec: import("@/lib/forex/instrument-spec").ForexInstrumentSpec,
  rates: import("@/lib/forex/fx-rates").FxRateProvider,
): Promise<SimOrNull> {
  const loaded = await loadCandles({ userId, datasetId, startDate, endDate, maxCandles: 60_000 });
  if (!loaded.ok || loaded.candles.length < 50) return null;
  const strategy = getStrategy(strategyKey);
  if (!strategy) return null;
  const paramsResult = strategy.paramsSchema.safeParse({ ...strategy.defaultParams, ...combo });
  const params = paramsResult.success
    ? (paramsResult.data as Record<string, unknown>)
    : strategy.defaultParams;
  const config: BacktestConfig = {
    market: {
      symbol: loaded.dataset!.symbol,
      timeframe: loaded.dataset!.timeframe as BacktestConfig["market"]["timeframe"],
      datasetId,
      startDate,
      endDate,
    },
    account: { startingBalance: 10000, currency: "USD", leverage: 100, riskPercentPerTrade: 1 },
    strategy: { key: strategyKey, version: strategy.version, params, direction: "BOTH" },
    execution: {
      spreadModel: "FIXED",
      fixedSpreadPoints: 10,
      slippageModel: "FIXED_PIPS",
      slippageValue: 0.5,
      commissionModel: "PER_LOT_ROUND_TRIP",
      commissionValue: 7,
      swapLongAnnualPercent: 0,
      swapShortAnnualPercent: 0,
    },
    risk: {
      sizingMethod: "PERCENT_BALANCE",
      sizingValue: 0.01,
      maxOpenRiskPercent: 6,
      maxDailyLossPercent: 5,
      maxDrawdownPercent: 25,
      maxConcurrentPositions: 3,
      maxTradesPerDay: 20,
      maxConsecutiveLosses: 0,
      maxMarginUtilizationPercent: 80,
      maxExposurePercent: 0,
    },
    filters: {
      sessionStartUtc: "",
      sessionEndUtc: "",
      weekdays: [],
      newsBlackoutMinutes: 0,
      minAtrPercent: null,
      maxAtrPercent: null,
    },
  };
  try {
    return runSimulation(loaded.candles, config, { spec, rates, maxCandles: 60_000 });
  } catch {
    return null;
  }
}

function summarize(sim: SimOrNull): Record<string, number | null> {
  if (!sim) return { netProfit: null, trades: null };
  const a = computeAnalytics(sim, 10000);
  return {
    netProfit: a.core.netProfit,
    returnPercent: a.core.returnOnInitialCapitalPercent,
    profitFactor: a.core.profitFactor,
    winRatePercent: a.core.winRatePercent,
    expectancy: a.core.expectancy,
    averageR: a.core.averageR,
    maxDrawdownPercent: a.core.maxDrawdownPercent,
    trades: a.core.closedTrades,
  };
}

void previewCsv;
