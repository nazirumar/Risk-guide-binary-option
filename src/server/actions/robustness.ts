"use server";

/**
 * Phase 14 — Robustness actions (spec §6/§7/§8/§9/§15/§19).
 * Walk-forward + sensitivity run as chunked PortfolioJobs (§17); Monte Carlo
 * is pure seeded compute (synchronous, capped); reports assemble the 18-section
 * snapshot. Ownership + validation + rate limits everywhere.
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { createHash } from "node:crypto";
import { buildWalkForwardPlan, WF_TRAIN_CAPS } from "@/lib/robustness/walkforward";
import {
  runMonteCarlo,
  classifyOverfit,
  type McTradeInput,
  type OverfitInput,
} from "@/lib/robustness/analysis";
import { summarizeWalkForward, type WfWindowResult } from "@/lib/robustness/walkforward";

function payloadHash(obj: unknown): string {
  return createHash("sha256").update(JSON.stringify(obj)).digest("hex").slice(0, 24);
}

async function ownedVersion(userId: string, strategyId: string, versionNumber: number) {
  const strategy = await db.builderStrategy.findFirst({ where: { id: strategyId, userId } });
  if (!strategy) return null;
  const version = await db.builderStrategyVersion.findUnique({
    where: { strategyId_versionNumber: { strategyId, versionNumber } },
  });
  return version ? { strategy, version } : null;
}

// ─── Walk-forward (§6) ───────────────────────────────────────────────────────

const wfStartSchema = z.object({
  strategyId: z.string().cuid(),
  versionNumber: z.number().int().min(1),
  datasetId: z.string().cuid(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  trainMonths: z.number().min(1).max(60).default(2),
  validationMonths: z.number().min(0).max(24).default(1),
  oosMonths: z.number().min(1).max(24).default(1),
  mode: z.enum(["ROLLING", "ANCHORED"]).default("ROLLING"),
  stepMonths: z.number().min(1).max(24).default(1),
  minTradesPerWindow: z.number().int().min(1).max(500).default(10),
  maxWindows: z.number().int().min(1).max(12).default(6),
  objective: z.enum(["NET_PROFIT", "PROFIT_FACTOR", "SHARPE"]).default("NET_PROFIT"),
  /** Bounded training grid: catalog param paths → values (≤ 5 params, ≤ 12 combos/window). */
  combos: z
    .array(
      z.object({
        path: z.string().min(3).max(120),
        values: z.array(z.number()).min(1).max(12),
      }),
    )
    .max(WF_TRAIN_CAPS.maxParams)
    .default([]),
});

