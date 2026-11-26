"use server";

/**
 * Phase 14 — Portfolio actions (spec §2/§4/§5/§12/§17/§19).
 * Auth + ownership on EVERY action; server-side validation and input bounds;
 * rate limits on launches; idempotent chunked jobs (§17); research-only
 * (§21 no live execution). Portfolio composition reuses the Phase 11 engine
 * via the chunk executor — no competing backtesting engine.
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { createHash } from "node:crypto";
import { computeAllocation, ALLOCATION_METHODS } from "@/lib/portfolio/allocation";
import { portfolioRiskConfigSchema } from "@/lib/portfolio/combine";
import { CONFLICT_POLICIES, type ConflictPolicy } from "@/lib/portfolio/combine";
import {
  computeCorrelations,
  attribute,
  type AttributionTrade,
  type DailyReturnSeries,
} from "@/lib/robustness/analysis";
import { runJobChunk } from "@/server/lib/portfolio/executor";
import { regimeStats, type RegimeLabel, type RegimeTrade } from "@/lib/robustness/analysis";
import { loadDatasetCandles } from "@/server/lib/research/replay";
import { aggregateCandles, analyzeStructure, type Timeframe } from "@/lib/research";
import type { PortfolioSimulation } from "@prisma/client";

function payloadHash(obj: unknown): string {
  return createHash("sha256").update(JSON.stringify(obj)).digest("hex").slice(0, 24);
}

async function ownedPortfolio(userId: string, portfolioId: string) {
  return db.strategyPortfolio.findFirst({ where: { id: portfolioId, userId } });
}

async function ownedLinkVersion(userId: string, strategyId: string, versionNumber: number) {
  const strategy = await db.builderStrategy.findFirst({ where: { id: strategyId, userId } });
  if (!strategy) return null;
  const version = await db.builderStrategyVersion.findUnique({
    where: { strategyId_versionNumber: { strategyId, versionNumber } },
  });
  return version ? { strategy, version } : null;
}

// ─── CRUD (§2) ───────────────────────────────────────────────────────────────

export async function listPortfoliosAction(raw?: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ includeArchived: z.boolean().optional() })
    .optional()
    .safeParse(raw ?? {});
  const includeArchived = parsed.success ? (parsed.data?.includeArchived ?? false) : false;
  const rows = await db.strategyPortfolio.findMany({
    where: { userId, ...(includeArchived ? {} : { status: "ACTIVE" }) },
    orderBy: { updatedAt: "desc" },
    take: 100,
    include: { links: true, simulations: { orderBy: { createdAt: "desc" }, take: 1 } },
  });
  return {
    ok: true as const,
    portfolios: rows.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      status: p.status,
      instruments: p.supportedInstruments,
      timeframes: p.timeframes,
      startDate: p.startDate,
      endDate: p.endDate,
      currentVersion: p.currentVersion,
      strategyCount: p.links.filter((l) => l.enabled).length,
      allocationMethod: p.allocationMethod,
      lastSimulation: p.simulations[0]
        ? {
            id: p.simulations[0].id,
            status: p.simulations[0].status,
            createdAt: p.simulations[0].createdAt.toISOString(),
          }
        : null,
      updatedAt: p.updatedAt.toISOString(),
    })),
  };
}

const linkSchema = z.object({
  strategyId: z.string().cuid(),
  versionNumber: z.number().int().min(1).max(10_000),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(0).max(1000).default(0),
  riskPercentPerTrade: z.number().min(0.01).max(20).default(1),
  maxSimultaneousPositions: z.number().int().min(1).max(10).default(2),
  maxDailyTrades: z.number().int().min(1).max(100).default(10),
  allocationPercent: z.number().min(0).max(100).default(0),
  instruments: z.array(z.string().min(3).max(20)).max(12).default([]),
  allowedRegimes: z.array(z.string().max(20)).max(8).default([]),
});

const portfolioConfigSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(2000).default(""),
  supportedInstruments: z.array(z.string().min(3).max(20)).max(12).default(["EURUSD"]),
  timeframes: z.array(z.string().min(2).max(6)).max(6).default(["M15"]),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  allocationMethod: z.enum(ALLOCATION_METHODS).default("EQUAL"),
  allocation: z.object({
    capital: z.number().min(100).max(100_000_000),
    maxTotalPercent: z.number().min(1).max(100).default(100),
    links: z
      .array(
        z.object({
          strategyId: z.string(),
          enabled: z.boolean(),
          fixedPercent: z.number().min(0).max(100).nullable().default(null),
          riskPercentPerTrade: z.number().min(0.01).max(20).nullable().default(null),
          historicalVol: z.number().min(0).nullable().default(null),
          priority: z.number().int().min(0).max(1000).default(0),
        }),
      )
      .min(1)
      .max(12),
  }),
  risk: portfolioRiskConfigSchema.optional().default({
    maxOpenRiskPercent: 6,
    maxDailyLossPercent: 5,
    maxConcurrentPositions: 6,
    maxMarginUtilizationPercent: 80,
    leverage: 100,
    maxSymbolRiskPercent: 4,
    maxCurrencyRiskPercent: 6,
  }),
  simSettings: z
    .object({
      policy: z.enum(CONFLICT_POLICIES).default("ALL_SUBJECT_TO_RISK"),
    })
    .optional()
    .default({ policy: "ALL_SUBJECT_TO_RISK" }),
  links: z.array(linkSchema).min(1).max(12),
});

async function persistPortfolio(
  userId: string,
  parsed: z.output<typeof portfolioConfigSchema>,
  existingId?: string,
) {
  // Ownership + version authorization for EVERY link (§19).
  const resolved: { strategyId: string; strategyName: string; versionNumber: number }[] = [];
  for (const l of parsed.links) {
    const own = await ownedLinkVersion(userId, l.strategyId, l.versionNumber);
    if (!own)
      return {
        ok: false as const,
        message: `Strategy ${l.strategyId} v${l.versionNumber} not found (or not yours).`,
      };
    resolved.push({
      strategyId: l.strategyId,
      strategyName: own.strategy.name,
      versionNumber: l.versionNumber,
    });
  }
  // Allocation validation (§4).
  const alloc = computeAllocation({
    method: parsed.allocationMethod,
    capital: parsed.allocation.capital,
    maxTotalPercent: parsed.allocation.maxTotalPercent,
    links: parsed.allocation.links.map((l) => ({ ...l, priority: l.priority ?? 0 })),
  });
  if (alloc.issues.some((i) => i.severity === "ERROR")) {
    return {
      ok: false as const,
      message: `Allocation invalid: ${alloc.issues.find((i) => i.severity === "ERROR")!.message}`,
    };
  }
  // Link allocation percents from the allocation engine result.
  const linksData = parsed.links.map((l) => {
    const a = alloc.allocations.find((x) => x.strategyId === l.strategyId);
    const meta = resolved.find((r) => r.strategyId === l.strategyId)!;
    return {
      strategyId: l.strategyId,
      strategyName: meta.strategyName,
      versionNumber: l.versionNumber,
      enabled: l.enabled,
      priority: l.priority,
      riskPercentPerTrade: l.riskPercentPerTrade,
      maxSimultaneousPositions: l.maxSimultaneousPositions,
      maxDailyTrades: l.maxDailyTrades,
      allocationPercent: a?.weightPercent ?? l.allocationPercent,
      instruments: l.instruments,
      allowedRegimes: l.allowedRegimes,
    };
  });
  const snapshot = {
    savedAt: new Date().toISOString(),
    links: linksData,
    allocation: { method: parsed.allocationMethod, result: alloc },
    risk: parsed.risk,
    simSettings: parsed.simSettings,
    supportedInstruments: parsed.supportedInstruments,
    timeframes: parsed.timeframes,
    startDate: parsed.startDate,
    endDate: parsed.endDate,
  };
  if (existingId) {
    const portfolio = await ownedPortfolio(userId, existingId);
    if (!portfolio) return { ok: false as const, message: "Portfolio not found (or not yours)." };
    const nextVersion = portfolio.currentVersion + 1;
    await db.$transaction([
      db.portfolioStrategyLink.deleteMany({ where: { portfolioId: portfolio.id } }),
      db.portfolioStrategyLink.createMany({
        data: linksData.map((l) => ({ ...l, portfolioId: portfolio.id })),
      }),
      db.portfolioVersion.create({
        data: {
          portfolioId: portfolio.id,
          versionNumber: nextVersion,
          snapshot: snapshot as never,
          note: "Composition update",
        },
      }),
      db.strategyPortfolio.update({
        where: { id: portfolio.id },
        data: {
          name: parsed.name,
          description: parsed.description,
          supportedInstruments: parsed.supportedInstruments,
          timeframes: parsed.timeframes,
          startDate: parsed.startDate,
          endDate: parsed.endDate,
          allocationMethod: parsed.allocationMethod,
          allocationConfig: {
            capital: parsed.allocation.capital,
            maxTotalPercent: parsed.allocation.maxTotalPercent,
            links: parsed.allocation.links,
          } as never,
          riskConfig: parsed.risk as never,
          simSettings: parsed.simSettings as never,
          currentVersion: nextVersion,
        },
      }),
    ]);
    revalidatePath("/app/forex-strategy-portfolio");
    return {
      ok: true as const,
      message: `Portfolio updated as version ${nextVersion}.`,
      portfolioId: portfolio.id,
      version: nextVersion,
    };
  }
  const created = await db.strategyPortfolio.create({
    data: {
      userId,
      name: parsed.name,
      description: parsed.description,
      supportedInstruments: parsed.supportedInstruments,
      timeframes: parsed.timeframes,
      startDate: parsed.startDate,
      endDate: parsed.endDate,
      allocationMethod: parsed.allocationMethod,
      allocationConfig: {
        capital: parsed.allocation.capital,
        maxTotalPercent: parsed.allocation.maxTotalPercent,
        links: parsed.allocation.links,
      } as never,
      riskConfig: parsed.risk as never,
      simSettings: parsed.simSettings as never,
      currentVersion: 1,
      links: { create: linksData },
      versions: {
        create: { versionNumber: 1, snapshot: snapshot as never, note: "Initial composition" },
      },
    },
  });
  revalidatePath("/app/forex-strategy-portfolio");
  return {
    ok: true as const,
    message: "Portfolio created (v1).",
    portfolioId: created.id,
    version: 1,
  };
}

export async function createPortfolioAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = portfolioConfigSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false as const,
      message: parsed.error.issues[0]?.message ?? "Invalid configuration.",
    };
  const limit = await rateLimit(`pf-create:${userId}`, 20, 600);
  if (!limit.success) return { ok: false as const, message: "Creation rate limit reached." };
  return persistPortfolio(userId, parsed.data);
}

export async function updatePortfolioAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ portfolioId: z.string().cuid(), config: portfolioConfigSchema })
    .safeParse(raw);
  if (!parsed.success)
    return {
      ok: false as const,
      message: parsed.error.issues[0]?.message ?? "Invalid configuration.",
    };
  const limit = await rateLimit(`pf-update:${userId}`, 30, 600);
  if (!limit.success) return { ok: false as const, message: "Update rate limit reached." };
  return persistPortfolio(userId, parsed.data.config, parsed.data.portfolioId);
}

export async function getPortfolioAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ portfolioId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const portfolio = await ownedPortfolio(userId, parsed.data.portfolioId);
  if (!portfolio) return { ok: false as const, message: "Portfolio not found (or not yours)." };
  const links = await db.portfolioStrategyLink.findMany({
    where: { portfolioId: portfolio.id },
    orderBy: { priority: "asc" },
  });
  const versions = await db.portfolioVersion.findMany({
    where: { portfolioId: portfolio.id },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true, note: true, createdAt: true },
  });
  const simulations = await db.portfolioSimulation.findMany({
    where: { portfolioId: portfolio.id },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      status: true,
      progress: true,
      versionNumber: true,
      createdAt: true,
      completedAt: true,
      error: true,
      results: true,
    },
  });
  return {
    ok: true as const,
    portfolio: {
      id: portfolio.id,
      name: portfolio.name,
      description: portfolio.description,
      status: portfolio.status,
      supportedInstruments: portfolio.supportedInstruments,
      timeframes: portfolio.timeframes,
      startDate: portfolio.startDate,
      endDate: portfolio.endDate,
      currentVersion: portfolio.currentVersion,
      allocationMethod: portfolio.allocationMethod,
      allocationConfig: portfolio.allocationConfig,
      riskConfig: portfolio.riskConfig,
      simSettings: portfolio.simSettings,
      createdAt: portfolio.createdAt.toISOString(),
      updatedAt: portfolio.updatedAt.toISOString(),
    },
    links: links.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
    versions: versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
    simulations: simulations.map((s) => ({
      ...s,
      createdAt: s.createdAt.toISOString(),
      completedAt: s.completedAt?.toISOString() ?? null,
    })),
  };
}

export async function archivePortfolioAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ portfolioId: z.string().cuid(), status: z.enum(["ACTIVE", "ARCHIVED"]) })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const portfolio = await ownedPortfolio(userId, parsed.data.portfolioId);
  if (!portfolio) return { ok: false as const, message: "Portfolio not found (or not yours)." };
  await db.strategyPortfolio.update({
    where: { id: portfolio.id },
    data: { status: parsed.data.status },
  });
  revalidatePath("/app/forex-strategy-portfolio");
  return {
    ok: true as const,
    message: parsed.data.status === "ARCHIVED" ? "Portfolio archived." : "Portfolio restored.",
  };
}

export async function deletePortfolioAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ portfolioId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const portfolio = await ownedPortfolio(userId, parsed.data.portfolioId);
  if (!portfolio) return { ok: false as const, message: "Portfolio not found (or not yours)." };
  await db.strategyPortfolio.delete({ where: { id: portfolio.id } }); // cascades links/versions/simulations
  revalidatePath("/app/forex-strategy-portfolio");
  return { ok: true as const, message: "Portfolio deleted." };
}

// ─── Simulation launch + chunked execution (§5/§17) ──────────────────────────

export async function simulatePortfolioAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      portfolioId: z.string().cuid(),
      datasetId: z.string().cuid(),
      startDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      endDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`pf-sim:${userId}`, 10, 600);
  if (!limit.success)
    return { ok: false as const, message: "Simulation rate limit reached — try again shortly." };
  const portfolio = await ownedPortfolio(userId, parsed.data.portfolioId);
  if (!portfolio) return { ok: false as const, message: "Portfolio not found (or not yours)." };
  const links = await db.portfolioStrategyLink.findMany({
    where: { portfolioId: portfolio.id },
    orderBy: { priority: "asc" },
  });
  const enabled = links.filter((l) => l.enabled);
  if (enabled.length === 0)
    return { ok: false as const, message: "No enabled strategies in this portfolio." };
  const alloc = portfolio.allocationConfig as { capital?: number };
  const capital = alloc.capital ?? 10000;
  const risk = portfolioRiskConfigSchema.parse(portfolio.riskConfig ?? {});
  const policy: ConflictPolicy =
    (portfolio.simSettings as { policy?: ConflictPolicy })?.policy ?? "ALL_SUBJECT_TO_RISK";
  const start = parsed.data.startDate ?? portfolio.startDate;
  const end = parsed.data.endDate ?? portfolio.endDate;
  const payload = {
    kind: "PORTFOLIO_SIM" as const,
    portfolioId: portfolio.id,
    datasetId: parsed.data.datasetId,
    startDate: start,
    endDate: end,
    capital,
    policy,
    risk,
    links: enabled.map((l) => ({
      strategyId: l.strategyId,
      versionNumber: l.versionNumber,
      name: l.strategyName,
      riskPercentPerTrade: l.riskPercentPerTrade,
      priority: l.priority,
      allocationPercent: l.allocationPercent,
      instruments: l.instruments,
      maxSimultaneousPositions: l.maxSimultaneousPositions,
      maxDailyTrades: l.maxDailyTrades,
    })),
    doneRuns: [],
  };
  const hash = payloadHash(payload);
  // Idempotency (§17): an identical QUEUED/RUNNING job short-circuits.
  const existing = await db.portfolioJob.findFirst({
    where: {
      kind: "PORTFOLIO_SIM",
      refId: portfolio.id,
      payloadHash: hash,
      status: { in: ["QUEUED", "RUNNING"] },
    },
  });
  if (existing)
    return {
      ok: true as const,
      message: "An identical simulation is already queued/running.",
      jobId: existing.id,
    };
  const simulation = await db.portfolioSimulation.create({
    data: {
      portfolioId: portfolio.id,
      versionNumber: portfolio.currentVersion,
      status: "RUNNING",
      progress: 0,
      configSnapshot: {
        datasetId: parsed.data.datasetId,
        startDate: start,
        endDate: end,
        capital,
        policy,
        risk,
        versions: enabled.map((l) => ({ id: l.strategyId, v: l.versionNumber })),
      } as never,
    },
  });
  const job = await db.portfolioJob.create({
    data: {
      userId,
      kind: "PORTFOLIO_SIM",
      refId: portfolio.id,
      payloadHash: hash,
      status: "RUNNING",
      progress: 0,
      chunksTotal: enabled.length + 1,
      payload: { ...payload, simulationId: simulation.id } as never,
    },
  });
  await db.portfolioSimulation.update({
    where: { id: simulation.id },
    data: { configSnapshot: { ...(simulation.configSnapshot as object), jobId: job.id } as never },
  });
  return {
    ok: true as const,
    message: "Simulation queued — run chunks from the dashboard.",
    jobId: job.id,
    simulationId: simulation.id,
    chunks: enabled.length + 1,
  };
}

export async function runPortfolioJobChunkAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ jobId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  return runJobChunk(parsed.data.jobId, userId);
}

export async function cancelPortfolioJobAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ jobId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const job = await db.portfolioJob.findFirst({ where: { id: parsed.data.jobId, userId } });
  if (!job) return { ok: false as const, message: "Job not found (or not yours)." };
  await db.portfolioJob.update({
    where: { id: job.id },
    data: { cancelRequested: true, updatedAt: new Date() },
  });
  return {
    ok: true as const,
    message: "Cancellation requested — the job stops after the current chunk.",
  };
}

export async function getSimulationAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ simulationId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const simulation = await db.portfolioSimulation.findFirst({
    where: { id: parsed.data.simulationId, portfolio: { userId } },
  });
  if (!simulation) return { ok: false as const, message: "Simulation not found (or not yours)." };
  return {
    ok: true as const,
    simulation: {
      ...simulation,
      createdAt: simulation.createdAt.toISOString(),
      completedAt: simulation.completedAt?.toISOString() ?? null,
    },
  };
}

// ─── Portfolio analytics over a COMPLETED simulation (§10/§11/§12/§13) ───────

interface SimResults {
  metrics: {
    totalTrades: number;
    netProfit: number;
    maxDrawdownPercent: number;
    [k: string]: unknown;
  };
  equityCurve: { time: number; equity: number }[];
  drawdown: { time: number; ddPercent: number }[];
  rejected: { time: number; strategyId: string; symbol: string; reason: string; detail: string }[];
  perStrategy: Record<string, { trades: number; netProfit: number; wins: number; losses: number }>;
}

interface SimTrade {
  strategyId: string;
  direction: string;
  symbol: string;
  currencies: string[];
  entryTime: number;
  exitTime: number;
  riskAmount: number;
  netProfit: number;
  rMultiple: number | null;
  exitReason: string;
  commission: number;
  swap: number;
  spreadCost: number;
  slippageCost: number;
}

async function completedSim(
  userId: string,
  simulationId: string,
): Promise<{ ok: true; sim: PortfolioSimulation } | { ok: false; message: string }> {
  const sim: PortfolioSimulation | null = await db.portfolioSimulation.findFirst({
    where: { id: simulationId, portfolio: { userId } },
  });
  if (!sim) return { ok: false, message: "Simulation not found (or not yours)." };
  if (sim.status !== "COMPLETED")
    return { ok: false, message: `Simulation is ${sim.status} — analytics need a COMPLETED run.` };
  return { ok: true, sim };
}

function dailySeries(sim: PortfolioSimulation): {
  series: DailyReturnSeries[];
  openDays: Map<string, Map<number, Set<"LONG" | "SHORT">>>;
  entryDays: Map<string, Set<number>>;
  trades: SimTrade[];
} {
  const trades = (sim.trades as unknown as SimTrade[] | null) ?? [];
  const byStrategy = new Map<string, Map<number, number>>();
  const openDays = new Map<string, Map<number, Set<"LONG" | "SHORT">>>();
  const entryDays = new Map<string, Set<number>>();
  const equityByStrategy = new Map<string, { time: number; equity: number }[]>();
  for (const t of trades) {
    const d = Math.floor(t.entryTime / 86_400_000);
    if (!entryDays.has(t.strategyId)) entryDays.set(t.strategyId, new Set());
    entryDays.get(t.strategyId)!.add(d);
    const eq = equityByStrategy.get(t.strategyId) ?? [];
    eq.push({
      time: t.exitTime,
      equity:
        (byStrategy.get(t.strategyId)?.get(Math.floor(t.exitTime / 86_400_000)) ?? 0) + t.netProfit,
    });
    equityByStrategy.set(t.strategyId, eq);
    const dayMap = openDays.get(t.strategyId) ?? new Map();
    const dirs = dayMap.get(d) ?? new Set<"LONG" | "SHORT">();
    dirs.add(t.direction === "LONG" ? "LONG" : "SHORT");
    dayMap.set(d, dirs);
    openDays.set(t.strategyId, dayMap);
  }
  const series: DailyReturnSeries[] = [];
  for (const [strategyId, eq] of equityByStrategy) {
    const sorted = [...eq].sort((a, b) => a.time - b.time);
    const rets = new Map<number, number | null>();
    let prev: { day: number; equity: number } | null = null;
    for (const p of sorted) {
      const day = Math.floor(p.time / 86_400_000);
      if (prev && prev.equity !== 0) rets.set(day, (p.equity - prev.equity) / prev.equity);
      prev = { day, equity: p.equity };
    }
    series.push({ strategyId, returns: rets });
  }
  return { series, openDays, entryDays, trades };
}

export async function correlationAnalysisAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      simulationId: z.string().cuid(),
      minOverlapDays: z.number().int().min(10).max(200).default(20),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const simRes = await completedSim(userId, parsed.data.simulationId);
  if (!simRes.ok) return { ok: false as const, message: simRes.message };
  const sim = simRes.sim;
  const { series, openDays, entryDays } = dailySeries(sim);
  if (series.length < 2)
    return {
      ok: false as const,
      message: "Correlation analysis needs at least two strategies with closed trades.",
    };
  const res = computeCorrelations({
    series,
    openDays,
    entryDays,
    minOverlapDays: parsed.data.minOverlapDays,
  });
  return {
    ok: true as const,
    pairs: res.pairs,
    issues: res.issues,
    note: "Return correlation uses synchronized DAILY returns with pairwise-complete observations; differing trade directions alone do NOT imply diversification (shared-currency exposure is checked separately).",
  };
}

export async function attributionAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ simulationId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const simRes = await completedSim(userId, parsed.data.simulationId);
  if (!simRes.ok) return { ok: false as const, message: simRes.message };
  const sim = simRes.sim;
  const { trades } = dailySeries(sim);
  const byStrategy: AttributionTrade[] = trades.map((t) => ({
    key: t.strategyId,
    netProfit: t.netProfit,
    grossProfit: t.netProfit + t.commission + t.swap + t.spreadCost + t.slippageCost,
    fees: t.commission + t.swap + t.spreadCost + t.slippageCost,
    rMultiple: t.rMultiple,
    time: t.exitTime,
  }));
  const byInstrument: AttributionTrade[] = trades.map((t) => ({
    ...{
      key: t.symbol,
      netProfit: t.netProfit,
      grossProfit: t.netProfit + t.commission + t.swap + t.spreadCost + t.slippageCost,
      fees: t.commission + t.swap + t.spreadCost + t.slippageCost,
      rMultiple: t.rMultiple,
      time: t.exitTime,
    },
  }));
  const byCurrency: AttributionTrade[] = trades.flatMap((t) =>
    t.currencies.map((c) => ({
      key: c,
      netProfit: t.netProfit / t.currencies.length,
      grossProfit:
        (t.netProfit + t.commission + t.swap + t.spreadCost + t.slippageCost) / t.currencies.length,
      fees: (t.commission + t.swap + t.spreadCost + t.slippageCost) / t.currencies.length,
      rMultiple: t.rMultiple,
      time: t.exitTime,
    })),
  );
  const sessionOf = (time: number): string => {
    const h = new Date(time).getUTCHours();
    if (h >= 0 && h < 7) return "Asia";
    if (h >= 7 && h < 12) return "London";
    if (h >= 12 && h < 16) return "London/NY overlap";
    if (h >= 16 && h < 21) return "New York";
    return "Late NY/Sydney";
  };
  const bySession: AttributionTrade[] = trades.map((t) => ({
    key: sessionOf(t.entryTime),
    netProfit: t.netProfit,
    grossProfit: t.netProfit + t.commission + t.swap + t.spreadCost + t.slippageCost,
    fees: t.commission + t.swap + t.spreadCost + t.slippageCost,
    rMultiple: t.rMultiple,
    time: t.exitTime,
  }));
  return {
    ok: true as const,
    byStrategy: attribute(byStrategy),
    byInstrument: attribute(byInstrument),
    byCurrency: attribute(byCurrency),
    bySession: attribute(bySession),
    note: "Currency attribution splits each trade evenly across its two currencies (documented convention).",
  };
}

export async function regimeAnalysisAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ simulationId: z.string().cuid(), datasetId: z.string().cuid() })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const simRes = await completedSim(userId, parsed.data.simulationId);
  if (!simRes.ok) return { ok: false as const, message: simRes.message };
  const sim = simRes.sim;
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  // Deterministic daily regime labels from the VERIFIED research engine:
  // structure regime (trend/range) + ATR percentile (vol) — no invented labels.
  const daily = aggregateCandles(loaded.candles, loaded.timeframe as Timeframe, "D1").candles;
  const atrs: number[] = [];
  for (let i = 1; i < daily.length; i++)
    atrs.push(
      Math.max(
        daily[i].high - daily[i].low,
        Math.abs(daily[i].high - daily[i - 1].close),
        Math.abs(daily[i].low - daily[i - 1].close),
      ),
    );
  const atrSorted = [...atrs].sort((a, b) => a - b);
  const volP = (v: number): "HIGH_VOL" | "LOW_VOL" | null => {
    if (atrSorted.length < 20) return null;
    const rank = atrSorted.findIndex((x) => x >= v);
    const pct = rank < 0 ? 1 : rank / atrSorted.length;
    return pct >= 0.8 ? "HIGH_VOL" : pct <= 0.2 ? "LOW_VOL" : null;
  };
  const trades = (sim.trades as unknown as SimTrade[] | null) ?? [];
  const regimeTrades: RegimeTrade[] = [];
  let excluded = 0;
  for (const t of trades) {
    const day = Math.floor(t.entryTime / 86_400_000);
    const dIdx = daily.findIndex((c) => Math.floor(c.time / 86_400_000) === day);
    const labels: RegimeLabel[] = [];
    if (dIdx >= 20) {
      const window = daily.slice(Math.max(0, dIdx - 30), dIdx + 1);
      const structure = analyzeStructure(window, window.length - 1, { strength: 2 });
      if (structure.regime === "TREND_UP") labels.push("TREND_UP");
      else if (structure.regime === "TREND_DOWN") labels.push("TREND_DOWN");
      else labels.push("RANGE");
      const tr = Math.max(
        daily[dIdx].high - daily[dIdx].low,
        Math.abs(daily[dIdx].high - daily[dIdx - 1].close),
        Math.abs(daily[dIdx].low - daily[dIdx - 1].close),
      );
      const v = volP(tr);
      if (v) labels.push(v);
    } else excluded++;
    regimeTrades.push({
      entryTime: t.entryTime,
      netProfit: t.netProfit,
      rMultiple: t.rMultiple,
      regimes: labels,
    });
  }
  const res = regimeStats(regimeTrades);
  return {
    ok: true as const,
    stats: res.stats,
    unlabeledTrades: res.unlabeledTrades,
    issues: [
      ...res.issues,
      ...(excluded > 0
        ? [
            `${excluded} trade(s) fell on days without enough daily history for regime classification.`,
          ]
        : []),
      ...(atrSorted.length < 20
        ? ["Fewer than 20 daily candles — volatility regimes unavailable."]
        : []),
    ],
  };
}

export async function portfolioRiskSnapshotAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ simulationId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const simRes = await completedSim(userId, parsed.data.simulationId);
  if (!simRes.ok) return { ok: false as const, message: simRes.message };
  const sim = simRes.sim;
  const trades = (sim.trades as unknown as SimTrade[] | null) ?? [];
  const cfgRaw = (sim.configSnapshot as { risk?: unknown } | null)?.risk ?? {};
  const risk = portfolioRiskConfigSchema.parse(cfgRaw);
  const results = sim.results as unknown as SimResults | null;
  // Exposure concentration from realized trades + rejection evidence (§12).
  const byCurrency = new Map<string, number>();
  const bySymbol = new Map<string, number>();
  const riskTaken = new Map<string, number>();
  for (const t of trades) {
    for (const c of t.currencies) byCurrency.set(c, (byCurrency.get(c) ?? 0) + t.riskAmount);
    bySymbol.set(t.symbol, (bySymbol.get(t.symbol) ?? 0) + t.riskAmount);
    riskTaken.set(t.strategyId, (riskTaken.get(t.strategyId) ?? 0) + t.riskAmount);
  }
  const totalRisk = [...riskTaken.values()].reduce((a, b) => a + b, 0);
  const currencyShares = [...byCurrency.entries()]
    .map(([c, r]) => ({
      currency: c,
      riskShare: totalRisk > 0 ? Math.round((r / totalRisk) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.riskShare - a.riskShare);
  const symbolShares = [...bySymbol.entries()]
    .map(([s, r]) => ({
      symbol: s,
      riskShare: totalRisk > 0 ? Math.round((r / totalRisk) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.riskShare - a.riskShare);
  const strategyShares = [...riskTaken.entries()]
    .map(([s, r]) => ({
      strategyId: s,
      riskShare: totalRisk > 0 ? Math.round((r / totalRisk) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.riskShare - a.riskShare);
  const rejections = results?.rejected ?? [];
  const capHits = new Map<string, number>();
  for (const r of rejections) capHits.set(r.reason, (capHits.get(r.reason) ?? 0) + 1);
  const topCurrency = currencyShares[0]?.riskShare ?? 0;
  const decision = topCurrency > risk.maxCurrencyRiskPercent ? "ALLOW_WITH_WARNING" : "ALLOW";
  return {
    ok: true as const,
    decision,
    limits: risk,
    concentration: {
      currencies: currencyShares,
      symbols: symbolShares,
      strategies: strategyShares,
    },
    rejectionSummary: [...capHits.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
    notes: [
      "Portfolio risk limits were enforced DURING the simulation (open-risk caps, daily loss, margin, concentration) — rejections above show which caps bound.",
      "Hard risk restrictions remain authoritative; no strategy configuration can bypass them.",
    ],
  };
}
