# Margin & Leverage Protection

**Phase 4 · Module: `src/lib/forex-risk/margin-protection.ts` · Integrates the Phase 3 `estimateMargin` engine per position.**

---

## 1. Quantities (§11)

```
usedMargin  = Σ estimateMargin(position).accountMargin        (flat-rate, per position)
utilization = usedMargin ÷ equity × 100
freeMargin  = equity − usedMargin
post-trade  = usedMargin + estimateMargin(proposal).accountMargin
```

The account's `leverage` column is the default; an instrument-level margin rate (`spec.marginRatePct`) is used when leverage is absent. Account leverage is **not** treated as a complete representation of broker requirements — every figure is labeled **approximate** (assumption on every result), and instrument-specific spec rates are respected where present.

## 2. Configurable thresholds

| Rule                                     | Fires when                                                                                                              | Default action |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------- |
| `MARGIN_INSUFFICIENT`                    | `utilization ≥ maxMarginUtilizationPercent`                                                                             | BLOCK          |
| `MARGIN_UTILIZATION_WARNING`             | `utilization ≥ 80% × limit` (early-warning band)                                                                        | WARN           |
| `MARGIN_INSUFFICIENT` (free-margin rule) | `freeMargin < minFreeMargin`                                                                                            | BLOCK          |
| `MARGIN_INSUFFICIENT` (post-trade rule)  | proposal's estimated margin exceeds the estimated free margin — i.e. the available information **proves** the hard rule | BLOCK          |

Details always carry the actual values (`utilizationPercent`, `usedMargin`, `freeMargin`, `proposalMargin`, `freeMarginAfter`).

## 3. Explicit uncertainty (never invented precision)

| Situation                                      | Behavior                                                                                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No account leverage AND no spec margin rate    | Position margin **not estimable** → `usedMargin: null`, `MARGIN_DATA_UNAVAILABLE` warning stating utilization "UNDERSTATES true usage" — no invented figure |
| Conversion to the account currency unavailable | Quote-currency margin preserved in the assumptions; account valuation counted as unknown (`unestimatedTradeIds`)                                            |
| Tiered/hedged broker rules                     | Rejected by the Phase 3 engine (`UNSUPPORTED_TIERED_MARGIN` / hedged warning) — never approximated                                                          |

## 4. Worked examples (unit-tested)

- 1 lot EURUSD @ 1.0850, 1:100 → used **1 085 USD**, utilization **10.85%**, free **8 915** → no rule fires.
- 9 lots → 97.65% → `MARGIN_INSUFFICIENT` fires at a 50% limit.
- 4.5 lots → 48.8% → inside the 80%-of-limit warning band.
- Open 8 lots (free 1 320) + proposal 2 lots (needs 2 170) → post-trade free **−850** → blocked: the estimate **proves** insufficiency.

## 5. Limitations

- Flat-rate estimates; tiered margin, hedged netting, weekend leverage cuts and stop-out levels are broker-specific and explicitly unsupported.
- Utilization denominator is equity (the account's stored snapshot; freshness depends on that snapshot).