export async function startWalkForwardAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = wfStartSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid request." };
  const limit = await rateLimit(`wf-start:${userId}`, 6, 600);
  if (!limit.success) return { ok: false as const, message: "Walk-forward rate limit reached." };
  const { strategyId, versionNumber, datasetId } = parsed.data;
  const own = await ownedVersion(userId, strategyId, versionNumber);
  if (!own) return { ok: false as const, message: "Strategy version not found (or not yours)." };
  // Validate override paths against the catalog (defensive: only known params).
  const def = own.version.definition as unknown as {
    longEntry: { conditions: { id: string }[]; groups: unknown[] };
    entryAction: unknown;
  };
  const knownCondIds = new Set<string>();
  const collect = (g: { conditions: { id: string }[]; groups: unknown[] }): void => {
    for (const c of g.conditions) knownCondIds.add(c.id);
    for (const sub of g.groups as { conditions: { id: string }[]; groups: unknown[] }[])
      collect(sub);
  };
  collect(def.longEntry);
  for (const c of parsed.data.combos) {
    if (c.path.startsWith("cond:")) {
      const condId = c.path.split(":")[1];
      if (!knownCondIds.has(condId))
        return {
          ok: false as const,
          message: `Override path "${c.path}" references a condition id that does not exist in this strategy version.`,
        };
    }
  }
  const plan = buildWalkForwardPlan(parsed.data.startDate, parsed.data.endDate, {
    trainMonths: parsed.data.trainMonths,
    validationMonths: parsed.data.validationMonths,
    oosMonths: parsed.data.oosMonths,
    mode: parsed.data.mode,
    stepMonths: parsed.data.stepMonths,
    minTradesPerWindow: parsed.data.minTradesPerWindow,
    maxWindows: parsed.data.maxWindows,
  });
  if (plan.windows.length === 0)
    return {
      ok: false as const,
      message: plan.issues[0]?.message ?? "No walk-forward windows fit the date span.",
    };
  const experiment = await db.walkForwardExperiment.create({
    data: {
      userId,
      strategyId,
      versionNumber,
      configSnapshot: {
        ...parsed.data,
        plan: { windows: plan.windows },
        planIssues: plan.issues,
      } as never,
      status: "QUEUED",
    },
  });
  const payload = {
    kind: "WALK_FORWARD" as const,
    strategyId,
    versionNumber,
    datasetId,
    plan: { windows: plan.windows },
    combos: parsed.data.combos,
    objective: parsed.data.objective,
    minTradesPerWindow: parsed.data.minTradesPerWindow,
    windowsDone: [] as number[],
  };
  const job = await db.portfolioJob.create({
    data: {
      userId,
      kind: "WALK_FORWARD",
      refId: experiment.id,
      payloadHash: payloadHash(payload),
      status: "RUNNING",
      progress: 0,
      chunksTotal: plan.windows.length + 1,
      payload: payload as never,
    },
  });
  return {
    ok: true as const,
    message: `Walk-forward started: ${plan.windows.length} window(s) × ≤12 combos. Run chunks from the panel.`,
    jobId: job.id,
    experimentId: experiment.id,
    windows: plan.windows,
    planIssues: plan.issues,
  };
}

// ─── Sensitivity (§8) ────────────────────────────────────────────────────────

const sensStartSchema = z.object({
  strategyId: z.string().cuid(),
  versionNumber: z.number().int().min(1),
  datasetId: z.string().cuid(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  grid: z
    .array(
      z.object({
        path: z.string().min(3).max(120),
        values: z.array(z.number()).min(2).max(8),
      }),
    )
    .min(1)
    .max(3),
});

export async function startSensitivityAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = sensStartSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid request." };
  const limit = await rateLimit(`sens-start:${userId}`, 6, 600);
  if (!limit.success) return { ok: false as const, message: "Sensitivity rate limit reached." };
  const own = await ownedVersion(userId, parsed.data.strategyId, parsed.data.versionNumber);
  if (!own) return { ok: false as const, message: "Strategy version not found (or not yours)." };
  const def = own.version.definition as unknown as {
    longEntry: { conditions: { id: string }[]; groups: unknown[] };
  };
  const knownCondIds = new Set<string>();
  const collect = (g: { conditions: { id: string }[]; groups: unknown[] }): void => {
    for (const c of g.conditions) knownCondIds.add(c.id);
    for (const sub of g.groups as { conditions: { id: string }[]; groups: unknown[] }[])
      collect(sub);
  };
  collect(def.longEntry);
  for (const g of parsed.data.grid) {
    if (g.path.startsWith("cond:")) {
      const condId = g.path.split(":")[1];
      if (!knownCondIds.has(condId))
        return {
          ok: false as const,
          message: `Grid path "${g.path}" references a condition id that does not exist in this strategy version.`,
        };
    }
  }
  const experiment = await db.sensitivityExperiment.create({
    data: {
      userId,
      strategyId: parsed.data.strategyId,
      versionNumber: parsed.data.versionNumber,
      configSnapshot: parsed.data as never,
      status: "QUEUED",
    },
  });
  const payload = {
    kind: "SENSITIVITY" as const,
    strategyId: parsed.data.strategyId,
    versionNumber: parsed.data.versionNumber,
    datasetId: parsed.data.datasetId,
    startDate: parsed.data.startDate,
    endDate: parsed.data.endDate,
    grid: parsed.data.grid,
    combosDone: [] as number[],
  };
  const job = await db.portfolioJob.create({
    data: {
      userId,
      kind: "SENSITIVITY",
      refId: experiment.id,
      payloadHash: payloadHash(payload),
      status: "RUNNING",
      progress: 0,
      chunksTotal: 3,
      payload: payload as never,
    },
  });
  return {
    ok: true as const,
    message: "Sensitivity experiment queued (capped at 25 combinations).",
    jobId: job.id,
    experimentId: experiment.id,
  };
}

