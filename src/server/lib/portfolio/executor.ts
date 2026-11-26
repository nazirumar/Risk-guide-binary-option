/**
 * Phase 14 — Portfolio job executor (spec §17).
 * Mirrors the Phase 11 chunk pattern: the CLIENT drives chunk execution
 * (`runPortfolioJobChunkAction`), each chunk has a 40s wall-clock budget,
 * progress/cancel/idempotency live in `PortfolioJob`, results are persisted
 * incrementally. Every individual strategy evaluation goes through the Phase 11
 * engine (`executeBacktest`) — no competing engine (§5).
 */
import { db } from "@/lib/db";
import { buildGrid, type ParamRange } from "@/lib/backtesting/optimization";
import {
  combinePortfolio,
  symbolCurrencies,
  type CombineInput,
  type PortfolioLinkConfig,
  type SourceTrade,
  type ConflictPolicy,
} from "@/lib/portfolio/combine";
import {
  buildWalkForwardPlan,
  selectTrainingWinner,
  summarizeWalkForward,
  type WfWindowResult,
} from "@/lib/robustness/walkforward";
import {
  compileStrategy,
  registerCompiledStrategy,
  unregisterCompiledStrategy,
} from "@/lib/strategy-builder/compile";
import { getCondition } from "@/lib/strategy-builder/catalog";
import type { StrategyDefinitionDoc } from "@/lib/strategy-builder/types";
import { executeBacktest } from "@/server/lib/backtesting/runner";
import { loadDatasetCandles } from "@/server/lib/research/replay";
import { aggregateCandles, type Timeframe } from "@/lib/research";

const CHUNK_BUDGET_MS = 40_000;

export interface PortfolioJobPayload {
  kind: "PORTFOLIO_SIM" | "WALK_FORWARD" | "SENSITIVITY";
  // PORTFOLIO_SIM
  simulationId?: string;
  portfolioId?: string;
  datasetId?: string;
  startDate?: string;
  endDate?: string;
  capital?: number;
  policy?: ConflictPolicy;
  risk?: CombineInput["risk"];
  links?: {
    strategyId: string;
    versionNumber: number;
    name: string;
    riskPercentPerTrade: number;
    priority: number;
    allocationPercent: number;
    instruments: string[];
    maxSimultaneousPositions: number;
    maxDailyTrades: number;
  }[];
  // WALK_FORWARD
  strategyId?: string;
  versionNumber?: number;
  plan?: {
    windows: {
      index: number;
      trainStart: string;
      trainEnd: string;
      validationStart: string | null;
      validationEnd: string | null;
      oosStart: string;
      oosEnd: string;
    }[];
  };
  combos?: { path: string; values: number[] }[];
  objective?: "NET_PROFIT" | "PROFIT_FACTOR" | "SHARPE";
  // SENSITIVITY
  grid?: { path: string; values: number[] }[];
  // Internal progress bookkeeping
  doneRuns?: { key: string; runId: string }[];
  windowsDone?: number[];
  combosDone?: number[];
}

/** Read CLOSED trades of a run as SourceTrade rows (Phase 11 → portfolio). */
async function loadSourceTrades(
  runId: string,
  strategyId: string,
  symbol: string,
): Promise<SourceTrade[]> {
  const rows = await db.backtestTrade.findMany({
    where: { runId, status: "CLOSED" },
    orderBy: { seq: "asc" },
  });
  return rows.map((t) => ({
    strategyId,
    seq: t.seq,
    direction: t.direction === "LONG" ? "LONG" : "SHORT",
    symbol,
    currencies: symbolCurrencies(symbol),
    entryTime: t.entryTime.getTime(),
    exitTime: (t.exitTime ?? t.entryTime).getTime(),
    rMultiple: t.rMultiple != null ? Number(t.rMultiple) : null,
    sourceNetProfit: Number(t.profit),
    commission: Number(t.commission),
    swap: Number(t.swap),
    spreadCost: Number(t.spreadCost),
    slippageCost: Number(t.slippageCost),
    exitReason: t.exitReason ?? "",
  }));
}

async function versionDef(
  userId: string,
  strategyId: string,
  versionNumber: number,
): Promise<StrategyDefinitionDoc | null> {
  const s = await db.builderStrategy.findFirst({ where: { id: strategyId, userId } });
  if (!s) return null;
  const v = await db.builderStrategyVersion.findUnique({
    where: { strategyId_versionNumber: { strategyId, versionNumber } },
  });
  return v ? (v.definition as unknown as StrategyDefinitionDoc) : null;
}

