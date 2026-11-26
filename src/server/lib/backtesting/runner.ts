/**
 * Phase 11 — Backtest run orchestration (spec §3G/§17/§18).
 *
 * Server-side execution ONLY (§18: never trust client metrics). The config
 * snapshot is frozen at creation; results persist with trades + equity points;
 * every run records data quality, assumptions and warnings. Runs are bounded
 * (MAX_CANDLES_PER_RUN) so synchronous execution stays fast and safe.
 */
import { db } from "@/lib/db";
import { resolveInstrumentSpec, type ForexInstrumentSpec } from "@/lib/forex/instrument-spec";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import { backtestConfigSchema, type BacktestConfig } from "@/lib/backtesting/types";
import { runSimulation } from "@/lib/backtesting/simulator";
import { computeAnalytics, type AnalyticsResult } from "@/lib/backtesting/analytics";
import { getStrategy } from "@/lib/backtesting/strategies";
import { loadCandles, MAX_CANDLES_PER_DATASET } from "./datasets";

export const MAX_CANDLES_PER_RUN = 60_000;

export interface RunSummary {
  id: string;
  name: string;
  strategyKey: string;
  strategyVersion: string;
  status: string;
  datasetId: string;
  datasetName: string;
  symbol: string;
  timeframe: string;
  netProfit: number | null;
  returnPercent: number | null;
  totalTrades: number | null;
  maxDrawdownPercent: number | null;
  fromDate: string | null;
  toDate: string | null;
  createdAt: string;
  finishedAt: string | null;
  archived: boolean;
}

function specFor(symbol: string): ForexInstrumentSpec | null {
  const result = resolveInstrumentSpec({ symbol } as never);
  return result.ok ? result.spec : null;
}