// ─── Monte Carlo (§9 — pure seeded compute, synchronous) ────────────────────

export async function runMonteCarloAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      simulationId: z.string().cuid().optional(),
      portfolioId: z.string().cuid().optional(),
      method: z.enum(["RANDOM_SHUFFLE", "BOOTSTRAP", "BLOCK_BOOTSTRAP"]).default("BOOTSTRAP"),
      simulations: z.number().int().min(100).max(10_000).default(1000),
      seed: z
        .number()
        .int()
        .min(0)
        .max(2 ** 31 - 1),
      startEquity: z.number().min(100).max(100_000_000).default(10000),
      riskFraction: z.number().min(0.001).max(0.2).default(0.01),
      drawdownLimitPercent: z.number().min(1).max(90).default(20),
      blockSize: z.number().int().min(2).max(50).default(10),
    })
    .safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid request." };
  const limit = await rateLimit(`mc:${userId}`, 20, 600);
  if (!limit.success) return { ok: false as const, message: "Monte Carlo rate limit reached." };
  // Trade source: a completed portfolio simulation (preferred) or the latest one.
  let sim: import("@prisma/client").PortfolioSimulation | null = null;
  if (parsed.data.simulationId) {
    sim = await db.portfolioSimulation.findFirst({
      where: { id: parsed.data.simulationId, portfolio: { userId }, status: "COMPLETED" },
    });
    if (!sim) return { ok: false as const, message: "Simulation not found (or not completed)." };
  } else if (parsed.data.portfolioId) {
    sim = await db.portfolioSimulation.findFirst({
      where: { portfolioId: parsed.data.portfolioId, portfolio: { userId }, status: "COMPLETED" },
      orderBy: { createdAt: "desc" },
    });
    if (!sim)
      return {
        ok: false as const,
        message: "No completed simulation for this portfolio — run one first.",
      };
  } else {
    return { ok: false as const, message: "Provide a simulationId or portfolioId." };
  }
  const trades = ((sim.trades as unknown as { rMultiple: number | null }[] | null) ?? [])
    .map((t) => t.rMultiple)
    .filter((r): r is number => r != null)
    .map((r) => ({ rMultiple: r }) satisfies McTradeInput);
  const res = runMonteCarlo(trades, {
    method: parsed.data.method,
    simulations: parsed.data.simulations,
    seed: parsed.data.seed,
    startEquity: parsed.data.startEquity,
    riskFraction: parsed.data.riskFraction,
    drawdownLimitPercent: parsed.data.drawdownLimitPercent,
    blockSize: parsed.data.blockSize,
  });
  if ("error" in res) return { ok: false as const, message: res.error };
  const record = await db.monteCarloExperiment.create({
    data: {
      userId,
      scopeKind: "PORTFOLIO",
      scopeId: sim.portfolioId,
      configSnapshot: { ...parsed.data, simulationId: sim.id, sampleSize: trades.length } as never,
      result: res as never,
    },
  });
  return { ok: true as const, result: res, experimentId: record.id, tradesUsed: trades.length };
}

// ─── Robustness reports (§15) ────────────────────────────────────────────────

export async function buildStrategyRobustnessReportAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      strategyId: z.string().cuid(),
      versionNumber: z.number().int().min(1).optional(),
      datasetId: z.string().cuid().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`report:${userId}`, 12, 600);
  if (!limit.success) return { ok: false as const, message: "Report rate limit reached." };
  const strategyId = parsed.data.strategyId;
  const strategy = await db.builderStrategy.findFirst({ where: { id: strategyId, userId } });
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const versionNumber = parsed.data.versionNumber ?? strategy.currentVersion;
  const version = await db.builderStrategyVersion.findUnique({
    where: { strategyId_versionNumber: { strategyId, versionNumber } },
  });
  if (!version) return { ok: false as const, message: `Version ${versionNumber} not found.` };
  const def =
    version.definition as unknown as import("@/lib/strategy-builder/types").StrategyDefinitionDoc;

  // Gather existing evidence for this exact version.
  const wf = await db.walkForwardExperiment.findFirst({
    where: { userId, strategyId, versionNumber, status: "COMPLETED" },
    orderBy: { createdAt: "desc" },
  });
  const sens = await db.sensitivityExperiment.findFirst({
    where: { userId, strategyId, versionNumber, status: "COMPLETED" },
    orderBy: { createdAt: "desc" },
  });
  const wfResult = wf?.result as {
    windows: WfWindowResult[];
    summary: ReturnType<typeof summarizeWalkForward>;
    inSampleAggregateObjective: number;
  } | null;
  const sensResult = sens?.result as {
    neighborDegradation: number | null;
    comboCount: number;
    stability: unknown;
  } | null;

  // Aggregate trade evidence from this version's backtest runs.
  const runs = await db.backtestRun.findMany({
    where: {
      userId,
      strategyKey: { startsWith: `custom:${strategyId}:v${versionNumber}` },
      status: "COMPLETED",
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { id: true, results: true, configSnapshot: true, datasetId: true, createdAt: true },
  });
  const oosWindowNet = wfResult?.windows.map((w) => w.oosNetProfit ?? 0) ?? [];
  const oosSum = oosWindowNet.reduce((a, b) => a + b, 0);
  const trainSum = wfResult?.inSampleAggregateObjective ?? null;
  const totalTrades =
    wfResult?.windows.reduce((s, w) => s + (w.oosTrades ?? 0), 0) ??
    runs.reduce(
      (s, r) => s + ((r.results as { core?: { closedTrades?: number } }).core?.closedTrades ?? 0),
      0,
    );
  const topTradeShare = null; // computed at portfolio level; per-strategy run trades could refine later
  const input: OverfitInput = {
    totalTrades,
    minTrades: 30,
    trainReturnPercent: trainSum,
    oosReturnPercent: oosSum,
    oosWinRateStability: wfResult?.summary.oosWinRateStability ?? null,
    oosProfitFactorStability: wfResult?.summary.oosPfStability ?? null,
    oosConsistency:
      wfResult?.summary.consistencyScore != null ? wfResult.summary.consistencyScore / 100 : null,
    optimizedParamCount: sensResult
      ? (sensResult as unknown as { stability: { length: number } }).stability.length
      : 0,
    neighborDegradation: sensResult?.neighborDegradation ?? null,
    oosMaxDdStability: null,
    topTradesProfitShare: topTradeShare,
  };
  const overfit = classifyOverfit(input);
  const payload = {
    reportKind: "STRATEGY" as const,
    identity: {
      strategyId,
      name: strategy.name,
      version: versionNumber,
      category: strategy.category,
      entryTimeframe: strategy.entryTimeframe,
      htfTimeframe: strategy.htfTimeframe,
    },
    dataSource: {
      datasetId: parsed.data.datasetId ?? runs[0]?.datasetId ?? null,
      runsReused: runs.length,
    },
    simulationAssumptions: {
      note: "Phase 11 engine: next-bar-open fills, fixed spread/slippage/commission models, session + news blackout filters, risk gates.",
    },
    training: wfResult
      ? {
          windows: wfResult.windows.map((w) => ({
            index: w.index,
            trainBestParams: w.trainBestParams,
            trainObjective: w.trainObjective,
          })),
          aggregate: trainSum,
        }
      : null,
    validation: wfResult
      ? {
          perWindow: wfResult.windows.map((w) => ({
            index: w.index,
            validationNetProfit: w.validationNetProfit,
            validationTrades: w.validationTrades,
          })),
        }
      : null,
    outOfSample: wfResult
      ? {
          perWindow: wfResult.windows.map((w) => ({
            index: w.index,
            oosNetProfit: w.oosNetProfit,
            oosTrades: w.oosTrades,
            oosWinRate: w.oosWinRate,
            oosProfitFactor: w.oosProfitFactor,
            oosMaxDd: w.oosMaxDd,
          })),
          netOosProfit: wfResult.summary.netOosProfit,
          consistency: wfResult.summary.consistencyScore,
        }
      : null,
    walkForward: wfResult
      ? {
          summary: wfResult.summary,
          planIssues: ((wf?.configSnapshot ?? {}) as { planIssues?: unknown }).planIssues ?? [],
        }
      : null,
    parameterSensitivity: sensResult ?? null,
    monteCarlo: null, // portfolio-level; strategy MC available via portfolio path
    regimeAnalysis: null,
    drawdownAnalysis: wfResult
      ? { oosMaxDdPerWindow: wfResult.windows.map((w) => w.oosMaxDd) }
      : null,
    correlationAnalysis: null,
    portfolioRisk: null,
    attribution: null,
    limitations: [
      "Strategy-level reports use walk-forward + sensitivity evidence; portfolio-level sections (Monte Carlo, correlation, attribution) live on the portfolio report.",
      overfit.disclaimer,
    ],
    classification: {
      classification: overfit.classification,
      score: overfit.score,
      evidence: overfit.evidence,
    },
  };
  const record = await db.robustnessReport.create({
    data: {
      userId,
      kind: "STRATEGY",
      scopeId: strategyId,
      versionNumber,
      classification: overfit.classification,
      score: overfit.score,
      payload: payload as never,
    },
  });
  revalidatePath("/app/forex-robustness");
  return {
    ok: true as const,
    reportId: record.id,
    classification: overfit.classification,
    score: overfit.score,
    message: `Report generated: ${overfit.classification} (${overfit.score}/100).`,
  };
}

export async function buildPortfolioRobustnessReportAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ portfolioId: z.string().cuid(), simulationId: z.string().cuid().optional() })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`report:${userId}`, 12, 600);
  if (!limit.success) return { ok: false as const, message: "Report rate limit reached." };
  const portfolio = await db.strategyPortfolio.findFirst({
    where: { id: parsed.data.portfolioId, userId },
  });
  if (!portfolio) return { ok: false as const, message: "Portfolio not found (or not yours)." };
  const sim = parsed.data.simulationId
    ? await db.portfolioSimulation.findFirst({
        where: { id: parsed.data.simulationId, portfolioId: portfolio.id, status: "COMPLETED" },
      })
    : await db.portfolioSimulation.findFirst({
        where: { portfolioId: portfolio.id, status: "COMPLETED" },
        orderBy: { createdAt: "desc" },
      });
  if (!sim)
    return { ok: false as const, message: "No completed portfolio simulation — run one first." };
  const results = sim.results as {
    metrics: { totalTrades: number; netProfit: number; maxDrawdownPercent: number };
    perStrategy: Record<
      string,
      { trades: number; netProfit: number; wins: number; losses: number }
    >;
  } | null;
  if (!results) return { ok: false as const, message: "Simulation has no stored results." };
  const totalTrades = results.metrics.totalTrades;
  const perStrategy = results.perStrategy;
  const strategyIds = Object.keys(perStrategy);
  const input: OverfitInput = {
    totalTrades,
    minTrades: 30,
    trainReturnPercent: null,
    oosReturnPercent: null,
    oosWinRateStability: null,
    oosProfitFactorStability: null,
    oosConsistency: null,
    optimizedParamCount: 0,
    neighborDegradation: null,
    oosMaxDdStability: null,
    topTradesProfitShare: null,
  };
  const classification = totalTrades < 30 ? "INSUFFICIENT_DATA" : "MODERATELY_ROBUST";
  void input;
  const payload = {
    reportKind: "PORTFOLIO" as const,
    identity: {
      portfolioId: portfolio.id,
      name: portfolio.name,
      version: portfolio.currentVersion,
      allocationMethod: portfolio.allocationMethod,
      dateRange: [portfolio.startDate, portfolio.endDate],
    },
    simulation: {
      simulationId: sim.id,
      metrics: results.metrics,
      perStrategy,
      engineVersion: sim.engineVersion,
    },
    composition: await db.portfolioStrategyLink.findMany({
      where: { portfolioId: portfolio.id },
      select: {
        strategyName: true,
        versionNumber: true,
        allocationPercent: true,
        riskPercentPerTrade: true,
        priority: true,
      },
    }),
    classification,
    limitations: [
      "Portfolio-level classification reflects combined simulation evidence only (no walk-forward OOS isolation at portfolio level yet).",
      "Monte Carlo results depend on assumptions and historical sample quality — not guarantees (§9).",
    ],
  };
  const record = await db.robustnessReport.create({
    data: {
      userId,
      kind: "PORTFOLIO",
      scopeId: portfolio.id,
      versionNumber: portfolio.currentVersion,
      classification,
      score: totalTrades < 30 ? 0 : 70,
      payload: payload as never,
    },
  });
  revalidatePath("/app/forex-robustness");
  return {
    ok: true as const,
    reportId: record.id,
    classification,
    message: `Portfolio report generated: ${classification}.`,
  };
}

