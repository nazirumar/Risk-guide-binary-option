# Forex Analytics Engine

**Phase 5 · Modules: `src/lib/forex-analytics/*` (metrics, sessions, quality, breakdowns, equity, portfolio, provider, insights) · Dashboard: `/app/forex-analytics`**

---

## 1. Architecture

Phase 5 completes the Phase 2 market-analytics contract: `ForexAnalyticsProvider` implements `MarketAnalyticsProvider` against the reserved `ForexAnalyticsMetrics` family, so forex reports flow through the same `combineReports` currency-bucket layer as binary reports — **structurally separate metric families** (no forex pips are ever compared with binary payout percentages; the provider has no payout/stake fields and a structural test pins that).

The dashboard renders the RICHER Phase 5 engine (`computeForexMetrics` + breakdowns + equity + quality), which returns nulls + notes for insufficient data; the provider maps to the Phase 2 schema (finite scalars) for combined views only.

## 2. Core performance (§8) — pinned formulas

All realized metrics use CLOSED trades only (open positions counted, never treated as closed):

```
Win Rate            = wins ÷ (wins + losses) × 100        (break-even EXCLUDED;
 WinRateInclBE      = wins ÷ closed × 100                  the variant is exposed)
Gross Profit        = Σ netPnl > 0
Gross Loss          = Σ |netPnl < 0|
Net Profit          = grossProfit − grossLoss
Avg Win / Avg Loss  = grossProfit ÷ wins / grossLoss ÷ losses   (null when n = 0)
Profit Factor       = grossProfit ÷ grossLoss              (no losses → null + infinite flag, NEVER 0)
Expectancy (money)  = winRate×avgWin − lossRate×avgLoss    (wins+losses basis)
Expectancy (R)      = mean of RECORDED R-multiples         (missing-R trades counted, excluded)
Total R             = Σ recorded R
Max Drawdown        = worst peak→trough on the cumulative NET P&L curve (chronological)
Recovery Factor     = netProfit ÷ maxDrawdown              (null when dd = 0)
Avg Risk %          = mean of recorded plannedRiskPct
```

Break-even = |netPnl| < 0.005 account units (epsilon fixed in the engine, documented). Zero-trade accounts return nulls + notes ("not zeros pretending to be data").

## 3. Behavior metrics

Average / longest / shortest holding time (closedAt − openedAt, minutes); longest win / loss streaks (break-even breaks both); trades per ACTIVE day (days with ≥ 1 close — disclosed); active day count; Σ lots; Σ/mean pips.

## 4. Breakdowns (§9) — every claim carries its n

One typed groupBy over 12 dimensions: pair, direction, strategy, setup type, timeframe, session, weekday, month, holding-time bucket (<15m … >24h), risk-% bucket, planned R:R category, quality bucket. Each row: n, W/L, win rate, net P&L, avg R, expectancy, PF, avg hold — and a `lowSample` flag at n < 5 (rendered as a "LOW n" badge). Trades missing a dimension land in an explicit "unknown/unclassified" group; nothing is silently dropped.

## 5. Equity & drawdown (§10)

`computeEquityCurve`: chronological realized balance curve (start + cumulative net P&L), peak/current/drawdown, max drawdown in currency and % of running peak, daily P&L buckets in the ACCOUNT timezone (Intl — device-clock independent). The equity curve is **realized-only** in Phase 5 (no live prices) and carries the disclosure verbatim; monthly bars reuse the breakdown rows with n per month.

## 6. Sessions (§11)

Reuses the verified Phase 22 DST-aware classifier (London/NY follow LOCAL time via Intl; Tokyo is fixed JST): Asian, London, New York, the two overlaps, off-hours — plus user-defined windows evaluated in the user's timezone (custom sessions take precedence). Per-session rows: n, win rate, net P&L, avg R, expectancy, avg hold, low-sample flags. DST transitions are covered by tests at summer/winter instants.

## 7. Quality (§12) — separate axes, cross-tab proof

`computeQualityReport` scores trades from setup/execution quality (1-5), discipline (0-100), plan adherence and canonical violation keys (IMPULSIVE_ENTRY, REVENGE_TRADING, OVERTRADING, EARLY_EXIT, MOVED_STOP, OUTSIDE_SESSION, NO_STOP_LOSS, OVERSIZED_POSITION) with configurable weights/penalties. The quality-vs-outcome cross-tab (high-quality winners / high-quality losers / low-quality winners / low-quality losers) makes "a good trade can lose, a bad trade can win" visible, with notes when either cell is populated. Recurring patterns rank violations by count with net P&L when present.

## 8. Insights (§13) — from data, or nothing

Best/weakest strategy require ≥ 2 strategies with n ≥ 5 each; best session n ≥ 5; recurring loss pattern needs ≥ 3 occurrences with negative net P&L; most-traded pair and avg risk are factual counts. When evidence is missing the insight is omitted and the UI states exactly what threshold is unmet — no manufactured recommendations.

## 9. Portfolio (§14)

`combineForexAccounts`: per-account metrics stay currency-scoped; conversion into one target currency happens ONLY through the explicit FxRateProvider; accounts without a rate keep a NATIVE bucket (displayed separately) and are EXCLUDED from the combined total — never an implicit 1:1. Forex/binary separation is structural (see §1).

## 10. Limitations

- Equity curve is realized-only until a market-data provider supplies prices (interface ready).
- R-multiples require a recorded planned risk at close (missing-R trades are counted and excluded from R stats).
- Max drawdown uses the realized closed-trade curve, not an intraday equity tick series.
- Custom session windows are user-timezone based; DST inside a custom window follows the tz database.
