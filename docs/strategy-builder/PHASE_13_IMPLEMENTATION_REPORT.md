# Phase 13 Implementation Report — Strategy Builder & Rule Designer

**Date:** 2026-11-26 · **Status: COMPLETE** (acceptance criteria met; limitations listed honestly)

## 1. Repository audit findings

Sandbox was recycled at turn start → environment restored via `restore-env.sh`
(both embedded DBs recreated). Gate baseline: **102 files / 1879 tests, exit 0**
(the Phase 12 close); typecheck/lint/build 0 before any change. Verified in
source: Phase 11 engine contract (`StrategyDefinition.decide(ctx[0..i])`,
`ENTER_LONG/SHORT/EXIT/REDUCE_POSITION`, SL/TP fills, no stop-modification),
`computeIndicator` registry (atr/rsi/ema/donchian), runner news wiring
(EconomicEvent → `newsEventTimes`), Phase 12 replay sessions + research engine.
Pre-existing `Strategy` model (Binary Options journal) discovered — Phase 13
models named `BuilderStrategy`/`BuilderStrategyVersion` to avoid any collision.

## 2. Existing dependencies reused

Phase 11 simulator/runner (the ONLY backtesting engine), `computeIndicator`
(+ MACD added), Phase 12 research engines (structure/liquidity/FVG/OB/sessions/
dealing-range/aggregation), Phase 8 EconomicEvent, Phase 3 sizing via the
simulator, design system (Card/Button/Input/Label), rate-limit helpers.

## 3–4. Files

Created: `src/lib/strategy-builder/{types,catalog,bundle-types,evaluate,validate,
explain,templates,compile,index}.ts`, `src/server/actions/strategy-builder.ts`,
`src/components/strategy-builder/{RuleTreeEditor,StrategyBuilderClient,
StrategyLibraryClient}.tsx`, routes `/app/forex-strategies{,/builder}`,
`tests/strategy-builder/{rule-engine,strategy-integration}.test.ts`,
`docs/strategy-builder/*.md` (10). Modified: `prisma/schema.prisma`,
`src/lib/backtesting/strategies.ts` (MACD cases), `src/lib/research/sessions.ts`
(Intl formatter cache — perf fix), `src/components/research/ResearchReplayClient.tsx`
(strategy evidence panel), `src/components/shell/nav-items.ts`, `PROGRESS.md`.

## 5. Database changes

STRICTLY ADDITIVE: `BuilderStrategy` + `BuilderStrategyVersion` (JSON immutable
snapshots) pushed with `db:push` to BOTH databases. No destructive migration;
Binary Options `Strategy` model and all historical data untouched.

## 6–9. Rule catalog / builder UI / templates / validation

- **Catalog**: ~60 condition types across spec categories A–L (full list in
  RULE_CONDITION_CATALOG.md), each with typed param specs driving UI + validation
  and `describe()` sentences driving the explainer. Unsupported concepts honestly
  absent (no VWAP; LTF scope reserved → NO_DATA).
- **Builder UI** (`/app/forex-strategies/builder`): meta panel; recursive visual
  rule trees (AND/OR toggle, add/remove/duplicate/reorder conditions, nested
  groups to the depth limit, catalog-driven param inputs, HTF scope gating,
  undo stack); entry-action + exit designer (partials with live ≤100% sum check);
  filters + risk; right rail with validate (structured issue list), auto-generated
  explanation, sandbox preview with sample-signal evidence, save-as-new-version,
  export JSON, backtest launcher.
- **Templates**: the six spec templates A–F, all validating VALID (table in
  STRATEGY_TEMPLATES.md).
- **Validation**: definition-level (23+ codes) + dataset-level
  (INSUFFICIENT_DATA) with code/severity/rulePath/message/suggestion.

## 10. Versioning

Immutable JSON snapshots; edit = append-only new version (v1 byte-identity
tested); restore-as-new-version; duplicate; archive; favorite; delete
(owner-only); backtests pinned to `custom:<id>:v<n>` (asserted end-to-end).

## 11–12. Backtest & replay integration

