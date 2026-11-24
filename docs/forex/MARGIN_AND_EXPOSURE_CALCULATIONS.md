# Margin and Exposure Calculations

**Phase 3 — RiskGuard multi-market platform · Module: `src/lib/forex/margin.ts`**

---

## 1. What the engine computes (and admits)

One universal margin formula does **not** fit every broker and instrument. This engine computes the standard retail approximation and labels it as such:

```
baseUnits     = volume × contractSize                 (units of base currency)
notionalQuote = baseUnits × price                     (quote currency)
marginQuote   = notionalQuote × marginRate
marginRate    = 1 ÷ leverage        (or spec.marginRatePct)
marginAccount = marginQuote × quote→account rate    (via FxRateProvider)
```

Every successful result carries `isApproximate: true` plus an `assumptions[]` list (formula used, rate origin, price basis, conversion path). The **broker's server always computes the binding figure** — this estimate is for pre-trade awareness, not execution.

## 2. Leverage / margin-rate resolution

| Input state                           | Behavior                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Explicit `leverage` (> 1)             | Used directly; `leverageSource: EXPLICIT_INPUT`                                                            |
| No leverage, spec has `marginRatePct` | Rate from spec, ≈ leverage shown, `SPEC_MARGIN_RATE_USED` warning (the account's real leverage may differ) |
| Neither                               | Structured error `MARGIN_RATE_UNKNOWN` — no estimate is faked                                              |
| `leverage ≤ 1` or non-finite          | `INVALID_LEVERAGE`                                                                                         |

## 3. Disclosure rules

- **Account-currency margin is separate.** Conversion runs through the explicit provider; if the path is missing, `accountMargin` is `null` with `accountMarginUnavailable = { code: "CONVERSION_FAILED", message }` — the quote-currency margin is still returned, and the assumptions list states that no silent 1:1 fallback was applied.
- **Unsupported broker rules are refused, not approximated.** `brokerRules.tieredMargin = true` → error `UNSUPPORTED_TIERED_MARGIN` (tiered rate bands vary per broker). Hedged-position rules: `hedgedMargin: "SEPARATE"` → warning `HEDGED_MARGIN_UNMODELED` (estimates cover single-direction exposure only).
- Direction (LONG/SHORT) does not change flat-rate exposure; it is recorded for context and future broker-specific rules.

## 4. Worked examples (all unit-tested)

| Scenario                                                     | Math                  | Result                                                       |
| ------------------------------------------------------------ | --------------------- | ------------------------------------------------------------ |
| EURUSD, 1 lot @ 1.08500, 1:100, USD acct                     | 100 000 × 1.085 ÷ 100 | notional 108 500 USD, **margin 1 085.00 USD**                |
| EURUSD, 0.5 lots, 1:100                                      | 50 000 × 1.085 ÷ 100  | margin 542.50 USD                                            |
| USDJPY, 1 lot @ 150.000, 1:100, JPY acct                     | 100 000 × 150 ÷ 100   | notional 15 000 000 JPY, **margin 150 000 JPY** (identity)   |
| EURUSD, 1:100, EUR acct                                      | 1 085 × (1/1.0850)    | **1 000.00 EUR** exactly (inverse conversion)                |
| Spec rate 0.02 (≈1:50), no leverage input                    | 108 500 × 0.02        | margin 2 170.00 USD + `SPEC_MARGIN_RATE_USED`                |
| XAUUSD with a 10-oz broker override, 2 lots @ 1934.55, 1:100 | 20 × 1934.55 ÷ 100    | notional 38 691 USD, margin 386.91 USD                       |
| No rate path to the account currency                         | —                     | quote margin returned, account margin explicitly unavailable |
| Tiered broker margin                                         | —                     | `UNSUPPORTED_TIERED_MARGIN` — engine refuses                 |

## 5. Limitations

- Flat rate only: no volume-tiered margin, no weekend leverage cuts, no hedged-position netting, no stop-out-level modeling.
- Notional uses the supplied entry/current price without bid/ask spread modeling.
- The estimate ignores account-level constraints (existing open positions consuming margin).
- Metals/CFD margin conventions vary widely by broker — always override the spec from broker data before trusting the estimate.
