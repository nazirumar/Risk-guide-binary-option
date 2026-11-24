# Phase 1 — Final Report: Foundation Audit & Migration Blueprint

**Project:** RiskGuard (nazirumar/Risk-guide-binary-option) · **Audited commit:** `18a5889` (main) · **Audit date:** 2026-11-24 · **Mission:** prepare the binary-options-only app for a multi-market (Forex + Binary) platform — Phase 1 only: verified baseline, risks, architecture blueprint. No implementation of Forex. No destructive changes. **Phase 1 verdict: COMPLETE (all acceptance criteria met — see §14).**

Every claim below is backed by the dedicated audit document named in the cross-reference; every status was verified against source code at the stated commit — README/PROGRESS claims were never trusted without code confirmation.

---

## 1. Repository condition

**Functionally healthy, operationally red.** 357 TS files, 37 server-action modules, 25 API routes, 40 Prisma models / 19 enums, 48 unit/integration test files (1,132 cases) + 13 Playwright specs. Code quality is high where it matters: Decimal money math, atomic balance recompute, consistent per-user ownership checks, pure-function calc layer. But: CI is deterministically red (190 environmental test failures — not logic regressions), the migration foundation is broken (lock `sqlite` vs schema `postgresql`; 26/40 models unmigrated), the Docker image installs unpinned (`npm install` ignoring bun.lock), and headline docs contradict the code (371-vs-1,132 test counts; "SQLite dev" claims). Full detail: `PHASE_1_CODEBASE_INVENTORY.md`, `PHASE_1_TEST_BASELINE.md`.

## 2. Existing Binary Options features verified

All verified in code and, where pure math, **independently re-verified (33/33 assertions, Decimal.js cross-computed)**: trade journal (create/close/edit/delete/bulk with ownership + atomic recompute), payout/P-L contract (WIN +stake×payout / LOSS −stake / TIE 0), break-even 1/(1+payout), expectancy, 8 staking plans (fixed, fixed-percent, compounding, anti-martingale, Fibonacci, capped Martingale with worst-case-exposure + cap-hit probability, Kelly incl. negative-edge guard, custom ladder), Monte Carlo (seeded, deterministic, hand-replay matched), risk of ruin / losses-to-ruin / consistency score, balance engine (starting + signed transactions + trade P/L, sign contract verified), equity walk (chronological), withdrawals (3 baselines + HWM), balance sync (tolerance/adjustment/accuracy), 8-rule risk engine (TZ-aware), lockouts (auto/manual/override), discipline scoring (weights 30/25/15/15/10/5), tilt detection, pre-trade confirmation, sessions, goals, analytics (rates/equity/edge-Wilson/strategy validation), CSV/XLSX export + JSON backup/restore, statement import (CSV/PDF/image + broker templates), Telegram alerts, AI review/coach, billing (Paystack live; Stripe stub). Detail + findings B-1…B-6: `PHASE_1_BINARY_AUDIT.md`.

## 3. Forex features missing

**Everything execution-side is missing** (grep-verified zero matches for lot/pipValue/leverage/margin-as-trading-concept/SL/TP/exchange-rate/MT5-connectivity): exchange-rate conversion, pipette, pip value, contract size, volume min/step/max, lots (micro/mini/standard), commission, swap, entry/exit prices, SL/TP, long/short, position sizing, margin/leverage/free-margin/margin-level, floating P&L, R-multiple, risk/reward, partial closes, correlated/currency exposure, MT5 live integration. **What exists:** a genuine market-data/context head start (Instrument base/quote/pipSize, bid/ask candles, 10 seeded pairs incl. JPY crosses, DST sessions, news-currency matching, volatility heatmap) plus the entire P/L-based shared stack. XAUUSD/metals: absent. Full 36-row gap table: `PHASE_1_FOREX_GAP_ANALYSIS.md`.

## 4. Critical bugs

