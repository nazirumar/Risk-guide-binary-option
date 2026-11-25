# Trade Risk Evaluation

**Phase 4 · Module: `src/lib/forex-risk/trade-risk.ts` · Uses the verified Phase 3 engines (pip geometry + pip value) — never a simplified pip formula.**

---

## 1. Evaluated quantities (§5)

Account ownership and market compatibility run first in the orchestrator (foreign account → `ACCOUNT_NOT_FOUND`, binary-pinned account → `MARKET_NOT_ALLOWED`). For a valid proposal the engine evaluates:

| Quantity                             | Source                                                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Instrument validity                  | Resolved `ForexInstrumentSpec` (pip/contract fields sanity-checked)                                                             |
| Direction, entry, stop-loss validity | Structured errors on invalid prices/volume                                                                                      |
| Stop-loss distance                   | `pipDistance(entry, SL, spec)` (Phase 3 geometry)                                                                               |
| Monetary risk                        | `SL pips × pipValuePerLot(account ccy) × volume + estimatedCostsPerLot × volume` — pip value from the Phase 3 conversion engine |
| Risk percentage                      | `monetary risk ÷ basisValue × 100` (basis = account equity)                                                                     |
| Costs                                | `estimatedCostsPerLot` (round turn, account currency) when supplied                                                             |

## 2. Rules (configurable via `ForexRiskProfileConfig`)

| Rule code                      | Threshold                                               | Default action |
| ------------------------------ | ------------------------------------------------------- | -------------- |
| `TRADE_RISK_INVALID`           | — (proposal unusable)                                   | BLOCK          |
| `TRADE_RISK_MISSING_STOP_LOSS` | `requireStopLoss` (true by default)                     | BLOCK          |
| `MIN_STOP_LOSS_DISTANCE`       | `minStopLossPips` (pips)                                | BLOCK          |
| `TRADE_SIZE_LIMIT`             | `maxLots`                                               | BLOCK          |
| `TRADE_RISK_EXCEEDS_LIMIT`     | `min(maxRiskPerTradePercent × basis, maxFixedCashRisk)` | BLOCK          |

All actions overridable per rule (`ruleOverrides.{code}.action = "WARN"`) and disableable (`enabled = false`). Every threshold is nullable = disabled; there is no universal hidden profile.

## 3. The budget formula

```
perTradeBudget = min(maxRiskPerTradePercent/100 × equity, maxFixedCashRisk)
                 × (1 − lossStreakRiskReductionPercent/100 when a loss streak is active)
```

The streak factor is a **reduction only** (§12: risk is never increased after losses — no martingale, ever). When a proposal's estimated risk exceeds the budget:

```
details = { proposedRisk, permittedRisk, excessRisk = proposed − permitted, riskPercent }
```

Spec §5 example (unit-tested, DB-tested): equity $1,000, 1% cap → permitted $10; 15-pip stop, 0.1 lot EURUSD → proposed $15 → **BLOCK**, excess **$5.00**.

## 4. Missing stop-loss

- `requireStopLoss = true` (default) → `TRADE_RISK_MISSING_STOP_LOSS` blocks the proposal.
- Monetary risk is **never computed as zero** without a stop — the evaluation returns `proposedRisk: null` and carries the assumption _"No stop-loss: monetary risk is UNBOUNDED"_.
- With `requireStopLoss = false` the rule stays silent but the unbounded-risk disclosure remains.

## 5. Conversion failure

If the account currency needs a conversion the `FxRateProvider` cannot supply (e.g. BRL), the evaluation **fails with `TRADE_RISK_INVALID`** ("cannot risk-assess") instead of guessing — no trade is approved on an unpriced risk figure.

## 6. Limitations

- Costs are flat per-lot estimates; slippage/spread widening are not modeled.
- The percentage basis is equity; a balance-based per-trade cap is a possible future option (data model accepts it via the same column semantics).
- Risk assumes the SL is the exit; partial closes are journal-level decisions.
