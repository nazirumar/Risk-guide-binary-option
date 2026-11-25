# Portfolio Analytics

**Phase 5 · Module: `src/lib/forex-analytics/portfolio.ts` · Query: `getForexPortfolio`**

---

## 1. Per-account first, combination only with explicit conversion (§14)

Every account is analyzed alone (`computeForexMetrics` over its own closed trades, in its own currency). `combineForexAccounts` then converts each account's net P&L into ONE target currency through the explicit `FxRateProvider`:

```
netPnlInTarget = convertCurrency(netPnl, accountCurrency, targetCurrency).amount   (when available)
combined.netPn = Σ netPnlInTarget over CONVERTED accounts ONLY
```

Accounts whose conversion is unavailable keep a **native bucket** (`{ currency, netPnl, accounts[] }`) displayed separately, are EXCLUDED from the combined total, and generate a note naming the account and the missing rate. No implicit 1:1, no USD-centrism, no silent mixing — the exact §14 rule.

## 2. What is reported

Per account: n (closed), open positions, net P&L (native), gross profit/loss, total lots, win rate, max drawdown, net-in-target (or the unavailability reason). Combined: net P&L, gross profit/loss, trade count, total lots — all in the target currency, converted accounts only.

## 3. Market separation (§14)

Binary Options metrics never enter this module: the forex provider carries only price/P&L statistics (no payout, stake, tie-rate fields — structurally tested), and the Phase 2 `combineReports` layer groups by currency bucket with a `mixedCurrencies` flag. A combined overview shows compatible metrics only; forex pips are never compared with binary win rates or payout percentages (the isolation note is rendered on the dashboard verbatim).

## 4. Limitations

- Conversion uses the static reference-rate table (same provenance as the calculators); no historical-rate restatement.
- Only net P&L is converted; per-trade legs stay native (trade-level cross-currency analysis would need a portfolio-level rate policy).
- Risk contribution is expressed via avg risk % / drawdown per account; a unified risk-adjusted portfolio figure across currencies is future work (it needs the same conversion policy applied to R).