No computational bug found in binary math (33/33 independent checks). Verified defects that affect correctness/operations today:

1. **CI red by configuration** — test step fails 190/1,132 (PrismaClientInitializationError; no DATABASE_URL in CI; run #78 annotation matches local reproduction exit-1). Previously misreported as green; corrected here.
2. **`migrate deploy` broken** by sqlite lock vs postgres schema (P3019); production schema changes ride `db push --accept-data-loss`.
3. **OPEN binary trades are invisible to daily-loss accounting** (risk engine counts closed trades only; no auto-expiry scheduler) — B-4, product-risk.
4. **Cooldown (`cooldownMinutes`) is display-only** — surfaced in reason text, never enforced (B-5).
5. `calc/payout.ts` uses JS floats for money-adjacent math (measured `1.7500000000000142`) — B-1, cosmetic.
6. Dockerfile CMD runs `migrate deploy` that cannot succeed against its own lock config; Docker installs unpinned.

## 5. Security findings

Evidence-based, 11 findings, 3×HIGH re-verified by direct code read: **F1 HIGH** all 14 cron routes fail open when CRON_SECRET unset (default compose ships it empty); **F2 HIGH** `POST /api/upload` has no auth/validation (anonymous memory-DoS); **F3 HIGH** Stripe webhook signature check is a no-op (StripeProvider unimplemented → always-pass Console fallback → forged-PRO path); **F5 HIGH** `manualOverrideAction` fails open when ADMIN_OVERRIDE_KEY unset (`undefined !== undefined` → false). MEDIUM: F4 Telegram webhook skips when secret unset; F6 unauth'd public market endpoints amplify provider cost; F7 ten unauthenticated system functions exported from `"use server"` modules. LOW/INFO: F8 x-forwarded-for spoofing, F9 CSV formula injection, F10 disabled build/type guards (ignoreBuildErrors, reactStrictMode false, noImplicitAny false, no CSP), F11 health-endpoint disclosure, dead local-storage URLs, PWA without service worker. **Cross-user isolation: no missing-ownership path found across all 37 action modules** — the per-record discipline is consistently excellent. Full evidence: `PHASE_1_SECURITY_AUDIT.md`.

## 6. Database risks

D-1 HIGH `migrate deploy` broken (lock mismatch); D-2 HIGH 26/40 models + 12/19 enums unmigrated (migrations describe 14 tables, schema has 40 models); D-3 HIGH `--accept-data-loss` as the routine tool; D-4 MEDIUM no backup automation; D-5 LOW Subscription FK RESTRICT teardown friction (documented 172-failure cluster); D-6 LOW precision constraints (NUMERIC(18,2)/(7,4)) never applied; D-7 INFO schema comments contradict provider. Decimal usage for money is correct throughout; Float confined to market data (acceptable). Target design + sequencing + rollback + integrity gates: `PHASE_1_DATABASE_AUDIT.md`, execution plan `PHASE_1_MIGRATION_PLAN.md` (nothing executed in Phase 1).

## 7. Test baseline (actual, reproducible)

`bun install` exit 0 · `bun run lint` exit 0 (16 s) · `bun run typecheck` exit 0 (3 s) · `bun run test` **exit 1: 942 passed / 190 failed / 0 skipped (1,132 total; 14 files failed, all DB-init)** · pure-only run exit 1 (942/982; `risk-check` + `oauth-linking` fail via import-time PrismaClient) · `bun run build` exit 0 (33 s, CI build env) · independent math script 33/33 · Playwright e2e NOT RUN (no Postgres available — documented limitation, no pass/fail claimed). CI run #78 (`18a5889`) = failed; annotation error identical to local reproduction. Full command/exit-code table: `PHASE_1_TEST_BASELINE.md`.

## 8. Proposed architecture

Single `Trade` spine + `market` discriminator (default BINARY) + 1:1 `ForexTradeDetail` side-table; pure per-market engines (`calc/*` untouched for binary; new `calc/forex/*`); shared P/L-based stack reused unchanged (balance/analytics/discipline/withdrawals/Telegram/AI); market-specific Zod validation; unified risk **orchestrator** composing shared rules + market rule-sets with a structured `RiskDecision` (allowed/severity/score/reasonCodes/warnings/violatedRules/remainingRiskBudget/suggestedAction/lockout) — today's `evaluateRisk` wrapped unchanged as the binary rule-set. Deliberately NOT: forced model unification, event-sourcing rewrites, execution/broker connectivity (permanent non-goal). Mermaid diagram + module layout + risk-engine design: `PHASE_1_ARCHITECTURE_BLUEPRINT.md`.

## 9. Migration strategy

Eight-step additive sequence: **M0** heal baseline (backup → `migrate diff` reconciliation → lock→postgresql → retire `db push`; forward-only) → **M1** `Trade.market` (default BINARY, zero row reinterpretation) → **M2** `ForexTradeDetail` → **M3** Instrument spec extension (nullable) → **M4** RiskProfile forex extensions → **M5** account leverage + optional FxRate → **M6** Subscription FK cascade → **M7** optional precision tightening behind data-audit gates. Every step: compat proof, post-verification SQL (row parity, balance reconciliation, orphan sweep, discriminator sanity), written rollback, pre-migration `pg_dump` protocol; standing nightly backup + restore drill (G0.1) and CI-DB (G0.2) as hard pre-conditions. `PHASE_1_MIGRATION_PLAN.md`.

## 10. Prioritized implementation backlog

**P0** (4): cron fail-closed ×14; Stripe provider no-op guard; manualOverride fail-closed; CI database. **P1** (5, ordered): migration-baseline heal; upload auth/limits; Telegram fail-closed; relocate system exports out of `"use server"`; backup automation. **P2** (8): market discriminator; Instrument spec; forex calc engine; ForexTradeDetail + actions; unified risk engine; forex UI; forex import/export; FK cascade. **P3** (6): binary-audit fixes; security hardening set; config hygiene; docs single-source-of-truth; PWA decision; e2e in CI. **P4** (6): floating P&L views; exposure aggregation; partial closes; MT5 live; real StripeProvider; multi-market analytics. Each item with rationale, dependency, effort: `PHASE_1_PRIORITIZED_BACKLOG.md`.

## 11. Files created or updated (this phase)

| File                                            | Change                                                                                         |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `docs/audit/PHASE_1_CODEBASE_INVENTORY.md`      | NEW — structure + 40-row feature inventory with verified statuses                              |
| `docs/audit/PHASE_1_BINARY_AUDIT.md`            | NEW — module-by-module binary audit + independent math verification (33/33) + findings B-1…B-6 |
| `docs/audit/PHASE_1_FOREX_GAP_ANALYSIS.md`      | NEW — grep evidence + 36-row gap table + engine-vs-shared determination                        |
| `docs/audit/PHASE_1_SECURITY_AUDIT.md`          | NEW — posture table + findings F1-F11 with quoted evidence + ownership statement               |
| `docs/audit/PHASE_1_DATABASE_AUDIT.md`          | NEW — measured state, D-1…D-7 risks, target model, sequencing                                  |
| `docs/audit/PHASE_1_ARCHITECTURE_BLUEPRINT.md`  | NEW — principles, module layout, Mermaid diagram, unified risk engine + RiskDecision design    |
| `docs/audit/PHASE_1_TEST_BASELINE.md`           | NEW — commands/exit codes/counts, CI evidence, limitations                                     |
| `docs/audit/PHASE_1_MIGRATION_PLAN.md`          | NEW — gates, 8-step sequence, backup/rollback/integrity protocol                               |
| `docs/audit/PHASE_1_PRIORITIZED_BACKLOG.md`     | NEW — P0-P4 with rationale/dependencies + traceability                                         |
| `docs/audit/PHASE_1_FINAL_REPORT.md`            | NEW — this document                                                                            |
| `PROGRESS.md`                                   | UPDATED — Phase 1 audit section appended (statuses honest; no phase falsely marked complete)   |
| Application code / schema / tests / Docker / CI | **UNCHANGED** (zero non-document modifications)                                                |

## 12. Commands executed and results

(See §7 summary; full detail in `PHASE_1_TEST_BASELINE.md` §1-2.) Inventory/analysis commands: `git pull`, `find`/`ls`/`wc` structure counts, `grep -c` model/enum/index counts, targeted `sed`/`cat` reads of cited files, `grep` term surveys for the Forex evidence table, WebFetch of GitHub Actions run #78 (public annotations) for CI evidence, plus a persisted verification script (`scripts/phase1_binary_verify.ts`, run with Bun, 33 assertions). Baseline commands and their exit codes: table in §7. **Environment limitations:** no Postgres/docker in the audit sandbox → 190 DB tests + 13 e2e specs not executable here (logged as NEEDS VERIFICATION, never claimed passing); GitHub Actions step logs are auth-gated — evidence taken from public annotations + exact local reproduction.

## 13. Remaining limitations

1. DB-dependent behavior (integration tests, e2e, migration reality against the live Neon DB) could not be exercised in this sandbox; the 190 failures are proven environmental (identical error text in CI annotations), but the _passing_ state of those tests in a DB-equipped environment remains NEEDS VERIFICATION.
2. PROGRESS.md's historical test numbers (836/1008, 1057/1058) are unreproducible without the project's hosted Neon instance — recorded as unconfirmed claims.
3. Security review is static (code + configuration); no runtime exploitation was attempted (per non-negotiables).
4. CI step-level logs beyond public annotations are auth-gated on GitHub.
5. Vercel deployment path (`vercel.json` crons empty) not exercised; only documented self-host compose + CI were assessed.

## 14. Phase 1 acceptance criteria — self-assessment

| Criterion                                        | Status | Evidence                                                                                                |
| ------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------- |
| Full repository inventory exists                 | ✅     | `PHASE_1_CODEBASE_INVENTORY.md` (measured counts + 40-feature table)                                    |
| Binary Options behavior documented               | ✅     | `PHASE_1_BINARY_AUDIT.md` (+ independent math verification 33/33)                                       |
| Forex gap analysis exists                        | ✅     | `PHASE_1_FOREX_GAP_ANALYSIS.md` (grep evidence + 36-row table)                                          |
| Security audit is evidence-based                 | ✅     | `PHASE_1_SECURITY_AUDIT.md` (quoted code, severity, no unevidenced claims; 3 HIGH re-verified directly) |
| Database migration risks documented              | ✅     | `PHASE_1_DATABASE_AUDIT.md` (D-1…D-7)                                                                   |
| Multi-market architecture is defined             | ✅     | `PHASE_1_ARCHITECTURE_BLUEPRINT.md` (incl. Mermaid + RiskDecision)                                      |
| Test baseline is verified                        | ✅     | `PHASE_1_TEST_BASELINE.md` (exit codes + counts + CI cross-evidence)                                    |
| Migration sequence is documented                 | ✅     | `PHASE_1_MIGRATION_PLAN.md` (M0-M7, rollback, backups, gates)                                           |
| Backlog is prioritized                           | ✅     | `PHASE_1_PRIORITIZED_BACKLOG.md` (P0-P4 + traceability)                                                 |
| Final report consistent with all audit documents | ✅     | every §x above cites its source document; no contradiction found                                        |

**Phase 1 = COMPLETE.** Application behavior untouched; deliverables are documentation only. Phase 2 must start at P0 (security fail-closed fixes + CI database) and P1-1 (migration-baseline heal) before any Forex code, per the backlog's dependency order.