function objectiveValue(metrics: Record<string, unknown> | undefined, objective: string): number {
  if (!metrics) return -Infinity;
  const core = metrics.core as Record<string, number | null> | undefined;
  if (objective === "PROFIT_FACTOR") return core?.profitFactor ?? -Infinity;
  if (objective === "SHARPE") return core?.sharpeRatio ?? -Infinity;
  return core?.netProfit ?? -Infinity;
}

/** Last recorded entry price per run (for portfolio margin math). */
async function lastEntryPrice(runId: string): Promise<number | null> {
  const t = await db.backtestTrade.findFirst({
    where: { runId },
    orderBy: { seq: "desc" },
    select: { entryPrice: true },
  });
  return t ? Number(t.entryPrice) : null;
}

/** Execute ONE strategy backtest through the Phase 11 engine with overrides. */
async function runOne(
  userId: string,
  payload: PortfolioJobPayload,
  def: StrategyDefinitionDoc,
  overrides: Record<string, number> | undefined,
  key: string,
  startDate: string,
  endDate: string,
  name: string,
  riskPercent: number,
): Promise<{ ok: boolean; runId?: string; message?: string }> {
  const loaded = await loadDatasetCandles(userId, payload.datasetId!, 60_000);
  if (!loaded.ok) return { ok: false, message: loaded.message ?? "dataset unavailable" };
  let htf: import("@/lib/backtesting/types").Candle[] | undefined;
  if (def.meta.htfTimeframe) {
    try {
      htf = aggregateCandles(
        loaded.candles,
        loaded.timeframe as Timeframe,
        def.meta.htfTimeframe as Timeframe,
      ).candles;
    } catch {
      htf = undefined;
    }
  }
  const compiled = compileStrategy(def, key, { htfCandles: htf, paramOverrides: overrides });
  registerCompiledStrategy(key, compiled);
  try {
    const result = await executeBacktest({
      userId,
      name,
      config: {
        market: {
          symbol: loaded.symbol ?? "EURUSD",
          timeframe: loaded.timeframe ?? "M15",
          datasetId: payload.datasetId!,
          startDate,
          endDate,
        },
        account: {
          startingBalance: payload.capital ?? 10000,
          currency: "USD",
          leverage: 100,
          riskPercentPerTrade: riskPercent,
        },
        strategy: { key, version: "p14", params: {}, direction: def.entryAction.direction },
        execution: {
          spreadModel: "FIXED",
          fixedSpreadPoints: 12,
          slippageModel: "FIXED_PIPS",
          slippageValue: 0.5,
          commissionModel: "PER_LOT_ROUND_TRIP",
          commissionValue: 7,
          swapLongAnnualPercent: 0,
          swapShortAnnualPercent: 0,
        },
        risk: {
          sizingMethod: "PERCENT_BALANCE",
          sizingValue: riskPercent / 100,
          maxOpenRiskPercent: 6,
          maxDailyLossPercent: 5,
          maxDrawdownPercent: 25,
          maxConcurrentPositions: 1,
          maxTradesPerDay: 50,
          maxConsecutiveLosses: 0,
          maxMarginUtilizationPercent: 80,
          maxExposurePercent: 0,
        },
        filters: {
          sessionStartUtc: "",
          sessionEndUtc: "",
          weekdays: [],
          newsBlackoutMinutes: def.filters.newsBlackoutMinutes,
          minAtrPercent: null,
          maxAtrPercent: null,
        },
      },
    });
    return result;
  } finally {
    unregisterCompiledStrategy(key);
  }
}

/**
 * Run ONE chunk of the job within the wall-clock budget.
 * Returns the updated job state for the client loop.
 */
