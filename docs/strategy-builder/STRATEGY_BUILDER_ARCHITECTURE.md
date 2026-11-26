# Strategy Builder Architecture

**Phase 13 — Strategy Builder & Rule Designer (spec §2/§4/§19)**

## Layering

```
Pure engine            src/lib/strategy-builder/{types,catalog,evaluate,validate,
                       explain,templates,compile}.ts — no I/O, fully deterministic.
Condition catalog      CLOSED registry (~60 condition types, categories A–L of the
                       spec). Every evaluator calls the VERIFIED Phase 11/12
                       engines (indicators, research structure/liquidity/FVG/OB/
                       sessions). Unsupported concepts are NOT exposed (no VWAP).
Server actions         src/server/actions/strategy-builder.ts — 17 actions:
                       CRUD, immutable versions, restore, duplicate, archive,
                       favorite, export/import, validate, explain, preview,
                       backtest, replay evaluation. All requireUser + ownership.
UI                     /app/forex-strategies (library §12) and
                       /app/forex-strategies/builder (workspace §2/§8), plus a
                       strategy-evidence panel inside Phase 12 replay (§15).
Persistence            BuilderStrategy (metadata + currentVersion pointer) +
                       BuilderStrategyVersion (FULL immutable definition JSON).
```

## The declarative contract (§4 — no executable code)

A strategy is a `StrategyDefinitionDoc`: meta, two rule trees (long/short),
entry action, exit config, filters, risk. Rule trees nest `RuleGroup{op: AND|OR,
conditions, groups}` with HARD bounds (depth ≤ 3, ≤ 15 conditions per group,
≤ 40 total, ≤ 5 subgroups) enforced by the validator AND re-checked at
evaluation time. Conditions dispatch through the closed catalog — there is no
field that can carry code, and imports deep-reject unknown fields, prototype
pollution keys and executable-looking strings (§18/§21).

## Evaluation semantics (§16)

- **AND**: every child PASS (a NO_DATA child can never satisfy an AND).
- **OR**: at least one child PASS.
- Statuses: `PASS | FAIL | WAITING | NO_DATA`. Signal requires the tree to pass
  with ZERO NO_DATA children; nothing-failed-but-not-yet-complete renders as
  **WAITING FOR CONFIRMATION**. Every evaluation returns a per-condition
  evidence table — the UI shows PASS/FAIL/WAITING/NO_DATA with details.

## Performance (§20)

The analysis bundle (structure + liquidity + FVG + OB + sessions + dealing
range) is built ONCE per evaluation over a bounded 1500-bar window; indicator
arrays stay FULL-RUN aligned while candle/bundle indices are window-relative
(`indexOffset` bridges them — O(1) reads). HTF scopes are rebuilt only when the
HTF bar advances. A Phase 12 `Intl.DateTimeFormat` leak (fresh formatters per
session-window computation) was found by Phase 13's tight evaluation loops and
fixed with a process-lifetime cache — per-bar evaluation dropped 34ms → 1–2ms.
