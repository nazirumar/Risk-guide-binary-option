/**
 * Phase 2 — Forex analytics provider.
 *
 * Computes ONLY from what the journal records (realized P/L on the Trade
 * spine + recorded forex details). No pip-value conversion, no margin math —
 * the forex calculation engine is Phase 3 (per the Phase 2 spec). Fields that
 * need that engine (averageR over R-multiples, pips) are derived from the
 * RECORDED values and become null when the journal has none.
 */
import { drawdownStats, equityCurve } from "@/lib/calc/equity";
import { normalizeTrades } from "@/lib/calc/normalize";
import type { TradeLike } from "@/lib/calc/types";
import type { UnifiedTrade } from "@/server/lib/trade-core";
import {
  forexMetricsSchema,
  type AnalyticsReport,
  type ForexAnalyticsMetrics,
  type MarketAnalyticsProvider,
} from "./contract";

export class ForexAnalyticsProvider implements MarketAnalyticsProvider<
  UnifiedTrade,
  ForexAnalyticsMetrics
> {
  readonly market = "FOREX" as const;

  compute(
    trades: UnifiedTrade[],
    currency: string,
    accountIds: string[] = [],
  ): AnalyticsReport<ForexAnalyticsMetrics> {
    const forexTrades = trades.filter((t) => t.market === "FOREX" && t.forex !== null);
    const closed = forexTrades.filter((t) => t.result !== "OPEN");
    const openPositions = forexTrades.length - closed.length;

    // Realized P/L lives on the spine — reuse the market-blind calc engine.
    const tradeLikes: TradeLike[] = closed.map((t) => ({
      profitLoss: t.profitLoss,
      result: t.result,
      openedAt: t.openedAt,
      asset: t.asset,
      strategy: t.strategyId,
    }));
    const normalized = normalizeTrades(tradeLikes);
    const equity = equityCurve(normalized, 0);
    const dd = drawdownStats(equity);

    const netPL = normalized.reduce((acc, t) => acc + t.profitLoss, 0);
    const grossProfit = normalized.reduce((a, t) => a + Math.max(0, t.profitLoss), 0);
    const grossLoss = normalized.reduce((a, t) => a + Math.max(0, -t.profitLoss), 0);

    const rValues = closed
      .map((t) => t.forex?.rMultiple)
      .filter((r): r is number => typeof r === "number" && Number.isFinite(r));
    const pipValues = closed
      .map((t) => t.forex?.pipsMoved)
      .filter((p): p is number => typeof p === "number" && Number.isFinite(p));
    const totalLots = forexTrades.reduce((acc, t) => acc + Number(t.forex?.volumeLots ?? 0), 0);

    const metrics: ForexAnalyticsMetrics = {
      sampleSize: closed.length,
      openPositions,
      netPL,
      totalLots,
      averageR: rValues.length > 0 ? rValues.reduce((a, r) => a + r, 0) / rValues.length : null,
      averagePips:
        pipValues.length > 0 ? pipValues.reduce((a, p) => a + p, 0) / pipValues.length : null,
      totalPips: pipValues.length > 0 ? pipValues.reduce((a, p) => a + p, 0) : null,
      expectancyPerTrade: closed.length > 0 ? netPL / closed.length : 0,
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : null,
      maxDrawdown: dd.maxDrawdown,
      maxDrawdownPercent: dd.maxDrawdownPercent,
    };

    return {
      market: this.market,
      currency,
      accountIds,
      metrics: forexMetricsSchema.parse(metrics) as ForexAnalyticsMetrics,
    };
  }
}

/** Singleton instance for service wiring. */
export const forexAnalyticsProvider = new ForexAnalyticsProvider();