export async function runJobChunk(
  jobId: string,
  userId: string,
): Promise<{
  ok: boolean;
  status?: string;
  progress?: number;
  message?: string;
  result?: unknown;
}> {
  const job0 = await db.portfolioJob.findFirst({ where: { id: jobId, userId } });
  if (!job0) return { ok: false, message: "Job not found (or not yours)." };
  let job = job0;
  if (["COMPLETED", "CANCELLED", "FAILED"].includes(job.status)) {
    return {
      ok: true,
      status: job.status,
      progress: job.progress,
      result: job.result ?? undefined,
    };
  }
  if (job.cancelRequested) {
    await db.portfolioJob.update({
      where: { id: job.id },
      data: { status: "CANCELLED", updatedAt: new Date() },
    });
    return { ok: true, status: "CANCELLED", progress: job.progress };
  }
  const payload = job.payload as unknown as PortfolioJobPayload;
  const started = Date.now();

  try {
    if (job.kind === "PORTFOLIO_SIM") {
      const links = payload.links ?? [];
      const total = links.length + 1;
      if (job.chunksTotal !== total)
        await db.portfolioJob.update({ where: { id: job.id }, data: { chunksTotal: total } });
      const doneRuns = payload.doneRuns ?? [];
      const nextIdx = links.findIndex((_, i) => !doneRuns.some((r) => r.key === `done${i}`));
      if (nextIdx >= 0) {
        const link = links[nextIdx];
        const def = await versionDef(userId, link.strategyId, link.versionNumber);
        if (!def) throw new Error(`Strategy ${link.name} v${link.versionNumber} unavailable`);
        const key = `portfolio:${job.id}:link${nextIdx}`;
        const res = await runOne(
          userId,
          payload,
          def,
          undefined,
          key,
          payload.startDate!,
          payload.endDate!,
          `${payload.portfolioId} link ${nextIdx}`,
          link.riskPercentPerTrade,
        );
        if (!res.ok) throw new Error(res.message ?? "backtest failed");
        doneRuns.push({ key: `done${nextIdx}`, runId: res.runId! });
        const updated = await db.portfolioJob.update({
          where: { id: job.id },
          data: {
            payload: { ...payload, doneRuns } as never,
            progress: Math.max(job.progress, Math.round(((nextIdx + 1) / total) * 100)),
            updatedAt: new Date(),
          },
        });
        return { ok: true, status: updated.status, progress: updated.progress };
      }
      // Final chunk: combine all runs' trades.
      const trades: SourceTrade[] = [];
      const symbolPrices: Record<string, number> = {};
      const stopDistances: Record<string, number> = {};
      const linkConfigs: PortfolioLinkConfig[] = [];
      for (let i = 0; i < links.length; i++) {
        const done = doneRuns.find((r) => r.key === `done${i}`);
        if (!done) throw new Error(`Link ${i} has no completed run`);
        const run = await db.backtestRun.findUnique({ where: { id: done.runId } });
        const symbol =
          (run?.configSnapshot as { market?: { symbol?: string } } | null)?.market?.symbol ??
          "EURUSD";
        const link = links[i];
        const src = await loadSourceTrades(done.runId, link.strategyId, symbol);
        trades.push(...src);
        linkConfigs.push({
          strategyId: link.strategyId,
          enabled: true,
          priority: link.priority,
          riskPercentPerTrade: link.riskPercentPerTrade,
          maxSimultaneousPositions: link.maxSimultaneousPositions,
          maxDailyTrades: link.maxDailyTrades,
          allocationPercent: link.allocationPercent,
          instruments: link.instruments,
        });
        if (symbolPrices[symbol] == null)
          symbolPrices[symbol] = (await lastEntryPrice(done.runId)) ?? 1.1;
        stopDistances[symbol] = stopDistances[symbol] ?? 0.0015;
      }
      const combined = combinePortfolio({
        initialCapital: payload.capital ?? 10000,
        policy: payload.policy ?? "ALL_SUBJECT_TO_RISK",
        risk: payload.risk!,
        links: linkConfigs,
        trades,
        symbolPrices,
        stopDistances,
      });
      await db.portfolioSimulation.update({
        where: { id: payload.simulationId! },
        data: {
          status: "COMPLETED",
          progress: 100,
          results: {
            metrics: combined.metrics,
            equityCurve: combined.equityCurve,
            drawdown: combined.drawdown,
            rejected: combined.rejected,
            perStrategy: combined.perStrategy,
          } as never,
          trades: combined.trades as never,
          completedAt: new Date(),
        },
      });
      const updated = await db.portfolioJob.update({
        where: { id: job.id },
        data: {
          status: "COMPLETED",
          progress: 100,
          result: {
            metrics: combined.metrics,
            trades: combined.trades.length,
            rejected: combined.rejected.length,
            simulationId: payload.simulationId,
          } as never,
          updatedAt: new Date(),
        },
      });
      return {
        ok: true,
        status: updated.status,
        progress: 100,
        result: updated.result ?? undefined,
      };
    }

    if (job.kind === "WALK_FORWARD") {
      const plan = payload.plan!;
      const combos = payload.combos ?? [];
      const windows = plan.windows;
      const total = windows.length * (combos.length + 2) + 1;
      const windowsDone = payload.windowsDone ?? [];
      const nextWindow = windows.find((w) => !windowsDone.includes(w.index));
      if (nextWindow) {
        const def = await versionDef(userId, payload.strategyId!, payload.versionNumber!);
        if (!def) throw new Error("Strategy version unavailable");
        const grid = buildGrid(
          combos.map((c) => ({ name: c.path, values: c.values })) as ParamRange[],
        ).combos.slice(0, 12);
        const windowResults: WfWindowResult[] =
          (job.result as { windows?: WfWindowResult[] } | null)?.windows ?? [];
        const key = `wf:${job.id}:w${nextWindow.index}`;
        // 1) Train: best objective on the training window.
        let best: { params: Record<string, number>; objective: number } | null = null;
        for (let comboIdx = 0; comboIdx < grid.length; comboIdx++) {
          const combo = grid[comboIdx];
          const overrides: Record<string, number> = {};
          for (const c of combos) {
            const v = combo[c.path];
            if (v != null) overrides[c.path] = v;
          }
          const res = await runOne(
            userId,
            payload,
            def,
            overrides,
            `${key}:t${comboIdx}`,
            nextWindow.trainStart,
            nextWindow.trainEnd,
            `WF w${nextWindow.index} train`,
            1,
          );
          if (!res.ok) throw new Error(res.message ?? "train run failed");
          const run = await db.backtestRun.findUnique({
            where: { id: res.runId! },
            select: { results: true },
          });
          const obj = objectiveValue(
            (run?.results ?? undefined) as Record<string, unknown> | undefined,
            payload.objective ?? "NET_PROFIT",
          );
          if (best == null || obj > best.objective) best = { params: combo, objective: obj };
        }
        // 2) Validation on the winner (recorded, NOT used for selection — §6).
        let validationNet: number | null = null;
        let validationTrades: number | null = null;
        if (nextWindow.validationStart && best) {
          const res = await runOne(
            userId,
            payload,
            def,
            best.params,
            `${key}:v`,
            nextWindow.validationStart,
            nextWindow.validationEnd!,
            `WF w${nextWindow.index} validation`,
            1,
          );
          if (!res.ok) throw new Error(res.message ?? "validation run failed");
          const run = await db.backtestRun.findUnique({
            where: { id: res.runId! },
            select: { results: true },
          });
          const core = ((run?.results ?? {}) as { core?: Record<string, number | null> }).core;
          validationNet = core?.netProfit ?? null;
          validationTrades = core?.closedTrades ?? null;
        }
        // 3) OOS on the FROZEN winner.
        const oosRes = await runOne(
          userId,
          payload,
          def,
          best?.params ?? {},
          `${key}:o`,
          nextWindow.oosStart,
          nextWindow.oosEnd,
          `WF w${nextWindow.index} OOS`,
          1,
        );
        if (!oosRes.ok) throw new Error(oosRes.message ?? "OOS run failed");
        const oosRun = await db.backtestRun.findUnique({
          where: { id: oosRes.runId! },
          select: { results: true },
        });
        const core = ((oosRun?.results ?? {}) as { core?: Record<string, number | null> }).core;
        const oosTrades = core?.closedTrades ?? 0;
        windowResults.push({
          index: nextWindow.index,
          status:
            oosTrades < ((payload as { minTradesPerWindow?: number }).minTradesPerWindow ?? 10)
              ? "SKIPPED_INSUFFICIENT_TRADES"
              : "COMPLETED",
          trainBestParams: best?.params ?? null,
          trainObjective: best?.objective ?? null,
          validationTrades,
          validationNetProfit: validationNet,
          oosTrades,
          oosNetProfit: core?.netProfit ?? null,
          oosWinRate: core?.winRatePercent ?? null,
          oosProfitFactor: core?.profitFactor ?? null,
          oosMaxDd: core?.maxDrawdownPercent ?? null,
          oosAverageR: core?.averageR ?? null,
        });
        windowsDone.push(nextWindow.index);
        const progress = Math.max(
          job.progress,
          Math.round((windowsDone.length / windows.length) * 100),
        );
        const upd2 = await db.portfolioJob.update({
          where: { id: job.id },
          data: {
            payload: { ...payload, windowsDone } as never,
            result: { windows: windowResults } as never,
            progress,
            updatedAt: new Date(),
          },
        });
        job = upd2;
        return { ok: true, status: "RUNNING", progress };
      }
      // Finalize.
      const windowResults: WfWindowResult[] =
        (job.result as { windows?: WfWindowResult[] } | null)?.windows ?? [];
      const summary = summarizeWalkForward(windowResults);
      const inSampleAgg = windowResults.reduce((s, w) => s + (w.trainObjective ?? 0), 0);
      const result = {
        windows: windowResults,
        summary,
        inSampleAggregateObjective: Math.round(inSampleAgg * 100) / 100,
      };
      await db.walkForwardExperiment.updateMany({
        where: { id: job.refId, userId },
        data: { status: "COMPLETED", result: result as never },
      });
      const updated = await db.portfolioJob.update({
        where: { id: job.id },
        data: {
          status: "COMPLETED",
          progress: 100,
          result: result as never,
          updatedAt: new Date(),
        },
      });
      return { ok: true, status: updated.status, progress: 100, result };
    }

    if (job.kind === "SENSITIVITY") {
      const def = await versionDef(userId, payload.strategyId!, payload.versionNumber!);
      if (!def) throw new Error("Strategy version unavailable");
      const grid = payload.grid ?? [];
      const combos = buildGrid(
        grid.map((c) => ({ name: c.path, values: c.values })) as ParamRange[],
      ).combos.slice(0, 25);
      const combosDone = payload.combosDone ?? [];
      while (combosDone.length < combos.length && Date.now() - started < CHUNK_BUDGET_MS) {
        const combo = combos[combosDone.length];
        const overrides: Record<string, number> = {};
        for (const c of grid) {
          const v = combo[c.path];
          if (v != null) overrides[c.path] = v;
        }
        const key = `sens:${job.id}:${combosDone.length}`;
        const res = await runOne(
          userId,
          payload,
          def,
          overrides,
          key,
          payload.startDate!,
          payload.endDate!,
          `Sensitivity ${combosDone.length + 1}`,
          1,
        );
        if (!res.ok) throw new Error(res.message ?? "sensitivity run failed");
        const run = await db.backtestRun.findUnique({
          where: { id: res.runId! },
          select: { results: true },
        });
        const core = ((run?.results ?? {}) as { core?: Record<string, number | null> }).core;
        const stored =
          (job.result as { rows?: { params: Record<string, number>; objective: number }[] } | null)
            ?.rows ?? [];
        stored.push({ params: combo, objective: Number(core?.netProfit ?? -Infinity) });
        combosDone.push(combosDone.length);
        const upd = await db.portfolioJob.update({
          where: { id: job.id },
          data: {
            payload: { ...payload, combosDone } as never,
            result: { rows: stored } as never,
            progress: Math.round((combosDone.length / combos.length) * 100),
            updatedAt: new Date(),
          },
        });
        job = upd;
      }
      if (combosDone.length < combos.length) {
        return {
          ok: true,
          status: "RUNNING",
          progress: Math.round((combosDone.length / combos.length) * 100),
        };
      }
      // Finalize: parameter stability + neighbor degradation (from recorded rows).
      const stored =
        (job.result as { rows?: { params: Record<string, number>; objective: number }[] } | null)
          ?.rows ?? [];
      const { parameterStability } = await import("@/lib/backtesting/optimization");
      const stability = parameterStability(
        grid.map((g) => g.path),
        stored,
      );
      const objectives = stored.map((r) => r.objective).filter((v) => Number.isFinite(v));
      const bestObj = objectives.length > 0 ? Math.max(...objectives) : 0;
      const neighborDrops =
        objectives.length > 1
          ? objectives.map((o) => (bestObj !== 0 ? Math.abs((bestObj - o) / bestObj) : 0))
          : [];
      const neighborDegradation =
        neighborDrops.length > 0
          ? Math.round((neighborDrops.reduce((a, b) => a + b, 0) / neighborDrops.length) * 1000) /
            1000
          : null;
      const result = {
        combos: stored,
        stability,
        neighborDegradation,
        comboCount: combos.length,
        capped: combos.length >= 25,
      };
      await db.sensitivityExperiment.updateMany({
        where: { id: job.refId, userId },
        data: { status: "COMPLETED", result: result as never },
      });
      const updated = await db.portfolioJob.update({
        where: { id: job.id },
        data: {
          status: "COMPLETED",
          progress: 100,
          result: result as never,
          updatedAt: new Date(),
        },
      });
      void getCondition; // catalog import kept for future param-path validation
      return { ok: true, status: updated.status, progress: 100, result };
    }

    return { ok: false, message: `Unknown job kind ${job.kind}` };
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 500) : "chunk failed";
    await db.portfolioJob.update({
      where: { id: job0.id },
      data: { status: "FAILED", error: message, updatedAt: new Date() },
    });
    if (job0.kind === "WALK_FORWARD")
      await db.walkForwardExperiment.updateMany({
        where: { id: job0.refId, userId },
        data: { status: "FAILED", error: message },
      });
    if (job0.kind === "SENSITIVITY")
      await db.sensitivityExperiment.updateMany({
        where: { id: job0.refId, userId },
        data: { status: "FAILED", error: message },
      });
    if (job0.kind === "PORTFOLIO_SIM" && payload.simulationId)
      await db.portfolioSimulation.update({
        where: { id: payload.simulationId },
        data: { status: "FAILED", error: message },
      });
    return { ok: false, message };
  }
}
