# Strategy Validation

**Phase 13 — spec §10 — structured, explainable validation**

## Statuses

| Status                | Meaning                                                                   |
| --------------------- | ------------------------------------------------------------------------- |
| `VALID`               | No errors, no warnings — save/backtest allowed.                           |
| `VALID_WITH_WARNINGS` | Usable but flagged (e.g. `NO_EXIT_RULES`, stale params, HTF == entry TF). |
| `INVALID`             | Blocking errors — save and backtest are refused.                          |
| `INSUFFICIENT_DATA`   | Definition valid but the selected dataset cannot support it.              |

## Error codes (selection)

`SCHEMA_INVALID`, `INTEGRITY` (import allow-list violations), `EMPTY_STRATEGY`,
`MISSING_ENTRY_CONDITIONS` (entry-side tree empty), `UNKNOWN_CONDITION`,
`INVALID_PARAM` (per-catalog bounds), `UNKNOWN_PARAM` (stale, warning),
`GROUP_TOO_LARGE`, `TOO_MANY_SUBGROUPS`, `DEPTH_EXCEEDED`, `GROUP_CYCLE`,
`DUPLICATE_CONDITION_ID`, `INVALID_RR` (`minRR` unreachable), `INVALID_PARTIAL_EXIT`
(sum > 100% / non-positive), `NO_EXIT_RULES` (warning), `RISK_CONFLICT`,
`FILTER_CONFLICT`, `HTF_EQUALS_ENTRY` (warning), `INDICATOR_WARMUP` (info),
`DATASET_UNAVAILABLE`, `INSUFFICIENT_WARMUP`, `MISSING_HTF_DATA` (warning).

Each issue carries `code`, `severity (ERROR|WARNING|INFO)`, `rulePath`
(e.g. `longEntry(AND) > group[0](AND) > condition[2] rsiBelow`), a human
message, and a suggested correction — the builder renders them verbatim
(§10: "users must be able to see exactly why a strategy cannot be evaluated").

## Enforcement points

- **Save/update** (`createStrategyAction` / `updateStrategyAction`): INVALID is
  refused; the recorded validation status is stored ON the version snapshot.
- **Backtest** (`runStrategyBacktestAction`): re-validates the frozen version
  and refuses INVALID; dataset checks run there too.
- **Import** (§18): deep integrity + definition validation before any write.
- **Preview** (§14): refuses INVALID before evaluating the sandbox window.
