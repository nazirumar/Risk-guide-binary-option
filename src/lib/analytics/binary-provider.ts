/**
 * Phase 2 — Binary Options analytics provider.
 *
 * Wraps the existing, independently-verified calc engine (calc/rates.ts,
 * calc/equity.ts) — the SAME functions that power the dashboard today. The
 * provider layer adds the market + currency envelope so reports can be
 * combined without leaking metrics across markets.
 */
import { computeStats, countTrades } from "@/lib/calc/rates";
import { computeEquityStats } from "@/lib/calc/equity";
import { normalizeTrades } from "@/lib/calc/normalize";
import type { TradeLike } from "@/lib/calc/types";
import {
  binaryMetricsSchema,
  type AnalyticsReport,
  type BinaryAnalyticsMetrics,
  type MarketAnalyticsProvider,
} from "./contract";

export class BinaryAnalyticsProvider implements MarketAnalyticsProvider<
  TradeLike,
  BinaryAnalyticsMetrics
> {
  readonly market = "BINARY_OPTIONS" as const;

  compute(
    trades: TradeLike[],
    currency: string,
    accountIds: string[] = [],
  ): AnalyticsReport<BinaryAnalyticsMetrics> {
    const stats = computeStats(trades);
    // Equity walk starts at 0 and accumulates realized P/L — drawdown is
    // computed on the P/L curve, independent of any starting balance.
    const equity = computeEquityStats(trades, 0);
    // Total staked = Σ stakes over CLOSED trades (wins + losses + ties).
    const totalStaked = normalizeTrades(trades).reduce((acc, t) => acc + t.stake, 0);
    const counts = countTrades(normalizeTrades(trades));

    const metrics: BinaryAnalyticsMetrics = {
      sampleSize: counts.total,
      winRate: stats.winRate,
      lossRate: stats.lossRate,
      tieRate: stats.tieRate,
      averagePayout: stats.averagePayout,
      breakEvenWinRate: stats.breakEvenWinRate,
      expectancyPerTrade: stats.expectancyPerTrade,
      expectancyInR: stats.expectancyInR,
      profitFactor: Number.isFinite(stats.profitFactor) ? stats.profitFactor : null,
      netPL: stats.netProfit,
      totalStaked,
      longestWinStreak: equity.streaks.longestWinStreak,
      longestLossStreak: equity.streaks.longestLossStreak,
      maxDrawdown: equity.drawdown.maxDrawdown,
      maxDrawdownPercent: equity.drawdown.maxDrawdownPercent,
    };

    return {
      market: this.market,
      currency,
      accountIds,
      metrics: binaryMetricsSchema.parse(metrics) as BinaryAnalyticsMetrics,
    };
  }
}

/** Singleton instance for service wiring. */
export const binaryAnalyticsProvider = new BinaryAnalyticsProvider();
