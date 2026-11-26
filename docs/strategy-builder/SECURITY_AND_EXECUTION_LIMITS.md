# Security & Execution Limits

**Phase 13 — spec §4/§18/§21 — what this system will never do**

## No arbitrary code, ever

- Strategies are STRUCTURED data: two rule trees over a CLOSED condition
  registry. There is no user-code field; `decide()` is compiled from the
  definition and dispatches through registry entries only.
- Import/save run a deep allow-list walk: unknown top-level fields, unknown
  rule-node fields, `__proto__`/`constructor`/`prototype`-style parameter keys,
  executable-looking strings and over-long payloads are REJECTED (tested with
  `execCode`, `__proto__` and malformed-JSON payloads).
- Parameters are validated against per-catalog specs (type + bounds) before
  anything is persisted or evaluated.

## No live execution

No broker connection, no order placement, no trade copying — the builder's
outputs feed ONLY the historical backtest simulator and the replay evaluator
(§21). The entry-action panel and docs state this explicitly.

## Risk engine remains authoritative (§21)

- The Phase 11 simulator enforces its own gates AFTER the strategy decision:
  position sizing, max open risk, daily-loss limit, drawdown cap, concurrent
  positions, trade frequency, margin — a strategy cannot bypass them.
- The `riskEngineAllows` condition merely SURFACES a gate result; a BLOCK can
  never be overridden by any rule configuration (hard-coded in the engine).
- RR caps (`risk.maxRR`) and sizing percentages are validated for sanity.

## Ownership & privacy (§12/§21)

Every action filters by `requireUser().userId`; cross-user read/update/delete/
restore/export/backtest/replay-evaluation are all DENIED (integration tests).
Strategies are private by default — there is no sharing surface.

## Import safety (§18)

Imports require the `riskguardStrategyExport` marker + `schemaVersion: 1`,
pass the integrity walk + full validation, and NEVER overwrite: a name clash
imports under a new, dated name unless the user explicitly confirms
(`confirmName`). Every import is provenance-tagged `source: IMPORTED`.

## Data honesty

- HTF conditions aggregate from the SAME dataset and clip to the current bar —
  future data cannot leak (tested at the engine level).
- Missing calendar data surfaces as NO_DATA, never as "no events".
- Evaluation evidence labels statuses explicitly; a confluence count is never
  presented as a win probability (§16).