Backtests compile the frozen version into the Phase 11 registry and run through
`executeBacktest` (next-bar fills, spread/slippage/commission, session/news
filters, risk gates override). Preview = bounded sandbox evaluation with sample
evidence. Replay: strategy evidence panel evaluates at the blind cursor with
HTF clipped to cursor time (§15) — same engine, deterministic, server-enforced.

## 13. Security controls

Closed registry (no user code), deep import allow-list (unknown fields /
prototype pollution / executable-looking strings rejected — tested), ownership
on all 17 actions (cross-user denial tested), risk BLOCK supremacy preserved,
private-by-default strategies, RR/size sanity checks.

## 14–15. Tests & gates — exact results

45 new tests: 32 pure (AND/OR/nested, NO_DATA gating incl. news-unavailable,
complexity throws, determinism, future-poisoning invariance, HTF clipping,
catalog spot checks — engulfing/pin-bar/EMA/RSI/ATR/spread/risk/session, six
templates VALID, registry injection via `getStrategy`, deep-clone isolation,
compiled `decide()` protective-level validity, 11 validation cases, explainer
rule-reflection) + 13 integration (template catalog, create-v1, immutable
versioning, invalid-save rejection, restore/duplicate/favorite/archive,
export→import round-trip with garbage/code/unknown-field/prototype-pollution
rejections, dataset validation, preview evidence, explanation endpoint,
END-TO-END BACKTEST through Phase 11 with `strategyKey` pinning, replay
evaluation at the blind cursor + foreign denial, ownership matrix, library
listing). **Full suite: 104 files / 1924 tests, 1924 passed, exit 0** — 1879
baseline + 45, zero regressions. Typecheck **0** · ESLint **0 errors** ·
Build gate + route smoke below.

**Performance fix discovered by integration testing**: per-call
`Intl.DateTimeFormat` construction in the Phase 12 session engine leaked ICU
memory at backtest scale (worker OOM-kills). Fixed with a process-lifetime
formatter cache → per-bar evaluation 34ms → 1–2ms; all DST tests still pass.

## 16–17. Known limitations / not implemented

1. No breakeven-after-TP1 or trailing stops — the simulator cannot modify a
   stop after entry (surfaced in UI + docs rather than faked).
2. LTF (lower-timeframe) conditions are reserved → NO_DATA until lower-TF
   datasets are importable.
3. SL/TP references (FVG/OB/structure/swing) fall back to ATR when no qualifying
   level exists at entry (fallback recorded in the decision reason).
4. Builder session-timeframe conditions use the fixed preset sessions from
   Phase 12 (custom session configs not yet wired through the builder).
5. Undo is an in-memory session stack (not persisted across reloads).
6. Version comparison UI is the version list + summaries (no side-by-side diff).
7. Optimization (Phase 11) does not yet sweep builder strategy parameters.

## 18. Manual testing instructions

1. Nav → **Strategy Builder** → library shows 6 template cards.
2. "Use template" on **F — ICT/SMC** → builder opens with populated trees.
3. **Validate** → VALID badge; **Explain** → rule-derived explanation.
4. Pick a dataset → **Preview signals** → sample signals with PASS tables.
5. Save → v1; edit a rule (e.g. change threshold), **Undo** works; save again → v2 (v1 intact via Open strategy).
6. **Run backtest** → results page; run row shows `custom:<id>:v2`.
7. Research → Replay → pick the strategy → **Evaluate now** → evidence table at cursor; step forward, re-evaluate.
8. Library → Export JSON → Delete → Import JSON (confirm the name-clash flow).

## 19. Screenshots

Headless screenshots are not available in this environment; the workspace is
verifiable via the smoke-tested routes (all HTTP 200 below).

## 20. Recommended next phase

Phase 14 per the project roadmap (per PROGRESS.md). Candidate builder follow-ups
for a later phase: parameter optimization sweeps for builder strategies, LTF
datasets + scope, custom session configs in the builder, side-by-side version
diff.

**STOP — Phase 13 complete. Awaiting instruction for Phase 14.**
