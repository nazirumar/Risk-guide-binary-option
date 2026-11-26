# Phase 9 Implementation Report — Forex Trade Intelligence & Setup Quality Scoring

**Date:** 2026-11-26 · **Status: COMPLETE** (all acceptance criteria met)

## 1. Pre-implementation gate

- Phases 1–8 verified (3–8 deeply known from implementing/verifying them in prior
  phases; reports + source cross-checked again).
- Environment restored at turn start (the sandbox cleaner wiped pg-embed binaries,
  ICU symlinks, data-dir runtime dirs and `.env` again — now handled by the fixed,
  idempotent `scripts/restore-env.sh`; note the script's relative-symlink bug found
  and fixed this turn).
- **Baseline: 92 files… → recorded BEFORE changes: 90 files / 1687 tests, exit 0**
  (identical to the Phase 8 close). Typecheck 0, lint 0 errors, build exit 0.

## 2. What existed / what was missing

Existed: multi-market architecture, Phase 3 calc engine, Phase 4 risk engine
(authoritative, news rule from Phase 8), Phase 5 journal/analytics, Phase 6 MT5
sync, Phase 7 planner (+ per-plan news snapshots), Phase 8 calendar/news engine,
notification infra, ownership/audit patterns, design system.
Missing (built here): everything setup-intelligence — evidence analyzers, scoring,
confluence/dependency rules, profiles, snapshots, dashboard.

## 3. Architecture (§3)

Pure lib `src/lib/setup-intel/` (types, data-quality, profiles, analyzers,
confluence, scoring) + server orchestrator (`evaluate.ts`) + ownership-checked
actions + 3 REST endpoints + planner dashboard component. Six modular analyzers:
Market Context, Structure, Liquidity, Entry Quality, Risk Quality (wraps the Phase
4 decision — no competing engine), News & Session (wraps Phase 8 + deterministic
session arithmetic), plus HTF-bias/RR/volatility/confluence scoring.

## 4. Scoring methodology (§4/§5)

`weightedPercent = Σ(score×w)/Σ(max×w)×100` over enabled categories. 10 categories
(HTF_BIAS, STRUCTURE, LIQUIDITY, ENTRY, RISK, RR, NEWS, SESSION, VOLATILITY,
CONFLUENCE), each with score/max/weight/status/evidence/missing/contradictions/
explanation. Configurable classification thresholds; outcome gates in strict
priority (no-context → INSUFFICIENT_DATA; risk BLOCK / news BLOCK / critical
conflicts / missing mandatory evidence / score < minimum → NO_TRADE; warnings →
WITH_WARNINGS). Default favors capital protection. Determinism is unit-tested
(byte-identical outputs).

## 5. Confluence & conflicts (§7)

Duplicate detection, three configurable dependency rules (BOS+MSS same direction,
SWEEP→MSS sequence, HTF alignment duplicates HTF bias), CRITICAL vs WARN conflicts
with per-conflict explanations. Structural opposition (HTF/structure/liquidity
conflicted) counts as critical evidence.

## 6. Backend changes (additive)

- Schema: `SetupEvalProfile` (per-user profiles) + `SetupEvaluation` (append-only
  snapshots with frozen `profileSnapshot`, `engineVersion`, full breakdowns, the
  frozen Phase 4 `riskDecision` and Phase 8 `newsDecision`) + back-relations.
  Pushed to both databases with `db:push` — no destructive migration.
- `SetupOutcomeReason`/`POSTPONE_ENTRY`-style vocabulary additions: none needed
  beyond Phase 8's (news rule reused as-is).
- Orchestration: validate → resolve profile (ownership) → account/plan ownership →
  Phase 4 engine → Phase 8 news → Phase 7 calc context (risk %) → scoring →
  transactional snapshot + AuditLog.

## 7. Frontend changes (§10)

`SetupIntelPanel` inside the planner: profile selector + management (create from
selected weights, duplicate, archive, restore defaults), collapsible evidence
inputs (chips for structure/liquidity/ICT-SMC confirmations), run button, and the
full dashboard (overview / score / evidence breakdown with expandable rows /
confluence panel / risk+news summary / decision panel), responsive, plus
evaluation history. No horizontal overflow patterns; mobile-first grid collapse.

## 8. API & security (§12/§14)

All scoring server-side; client submits evidence only. Request schema validates
decimal strings, array bounds (≤30 events, ≤15 confirmations, ≤5 targets) and
geometry (entry ≠ SL, targets ≠ entry, Decimal-checked). Ownership on every path
(foreign profile/plan/account/evaluation → rejected/404, tested). Rate limit 20
evaluations / 10 min. Snapshots written transactionally with audit rows. Provider
failure never becomes an ALLOW (news INSUFFICIENT_DATA → warning, tested).

## 9. Tests — exact results (§13)

- `tests/setup-intel/scoring.test.ts` — 27 tests: determinism (deep-equal double
  run), full/partial confluence, opposing evidence → INVALID/NO_TRADE, no context →
  INSUFFICIENT_DATA, risk BLOCK / news BLOCK / news UNPROVEN / risk WARN paths, RR
  arithmetic (LONG/SHORT, invalid geometry), minScore gate, configurable thresholds,
  disabled categories, mandatory evidence, invalid weights, descending-threshold
  validation, template differences, all three dependency rules, duplicate detection,
  unconfirmed sweep, premium-chasing, spread conflict, session derivation, data
  quality (fresh/manual/stale/insufficient).
- `tests/setup-intel/setup-integration.test.ts` — 12 tests: end-to-end evaluation
  (engines + snapshot + audit), determinism across runs, degenerate-geometry
  rejection, risk budget BLOCK (oversized volume), news blackout NO_TRADE (with
  try/finally restore), profile lifecycle + ownership (create/duplicate/update/
  archive, cross-user denials), restore-defaults idempotence, strict-profile
  outcome change, snapshot/history ownership + cross-user denial, request
  validation, stale-evidence warning, plan linkage.
- **Full suite: 92 files / 1726 tests, 1726 passed, exit 0** (baseline 1687 + 39
  new; Binary Options, calc engine, planner, analytics, MT5, calendar suites all
  green — zero regressions).

| Gate      | Result                                    |
| --------- | ----------------------------------------- |
| Typecheck | **0 errors**                              |
| Lint      | **0 errors** (1 pre-existing warning)     |
| Tests     | **1726 / 1726, exit 0**                   |
| Build     | **exit 0** (re-verified after final code) |

## 10. Known limitations (honest)

1. Market context is user-supplied (or engine-derived); the app does not yet
   auto-derive structure/liquidity from MT5 candle history — that requires a
   swing-detection layer over stored candles and is documented as future work;
   every manual input is provenance-tagged so the engine is honest about its diet.
2. Session windows are simplified UTC hour ranges (no DST-shifted local sessions).
3. The RR uses the NEAREST target (the planner's blended-RR remains the plan-level
   metric).
4. Evaluation count per plan is unbounded (append-only by design); the history is
   paginated but not pruned.

## 11. Acceptance criteria (§16)

Gate passed ✅ · engine functional ✅ · deterministic + explainable ✅ · profiles ✅ ·
evidence/conflicts displayed ✅ · planner integration ✅ · risk engine authoritative ✅ ·
data quality honest ✅ · snapshots secure ✅ · APIs validated/authorized ✅ · tests pass ✅ ·
binary regressions ruled out ✅ · documentation complete ✅ · build/lint pass ✅.

**STOP — Phase 9 complete. Phase 10 NOT started; awaiting instruction.**
