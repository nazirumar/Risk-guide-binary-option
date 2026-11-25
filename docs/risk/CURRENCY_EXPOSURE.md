# Currency Exposure Engine

**Phase 4 · Module: `src/lib/forex-risk/currency-exposure.ts`**

---

## 1. Actual exposure, not pair counting (§9)

Every open position contributes two **legs** derived from its instrument spec:

```
baseExposure  = ±volume × contractSize          (units of the BASE currency)
                + for LONG, − for SHORT
quoteExposure = −baseExposure × price           (units of the QUOTE currency)
```

Example (unit-tested): **BUY 1 EURUSD @ 1.0850** → `+100 000 EUR`, `−108 500 USD`. **SELL 0.5 EURUSD** → `−50 000 EUR`, `+54 250 USD`. Buying EURUSD and selling EURUSD of equal size nets to **zero** — a pair-counting heuristic cannot say that; this engine does.

## 2. Aggregation outputs

| Output                                         | Meaning                                                                                  |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `byCurrency[].netNative`                       | Σ signed legs per currency, in **native units** of that currency                         |
| `byCurrency[].grossNative`                     | Σ absolute legs (direction-blind size)                                                   |
| `byCurrency[].netInAccount` / `grossInAccount` | NET/GROSS valued in the account currency via the explicit `FxRateProvider` (cross-aware) |
| `bySymbol[]`                                   | long/short base units per symbol + dominant direction                                    |
| `byDirection`                                  | LONG vs SHORT base-unit totals                                                           |
| `totalGrossInAccount`                          | Σ gross account values (null when any conversion is missing)                             |

**Units and signs are documented everywhere:** native units per currency; `+` = long the currency, `−` = short the currency; account values are conversions of the NET native figures.

## 3. Missing conversion data

If a currency has no rate path to the account currency (e.g. a BRL account), the native exposure is **preserved as-is**, the valuation fields are `null` with the reason, `totalGrossInAccount` is null, and the concentration rule is **not evaluated** rather than computed on incomplete data (§9 + §3 "avoid invented precision").

## 4. Concentration rule

`maxNetCurrencyExposurePercent` (profile, nullable): the largest `|netInAccount| ÷ totalGrossInAccount` share per currency; a share ≥ the limit fires `CURRENCY_CONCENTRATION` with `{ currency, netInAccount, sharePercent, limitPercent, totalGrossInAccount }`. It measures actual directional currency exposure — not "positions containing USD".

Worked example (unit-tested): one BUY 1 EURUSD in a USD account → EUR share 50% of gross → fires at a 40% limit; does not fire at 60%.

## 5. Limitations

- Valuation uses entry/reference prices (no live revaluation in Phase 4).
- Native netting assumes one unit convention per currency (standard lot contract sizes from the spec; broker lot-size divergences are handled by the spec system, not here).
- No options/derivatives Greeks — spot legs only.
