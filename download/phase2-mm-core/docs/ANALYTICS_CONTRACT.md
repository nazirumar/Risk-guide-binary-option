# Analytics Contract

**Code:** `src/lib/analytics/{contract,binary-provider,forex-provider,combine}.ts` · **Tests:** `tests/multi-market/analytics.test.ts` · **Status:** implemented in Phase 2 (interface + providers; dashboard wiring is Phase 3)

## 1. Market-specific providers, unified envelope

```ts
interface MarketAnalyticsProvider<TInput, TMetrics> {
  readonly market: MarketKey;
  compute(input: TInput[], currency: string, accountIds?: string[]): AnalyticsReport<TMetrics>;
}
interface AnalyticsReport<TMetrics> {
  market: MarketKey;
  currency: string; // ALL monetary metrics are in this currency
  accountIds: string[];
  metrics: TMetrics;
}
```

- **Binary provider** (`binaryAnalyticsProvider.compute(tradeLikes[], currency)`) — payout-statistic family, computed with the existing verified engine (`calc/rates.ts`, `calc/equity.ts`): winRate/lossRate/tieRate, averagePayout, breakEvenWinRate, expectancyPerTrade (account ccy), expectancyInR, profitFactor (null when undefined), netPL, totalStaked (Σ stakes of closed trades), longest win/loss streaks, maxDrawdown(+percent).
- **Forex provider** (`forexAnalyticsProvider.compute(unifiedTrades[], currency)`) — price/P&L family: netPL, sampleSize (closed only), openPositions, totalLots (open + closed), averageR / averagePips / totalPips (null when not recorded — the Phase 3 engine produces them), expectancyPerTrade, profitFactor, maxDrawdown(+percent). Computes ONLY from recorded values; no pip-value conversion exists yet.

Both metric payloads are Zod-validated (`binaryMetricsSchema` / `forexMetricsSchema`; non-finite numbers are rejected, `null` is used instead of NaN).

## 2. Unified combining — the currency discipline

`combineReports(reports: AnalyticsReport[]) → CombinedAnalytics`:

```ts
{
  byCurrency: { currency; netPL; trades; markets: MarketKey[] }[];  // one bucket per currency
  mixedCurrencies: boolean;   // true when >1 currency — NOTHING was converted
  totalTrades: number;        // market-blind count, safe to sum
  markets: MarketKey[];
}
```

Hard rules (tested):

1. **Only market-blind money combines**: realized net P/L and trade counts. Binary payout rates, forex pips and R-multiples never appear in the combined shape (tests assert `winRate`, `averagePayout`, `averageR`, `totalPips` are absent from it).
2. **Never sum across currencies**: USD and EUR produce separate buckets and `mixedCurrencies: true`. There is deliberately NO `totalPL` field the UI could mistake for a cross-currency sum — the app has no FX-rate source yet (Phase 1 gap #4), so an implicit conversion would be a correctness bug.
3. Same-currency reports merge into one bucket with both markets tagged.

## 3. Input contracts

- Binary provider input: `TradeLike[]` (the existing calc-layer shape) — closed trades; OPEN rows are dropped by `normalizeTrades` exactly as the dashboard does today.
- Forex provider input: `UnifiedTrade[]` (from `trade-core.ts`) — filters to forex rows, splits open vs closed, reads realized P/L from the spine and R/pips/lots from the detail row.

## 4. Phase boundaries

Phase 2 ships the interface + providers + combining and their tests. Dashboard/analytics-page wiring, currency-preference handling, and any conversion story are Phase 3 work and must reuse this contract (never call `computeStats` raw from UI code for multi-market views).