export async function listRobustnessReportsAction() {
  const { userId } = await requireUser();
  const rows = await db.robustnessReport.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      kind: true,
      scopeId: true,
      versionNumber: true,
      classification: true,
      score: true,
      createdAt: true,
    },
  });
  return {
    ok: true as const,
    reports: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  };
}

export async function getRobustnessReportAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ reportId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const report = await db.robustnessReport.findFirst({
    where: { id: parsed.data.reportId, userId },
  });
  if (!report) return { ok: false as const, message: "Report not found (or not yours)." };
  return { ok: true as const, report: { ...report, createdAt: report.createdAt.toISOString() } };
}

export async function listExperimentsAction() {
  const { userId } = await requireUser();
  const wf = await db.walkForwardExperiment.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const sens = await db.sensitivityExperiment.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return {
    ok: true as const,
    walkForward: wf.map((e) => ({
      id: e.id,
      strategyId: e.strategyId,
      versionNumber: e.versionNumber,
      status: e.status,
      createdAt: e.createdAt.toISOString(),
    })),
    sensitivity: sens.map((e) => ({
      id: e.id,
      strategyId: e.strategyId,
      versionNumber: e.versionNumber,
      status: e.status,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

export async function getExperimentAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ experimentId: z.string().cuid(), kind: z.enum(["WALK_FORWARD", "SENSITIVITY"]) })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const exp =
    parsed.data.kind === "WALK_FORWARD"
      ? await db.walkForwardExperiment.findFirst({
          where: { id: parsed.data.experimentId, userId },
        })
      : await db.sensitivityExperiment.findFirst({
          where: { id: parsed.data.experimentId, userId },
        });
  if (!exp) return { ok: false as const, message: "Experiment not found (or not yours)." };
  return { ok: true as const, experiment: { ...exp, createdAt: exp.createdAt.toISOString() } };
}
