# Strategy Versioning

**Phase 13 — spec §11 — immutable snapshots**

## Model

- `BuilderStrategy` — metadata (name/description/category/timeframes), `currentVersion`
  pointer, `status (ACTIVE|ARCHIVED)`, `favorite`, `source (MANUAL|TEMPLATE:<key>|IMPORTED)`.
- `BuilderStrategyVersion` — `(strategyId, versionNumber)` UNIQUE; `definition`
  holds the COMPLETE JSON snapshot; `validationStatus` + `changeSummary` recorded.

## Behavior (all integration-tested)

| Operation           | Semantics                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| Edit + save         | Creates version N+1; **N is never mutated** (verified: v1 snapshot byte-identical after an edit).        |
| Restore             | Copies an old version's snapshot FORWARD as a new version ("Restored from vN") — history is append-only. |
| Duplicate           | New strategy with a v1 copy of the current definition ("(copy)").                                        |
| Archive / unarchive | Status flip; archived strategies hide from the default library view.                                     |
| Delete              | Strategy + ALL versions (owner-only).                                                                    |
| Favorite            | Star toggle; favorites surface at the top of the library.                                                |

## Backtest consistency (§11 — "never allow an old backtest to silently change")

`runStrategyBacktestAction` compiles THE FROZEN VERSION (`versionDef(strategyId, vn)`)
and runs under the registry key `custom:<strategyId>:v<version>` — the run row's
`strategyKey` records exactly which definition produced it (asserted in tests).
The library resolves a strategy's "last backtest" from that key prefix.

## Version history UI

The builder loads any existing strategy (?id=) at its current version and saves
edits as NEW versions; the library card shows `vN · rule count · validation
status · last backtest`. Version listing (per-version change summaries) is
returned by `getStrategyAction` for display.
