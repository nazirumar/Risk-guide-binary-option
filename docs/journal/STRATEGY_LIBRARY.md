# Strategy Library

**Phase 5 · Model: `ForexStrategy` · Actions: `saveForexStrategyAction`, `updateForexStrategyAction`, `archiveForexStrategyAction`**

---

## 1. Reusable, per-user definitions (§6)

| Field                                          | Notes                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `name`                                         | Free — custom naming is the norm ("London sweep", "My NY reversal"); ICT/SMC terminology is OPTIONAL |
| `description`                                  | Free text                                                                                            |
| `marketConditions`                             | e.g. trending / ranging / high volatility                                                            |
| `preferredInstruments`                         | Normalized symbols (EUR/USD → EURUSD at save)                                                        |
| `preferredTimeframe`                           | e.g. M15, H1                                                                                         |
| `entryCriteria` / `exitCriteria` / `riskRules` | Free text (rules may reference the risk profile; not enforced programmatically in Phase 5)           |
| `tags[]`                                       | Free                                                                                                 |
| `isActive`                                     | Archive instead of delete — existing trade references stay intact                                    |

## 2. Setup classification (configurable, never forced)

The trade form's setup-type input is FREE-FORM with a suggestion list: ICT, SMC, Liquidity sweep, Market structure shift, Fair Value Gap, Order Block, Breaker Block, Break of Structure, Trend continuation, Reversal, Range trading, Support & resistance — plus anything the user types (persisted verbatim, filterable). Nobody is forced into ICT/SMC vocabulary; analytics group unclassified trades into an explicit "Unclassified" bucket instead of dropping them.

## 3. Reference semantics (the history-preservation rule)

A trade stores `strategyId` (FK, SetNull on strategy deletion — deleting a library entry never deletes trade history) and its OWN `setupType` snapshot. Editing a strategy updates the LIBRARY entry only; historical trades keep the setup text they were journaled with. This is enforced by construction (no write-back) and pinned by the integration test "strategy updates never rewrite historical trade setup text".

## 4. Limitations

- Strategy rules are documentation, not executable constraints (linking them to the risk profile is future work).
- The cached statistical-validation concept (Phase 20's binary `Strategy.isValidated`) is not ported yet — forex strategy stats come from the breakdowns engine with explicit sample sizes instead.
