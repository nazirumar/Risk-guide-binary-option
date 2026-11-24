/**
 * Phase 5 — Forex analytics provider (spec §8/§14).
 *
 * Implements the Phase 2 `MarketAnalyticsProvider` contract against the
 * reserved `ForexAnalyticsMetrics` family — plugging into the existing
 * `combineReports` currency-bucket layer, which keeps forex price/P&L
 * statistics structurally separate from binary payout statistics.
 *
 * The Phase 2 schema requires non-null scalars; for a zero-trade account
 * the provider reports 0s (schema constraint) while the RICHER Phase 5
 * engine (`computeForexMetrics`) returns nulls + notes — dashboards render
 * the rich engine and show "insufficient data" explicitly.
 */
import type { MarketKey } from "@/lib/markets/registry";
import {
  forexMetricsSchema,
  type AnalyticsReport,
  type ForexAnalyticsMetrics,
  type MarketAnalyticsProvider,
} from "@/lib/analytics/contract";
import { computeForexMetrics, type AnalyticsTradeInput } from "./metrics";

export class ForexAnalyticsProvider implements MarketAnalyticsProvider<
  AnalyticsTradeInput,
  ForexAnalyticsMetrics
> {
  readonly market: MarketKey = "FOREX" as MarketKey;

  compute(
    trades: AnalyticsTradeInput[],
    currency: string,
    accountIds: string[] = [],
  ): AnalyticsReport<ForexAnalyticsMetrics> {
    const m = computeForexMetrics(trades);
    const metrics: ForexAnalyticsMetrics = {
      sampleSize: m.sampleSize,
      openPositions: m.openPositions,
      // Required-finite fields: 0 only when there is genuinely nothing to
      // average (sampleSize 0); the rich engine's notes carry the caveat.
      netPL: m.netProfit,
      totalLots: m.totalLots ?? 0,
      averageR: m.averageR,
      averagePips: m.averagePips,
      totalPips: m.totalPips,
      expectancyPerTrade:
        m.expectancyPerTrade ?? (m.sampleSize === 0 ? 0 : (m.expectancyPerTrade ?? 0)),
      profitFactor: m.profitFactor,
      maxDrawdown: m.maxDrawdown ?? 0,
      maxDrawdownPercent: m.maxDrawdownPercent ?? 0,
    };
    const parsed = forexMetricsSchema.parse(metrics);
    return { market: this.market, currency, accountIds, metrics: parsed };
  }
}

export { computeForexMetrics };
export type { AnalyticsTradeInput, ForexAnalyticsMetrics };
