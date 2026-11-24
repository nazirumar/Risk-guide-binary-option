/**
 * Phase 2 — Unified reporting: combine market analytics reports into one
 * cross-market view WITHOUT mixing incompatible metrics.
 *
 * Rules enforced here (docs/architecture/ANALYTICS_CONTRACT.md):
 *   - Only market-blind money (realized net P/L) and trade counts combine.
 *   - P/L is aggregated PER CURRENCY. There is no FX conversion in the app
 *     yet (Phase 1 gap analysis #4), so two currencies produce two buckets
 *     and `mixedCurrencies: true` — never an implicit sum.
 *   - Payout stats (binary) and pip/R stats (forex) stay inside their own
 *     market reports and never leak into the combined shape.
 */
import type { MarketKey } from "@/lib/markets/registry";
import { combinedAnalyticsSchema, type AnalyticsReport, type CombinedAnalytics } from "./contract";

type AnyReport = AnalyticsReport<{ netPL: number; sampleSize?: number; openPositions?: number }>;

/**
 * Combine any set of market reports (binary, forex, or both). Reports carry
 * their own currency; each currency becomes one bucket.
 */
export function combineReports(reports: AnyReport[]): CombinedAnalytics {
  const buckets = new Map<string, { netPL: number; trades: number; markets: Set<MarketKey> }>();
  const markets = new Set<MarketKey>();
  let totalTrades = 0;

  for (const report of reports) {
    markets.add(report.market);
    const closed = report.metrics.sampleSize ?? 0;
    const open = report.metrics.openPositions ?? 0;
    const trades = closed + open;
    totalTrades += trades;

    const key = report.currency;
    const bucket = buckets.get(key) ?? { netPL: 0, trades: 0, markets: new Set<MarketKey>() };
    bucket.netPL += report.metrics.netPL;
    bucket.trades += trades;
    bucket.markets.add(report.market);
    buckets.set(key, bucket);
  }

  const byCurrency = Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, b]) => ({
      currency,
      netPL: b.netPL,
      trades: b.trades,
      markets: Array.from(b.markets),
    }));

  return combinedAnalyticsSchema.parse({
    byCurrency,
    mixedCurrencies: buckets.size > 1,
    totalTrades,
    markets: Array.from(markets),
  }) as CombinedAnalytics;
}