/** Create + execute a run synchronously (bounded by MAX_CANDLES_PER_RUN). */
export async function executeBacktest(args: {
  userId: string;
  config: unknown;
  name: string;
}): Promise<{ ok: boolean; message: string; runId?: string }> {
  const parsed = backtestConfigSchema.safeParse(args.config);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid configuration." };
  }
  const config = parsed.data;
  const strategy = getStrategy(config.strategy.key);
  if (!strategy) return { ok: false, message: `Unknown strategy "${config.strategy.key}".` };
  // Strategy params validated against the strategy's own schema.
  const paramsResult = strategy.paramsSchema.safeParse({
    ...strategy.defaultParams,
    ...config.strategy.params,
  });
  if (!paramsResult.success) {
    return {
      ok: false,
      message: `Invalid strategy parameters: ${paramsResult.error.issues[0]?.message ?? "unknown"}`,
    };
  }
  config.strategy.params = paramsResult.data as Record<string, unknown>;

  const spec = specFor(config.market.symbol);
  if (!spec)
    return {
      ok: false,
      message: `Unknown instrument "${config.market.symbol}" — use a supported symbol.`,
    };

  const start = new Date(config.market.startDate);
  const end = new Date(config.market.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) {
    return { ok: false, message: "Invalid start/end dates." };
  }

  const loaded = await loadCandles({
    userId: args.userId,
    datasetId: config.market.datasetId,
    maxCandles: MAX_CANDLES_PER_DATASET,
  });
  if (!loaded.ok || !loaded.dataset)
    return { ok: false, message: loaded.message ?? "Dataset could not be loaded." };
  const dataset = loaded.dataset;
  if (dataset.symbol.toUpperCase() !== config.market.symbol.toUpperCase()) {
    return {
      ok: false,
      message: `Dataset is ${dataset.symbol} — configuration targets ${config.market.symbol}.`,
    };
  }
  if (dataset.timeframe !== config.market.timeframe) {
    return {
      ok: false,
      message: `Dataset is ${dataset.timeframe} — configuration targets ${config.market.timeframe}.`,
    };
  }
  // Slice to the requested window.
  const candles = loaded.candles.filter(
    (c) => c.time >= start.getTime() && c.time <= end.getTime(),
  );
  if (candles.length < 50) {
    return {
      ok: false,
      message: `Only ${candles.length} candles in the requested window — at least 50 are required for meaningful results.`,
    };
  }

  // Data quality report for the ACTUAL simulated window (disclosed with results).
  const { validateCandleSet } = await import("@/lib/backtesting/data-quality");
  const timeframe = config.market.timeframe as Parameters<typeof validateCandleSet>[1];
  const quality = validateCandleSet(candles, timeframe);

  // News blackout source: Phase 8 HIGH-impact events for the symbol's currencies.
  let newsEventTimes: number[] | undefined;
  if (config.filters.newsBlackoutMinutes > 0) {
    const currencies = [spec.base, spec.quote];
    const events = await db.economicEvent.findMany({
      where: {
        currency: { in: currencies },
        impact: "HIGH",
        scheduledAt: { gte: start, lte: end },
      },
      select: { scheduledAt: true },
      take: 2000,
    });
    newsEventTimes = events.map((e) => e.scheduledAt.getTime());
  }

  const run = await db.backtestRun.create({
    data: {
      userId: args.userId,
      datasetId: config.market.datasetId,
      name: args.name,
      strategyKey: config.strategy.key,
      strategyVersion: config.strategy.version,
      configSnapshot: JSON.parse(JSON.stringify(config)),
      status: "RUNNING",
      progressTotal: Math.min(candles.length, MAX_CANDLES_PER_RUN),
      dataQuality: JSON.parse(JSON.stringify(quality)),
      startedAt: new Date(),
    },
  });

  try {
    const simCandles = candles.slice(0, MAX_CANDLES_PER_RUN);
    if (candles.length > MAX_CANDLES_PER_RUN) {
      // Truncated runs are disclosed — never silently partial (§4/§12).
      (quality as unknown as { truncated: boolean }).truncated = true;
    }
    const rates = buildReferenceRateProvider();
    const sim = runSimulation(simCandles, config, {
      spec,
      rates,
      newsEventTimes,
      maxCandles: MAX_CANDLES_PER_RUN,
    });
    const analytics: AnalyticsResult = computeAnalytics(sim, config.account.startingBalance);

    await persistRunResults(run.id, sim, analytics, simCandles);
    await db.backtestRun.update({
      where: { id: run.id },
      data: {
        status: "COMPLETED",
        results: JSON.parse(JSON.stringify(analytics)),
        assumptions: JSON.parse(JSON.stringify(sim.assumptions)),
        warnings: JSON.parse(
          JSON.stringify({ items: sim.warnings, truncated: candles.length > MAX_CANDLES_PER_RUN }),
        ),
        finishedAt: new Date(),
        progressCandles: sim.barsProcessed,
      },
    });
    return {
      ok: true,
      message: `Backtest completed: ${analytics.core.closedTrades} closed trades, net ${analytics.core.netProfit}.`,
      runId: run.id,
    };
  } catch (err) {
    await db.backtestRun.update({
      where: { id: run.id },
      data: {
        status: "FAILED",
        error: err instanceof Error ? err.message.slice(0, 500) : "simulation failed",
        finishedAt: new Date(),
      },
    });
    return {
      ok: false,
      message: `Backtest failed: ${err instanceof Error ? err.message : "unknown error"}`,
      runId: run.id,
    };
  }
}

