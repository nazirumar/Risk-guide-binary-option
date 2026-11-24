# Phase 1 — Test Baseline (verified, reproducible)

**Commit audited:** `18a5889` · **Date:** 2026-11-24 · **Environment:** linux x86_64, Node v24.22.3, Bun 1.3.14. No `DATABASE_URL` was set for lint/typecheck/test (matching CI exactly); CI's build-step env was used for build. Full raw log preserved in the audit workspace (`phase1-audit-logs/baseline.log`); every command below was actually executed — nothing is claimed from documentation.

---

## 1. Commands executed and results

| #   | Command                                                                                               | Exit code   | Duration | Result                                                                                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------- | ----------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `bun install`                                                                                         | **0**       | <1 s     | up to date (lockfile respected; 1,081 packages incl. xlsx-free tree from commit `1cac663`)                                                                                     |
| 2   | `bun run lint` (eslint .)                                                                             | **0**       | 16 s     | clean; pre-existing warning only (React Compiler memoization advisory)                                                                                                         |
| 3   | `bun run typecheck` (tsc --noEmit)                                                                    | **0**       | 3 s      | clean                                                                                                                                                                          |
| 4   | `bun run test` (vitest run) — CI-equivalent env                                                       | **1**       | 19 s     | **Test Files: 14 failed / 34 passed (48) · Tests: 190 failed / 942 passed (1,132) · 0 skipped**                                                                                |
| 5   | `bunx vitest run --exclude "tests/**/*-integration.test.ts"` (pure-only)                              | **1**       | 8 s      | Test Files: 2 failed / 34 passed (36) · Tests: **40 failed / 942 passed (982)**                                                                                                |
| 6   | `bun run build` with `DATABASE_URL="file::memory:"`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL` (CI build env) | **0**       | 33 s     | production build succeeded (standalone output; all /app/* routes dynamic; Proxy/Middleware detected)                                                                           |
| 7   | Independent math verification script (33 assertions, Decimal.js cross-check)                          | **0**       | <1 s     | **33/33 passed** (see `PHASE_1_BINARY_AUDIT.md` §5)                                                                                                                            |
| 8   | Playwright e2e (`bun run test:e2e`)                                                                   | **NOT RUN** | —        | Requires a provisioned DATABASE_URL + dev server; no Postgres available in the audit sandbox (no docker, no psql). Documented as environment limitation, not a pass/fail claim |

## 2. The 190 failures — root cause (evidence)

All 190 failures across 14 files share one cause: **`PrismaClientInitializationError: Environment variable not found: DATABASE_URL`** during setup/beforeEach. The failing files are exactly the DB-dependent ones:

`withdrawals-integration (27)`, `risk-check (23)`, `accounts-integration (17)`, `balance-sync-integration (18)`, `oauth-actions-integration (13)`, `telegram-ai-integration (16)`, `oauth-linking (17)`, `strategies-integration (14)`, `discipline-integration (11)`, `coach-integration (8)`, `trades-integration (8)`, `sessions-news-integration (8)`, `news-briefing-integration (6)`, `statement-import-integration (4)` — sum = 190.

`risk-check.test.ts` and `oauth-linking.test.ts` fail even in the pure-only run because they transitively import modules that instantiate the Prisma client at import time (`src/server/lib/risk-check.ts` → `@/lib/db`). Two interesting nuance findings:

- `oauth-linking.test.ts` (17 tests) is **not named** `*-integration` but is DB-dependent — the pure/integration split by filename is incomplete.
- There is **no skip-guard**: integration tests do not check for `DATABASE_URL` before running (verified: no `skipIf/describeIf/DATABASE_URL` references in test files), so environments without a DB fail loudly instead of skipping.

**CI correlation (verified externally):** GitHub Actions run #78 (commit `18a5889`, run id 45291449303) is **failed**, and its public annotation shows the identical error — `tests/accounts-integration.test.ts:109 → prisma.auditLog.deleteMany() → "Environment variable not found: DATABASE_URL"`. CI provisions **no database service** (ci.yml has none) and sets `DATABASE_URL` only on the build step. Duration 48 s matches. **Conclusion: CI on `main` is currently red at the test step, deterministically, for an environmental/config reason — not because of test-logic regressions.** The 942 passing tests include every DB-free unit test (all calc, staking, discipline, market, news, validation, format, timezone suites).

> Note for the record: an earlier audit pass had described CI as green after the `@radix-ui/react-label` fix. That was incorrect — the fix repaired a genuine install-time typo, but the test step has been failing independently. This document's numbers supersede that claim.

## 3. Test inventory (static, verified by grep)

- **48 unit/integration test files, 1,132 `it/test` cases** (`grep -rc "^\s*\(it\|test\)(" --include="*.test.ts" tests` → 48 files; two independent regexes agree on 1,132). No `.test.tsx` component tests exist (vitest config notes React testing was deferred).
- **13 Playwright spec files, 54 cases** under `tests/e2e/` — cover auth/oauth, balance-sync, discipline, sessions/news, strategies, withdrawals, market dashboard + SSE load, pre-trade confirm, coach, statement import, news briefing. All require a live DB + dev server; **none run in CI** (no Playwright job).
- **12 files are DB-integration tests** that share one DB and wipe it in `beforeEach` (vitest `fileParallelism: false` is load-bearing); against their intended Neon Postgres they also exercise the cross-user isolation suites (e.g. accounts-integration "cross-user isolation" 7 cases) — which could not be executed in this audit sandbox for lack of a Postgres instance.
- Vitest: node environment, globals, no setup files, include `src/**` + `tests/**`, exclude e2e/specs, 30 s timeouts, v8 coverage on `src/lib` + `src/server`.
- Playwright: chromium only, `webServer: bun run dev` (dev server, not the production build), `DATABASE_URL` must be pre-provisioned.

## 4. Documentation claims vs measured reality

| Source                          | Claim                                                                                                         | Measured                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| README.md:42,99 · TESTING.md:41 | "371 tests" / "371 tests across 16 files"                                                                     | **48 files / 1,132 cases** (docs ~30 files stale)                                                                                                                                                                                                                                                                                                   |
| AGENTS.md:30 · PROGRESS.md:37   | "836 passed / 172 failed (1008) at phase 29; 172 = pre-existing `Subscription_userId_fkey` teardown failures" | Consistent _in shape_ with today's state: 190 DB-connection failures now (172 teardown-style FK failures + 18 others were the phase-29 claim; today the DB is entirely absent so ALL DB tests fail at setup). The documented "known 172" cluster was a Neon-availability-era artifact; current failures are uniform PrismaClientInitializationError |
| PROGRESS.md:1413                | "1057/1058" after Phase 30.1                                                                                  | Unverifiable here (requires their Neon env); flagged as unconfirmed claim                                                                                                                                                                                                                                                                           |

## 5. Environment limitations (honest list)

1. No Postgres available in the audit sandbox (no docker, no local server binaries) → the 190 DB-dependent tests and all Playwright e2e could not execute here. The failures are an **environment** artifact, not evidence of test-logic breakage; conversely, **no claim is made that those tests pass** — they are `NEEDS VERIFICATION` in a DB-equipped environment.
2. CI has no DB service; until one is added (or tests gain a skip-guard + a CI postgres), `main` will stay red regardless of code correctness.
3. The project's own documented test history (836/1008 with known FK teardown failures; 1057/1058) cannot be reproduced without their hosted Neon instance.

## 6. Minimal, non-destructive recommendations for Phase 2 (design only — not implemented)

1. CI: add a `postgres:16` service container + `DATABASE_URL` for the test step (and keep `file::memory:` only for build), **or** add a `describeIfDatabase` guard so DB-less environments skip cleanly and CI reports 942 passing + 0 failed, with a separate job for DB tests.
2. Rename/annotate `oauth-linking.test.ts` as DB-dependent (it breaks the pure-only selection).
3. Add a Playwright CI job (nightly or manual) so the 54 e2e cases stop being permanently unexecuted.
4. Fix the `Subscription_userId_fkey` teardown friction (`onDelete: Cascade`, DB audit M6) so the historical "172 failures" cluster disappears.
