# Plan vs Execution

**Phase 15 — spec §4** (`src/lib/journal/plan-vs-actual.ts`)

`comparePlanToActual(plan, actual)` performs OBJECTIVE field-by-field
comparisons between the Phase 7 TradePlan and the executed trade:

| Deviation code                                           | Trigger (objective)                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------- |
| EARLY_ENTRY / LATE_ENTRY                                 | actual entry off the planned level by > 5 bps-equivalent (side-aware) |
| STOP_WIDENED / STOP_TIGHTENED                            | stop distance from entry differs > 5%                                 |
| NO_STOP                                                  | plan had a stop, execution has none                                   |
| TARGET_MISSED_BEFORE_CLOSE / TARGET_EXCEEDED             | planned vs recorded exit level differ materially                      |
| SIZE_INCREASED / SIZE_REDUCED                            | risk amount off by > 5% (or volume off > 5%)                          |
| DIRECTION_FLIPPED / SESSION_MISMATCH / STRATEGY_MISMATCH | recorded fields disagree with the plan                                |

**Adherence score** = share of checked plan fields executed within tolerance
(0-100). Deviation codes describe WHAT differed; intent is NEVER inferred from
execution data alone (§4) — motivation comes only from the trader's own review
answers / behavioral logs. `entryDeviationPct`, `stopDeviationPct` and
`riskDeviationPct` are returned for the execution-quality engine (§8).