async function persistRunResults(
  runId: string,
  sim: import("@/lib/backtesting/types").SimulationOutput,
  analytics: AnalyticsResult,
  candles: import("@/lib/backtesting/types").Candle[],
): Promise<void> {
  // Trades in chunks.
  const tradeRows = sim.trades.map((t) => ({
    runId,
    seq: t.seq,
    ticket: t.ticket,
    direction: t.direction,
    volumeLots: t.volumeLots.toString(),
    entryTime: new Date(t.entryTime),
    entryPrice: t.entryPrice.toString(),
    exitTime: t.exitTime ? new Date(t.exitTime) : null,
    exitPrice: t.exitPrice != null ? t.exitPrice.toString() : null,
    stopLoss: t.stopLoss != null ? t.stopLoss.toString() : null,
    takeProfit: t.takeProfit != null ? t.takeProfit.toString() : null,
    profit: t.profit.toString(),
    grossProfit: t.grossProfit.toString(),
    commission: t.commission.toString(),
    swap: t.swap.toString(),
    spreadCost: t.spreadCost.toString(),
    slippageCost: t.slippageCost.toString(),
    rMultiple: t.rMultiple != null ? t.rMultiple.toString() : null,
    status: t.status,
    entryReason: t.entryReason.slice(0, 200),
    exitReason: t.exitReason?.slice(0, 200) ?? null,
    partialExits: t.partialExits,
    durationMs: t.durationMs,
    setupTag: t.setupTag ?? null,
  }));
  for (let i = 0; i < tradeRows.length; i += 1000) {
    await db.backtestTrade.createMany({ data: tradeRows.slice(i, i + 1000) });
  }
  // Equity points (already sampled ≤ ~3000 by the simulator).
  if (sim.equityCurve.length > 0) {
    const pointRows = sim.equityCurve.map((p, idx) => ({
      runId,
      seq: idx,
      time: new Date(p.time),
      equity: p.equity.toString(),
      balance: p.balance.toString(),
      drawdown: p.drawdownPercent.toString(),
    }));
    for (let i = 0; i < pointRows.length; i += 1000) {
      await db.backtestEquityPoint.createMany({
        data: pointRows.slice(i, i + 1000),
        skipDuplicates: true,
      });
    }
  }
  void candles;
}

export async function listRuns(userId: string): Promise<RunSummary[]> {
  const runs = await db.backtestRun.findMany({
    where: { userId, archived: false },
    orderBy: { createdAt: "desc" },
    include: {
      dataset: {
        select: { name: true, symbol: true, timeframe: true, fromDate: true, toDate: true },
      },
    },
    take: 100,
  });
  return runs.map((r) => {
    const results = r.results as AnalyticsResult | null;
    return {
      id: r.id,
      name: r.name,
      strategyKey: r.strategyKey,
      strategyVersion: r.strategyVersion,
      status: r.status,
      datasetId: r.datasetId,
      datasetName: r.dataset.name,
      symbol: r.dataset.symbol,
      timeframe: r.dataset.timeframe,
      netProfit: results ? results.core.netProfit : null,
      returnPercent: results ? results.core.returnOnInitialCapitalPercent : null,
      totalTrades: results ? results.core.closedTrades : null,
      maxDrawdownPercent: results ? results.core.maxDrawdownPercent : null,
      fromDate: r.dataset.fromDate?.toISOString() ?? null,
      toDate: r.dataset.toDate?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      archived: r.archived,
    };
  });
}

/** Fair-comparison guard (§15): material configuration differences are listed. */
export function comparisonWarnings(
  summaries: { config: BacktestConfig; datasetSource: string }[],
): string[] {
  const warnings: string[] = [];
  if (summaries.length < 2) return warnings;
  const first = summaries[0];
  const dates = new Set(
    summaries.map((s) => `${s.config.market.startDate}..${s.config.market.endDate}`),
  );
  if (dates.size > 1)
    warnings.push("Runs cover DIFFERENT date ranges — performance is not directly comparable.");
  const symbols = new Set(summaries.map((s) => s.config.market.symbol));
  if (symbols.size > 1)
    warnings.push("Runs target DIFFERENT instruments — different volatility and cost profiles.");
  const timeframes = new Set(summaries.map((s) => s.config.market.timeframe));
  if (timeframes.size > 1) warnings.push("Runs use DIFFERENT timeframes.");
  const balances = new Set(summaries.map((s) => s.config.account.startingBalance));
  if (balances.size > 1)
    warnings.push(
      "Starting balances differ — percentage returns are comparable, absolute profits are not.",
    );
  const spreads = new Set(
    summaries.map(
      (s) => `${s.config.execution.spreadModel}:${s.config.execution.fixedSpreadPoints}`,
    ),
  );
  if (spreads.size > 1)
    warnings.push("Cost assumptions (spread) differ — cost impact is not comparable.");
  const sources = new Set(summaries.map((s) => s.datasetSource));
  if (sources.size > 1) warnings.push("Historical data sources differ (MT5 sync vs CSV import).");
  const risks = new Set(summaries.map((s) => JSON.stringify(s.config.risk)));
  if (risks.size > 1)
    warnings.push(
      "Risk settings differ — differences in results may come from risk policy, not the strategy.",
    );
  return warnings;
}
