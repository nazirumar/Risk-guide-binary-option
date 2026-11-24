# Position Sizing Engine

**Phase 3 — RiskGuard multi-market platform · Module: `src/lib/forex/position-sizing.ts`**

---

## 1. Risk modes and basis

Two mutually exclusive modes over a user-selected basis:

- **Mode A — percentage:** `intendedRisk = basisValue × riskPercentage ÷ 100` (0 < pct ≤ 100)
- **Mode B — fixed cash:** `intendedRisk = fixedCashRisk`

Basis is `BALANCE` or `EQUITY`, explicitly chosen by the caller — the engine records which one was used and its value. Supplying both modes is a structured error (`AMBIGUOUS_RISK_MODE`), as is neither (`NO_RISK_MODE`).

## 2. Core formula

```
riskPerLot      = stopLossPips × pipValuePerLot(account ccy) + estimatedCostsPerLot
theoreticalLots = intendedRisk ÷ riskPerLot
```

- `stopLossPips = |entry − SL| ÷ pipSize` (Decimal arithmetic).
- `pipValuePerLot` comes from the pip-value engine via the explicit `FxRateProvider` — conversion unavailable ⇒ sizing **fails** with `PIP_VALUE_UNAVAILABLE`, never a guessed rate.
- `estimatedCostsPerLot` is the round-turn cost per standard lot in account currency. Precedence: explicit input → `spec.commissionPerLot × 2` → `0` with a `COSTS_UNKNOWN` warning.

## 3. Broker volume normalization — the budget guard

Theoretical lots are floored **DOWN** onto the broker grid `{min, min+step, …, max}`:

```
normalized = min + floor((theoretical − min) ÷ step) × step   (clamped to max)
```

- **Never rounds up.** `0.99966 → 0.99`, not `1.00`. Rounding up would exceed the risk budget.
- **Below minimum ⇒ rejection, not adjustment.** If even `volumeMin` lots would risk more than the budget, the proposal is rejected with `MIN_LOT_EXCEEDS_RISK` and the full math disclosed (e.g. "broker minimum 0.01 lots would risk ≈2.07 USD, above the intended budget 1.50 — volume was NOT increased to the minimum").
- **Above maximum ⇒ clamp DOWN** with a `MAX_LOT_APPLIED` warning (clamping only ever reduces exposure).

## 4. Result contract (success)

| Field                                                      | Meaning                                                                                             |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `riskBasis` / `basisValue`                                 | Which basis the user selected and its value                                                         |
| `riskPercentage`                                           | Mode A pct (`null` for fixed-cash)                                                                  |
| `intendedRiskAmount`                                       | The budget (account currency)                                                                       |
| `stopLossDistancePrice` / `Pips`                           | Stop distance both ways                                                                             |
| `pipValuePerLot` / `pipValuePerLotQuote`                   | Pip value in account / quote currency                                                               |
| `conversionPath`, `conversionEstimated`, `conversionStale` | Conversion provenance                                                                               |
| `estimatedCostsPerLot`                                     | Round-turn cost used                                                                                |
| `theoreticalLots`                                          | Pre-normalization size                                                                              |
| `normalizedLots`                                           | Broker-grid size (the tradable figure)                                                              |
| `estimatedActualRisk`                                      | `normalizedLots × riskPerLot` — always ≤ budget                                                     |
| `estimatedActualRiskPercentage`                            | `estimatedActualRisk ÷ basisValue × 100`                                                            |
| `remainingRiskBudget`                                      | `intended − actual` (≥ 0)                                                                           |
| `warnings`                                                 | Tiny stop, estimated rates, stale rates, cross conversion, costs unknown, estimated-risk disclaimer |

## 5. Validation (structured errors)

`INVALID_INPUT` (non-positive basis, pct outside (0,100], negative costs) · `INVALID_ENTRY` · `INVALID_STOP_LOSS` · `STOP_EQUALS_ENTRY` · `INVALID_SPEC` (degenerate pip/contract/volume fields) · `AMBIGUOUS_RISK_MODE` · `NO_RISK_MODE` · `PIP_VALUE_UNAVAILABLE` · `MIN_LOT_EXCEEDS_RISK` (with `details`: broker min, risk at minimum, intended budget).

A stop closer than `minStopDistancePips` (default 2) warns `TINY_STOP_DISTANCE` — spreads and slippage dominate such trades — but the math still computes, because the trader may have a deliberate scalp strategy.

## 6. Worked examples (all unit-tested against independent hand calculations)

EURUSD, USD account, entry 1.08500, SL 1.08300 (20 pips), pip value 10 USD/lot, costs 7 USD/lot → `riskPerLot = 207`:

| Scenario                   | Budget  | Theoretical | Normalized | Actual risk                            | Actual % |
| -------------------------- | ------- | ----------- | ---------- | -------------------------------------- | -------- |
| 1% of 10 000 balance       | 100.00  | 0.483092    | **0.48**   | 99.36                                  | 0.9936%  |
| Fixed 50 cash              | 50.00   | 0.241546    | **0.24**   | 49.68                                  | —        |
| 0.5% of 9 000 equity       | 45.00   | 0.217391    | **0.21**   | 43.47                                  | 0.483%   |
| Budget 1.50, min lot 0.01  | 1.50    | 0.0075      | —          | **rejected** (min lot would risk 2.07) | —        |
| Budget 100 000 (max clamp) | 100 000 | 483.09      | **100.00** | ≤ budget                               | —        |

## 7. Limitations

- Costs are a flat per-lot estimate; slippage, spread widening at news and swap on multi-day holds are not modeled (the `ESTIMATED_RISK` warning states this on every result).
- Sizing assumes the SL is the exit — partial closes and breakeven moves are journal-level decisions outside the engine.
- Equity basis uses the value supplied by the caller; the service layer passes the account's stored snapshot (freshness depends on that snapshot).
