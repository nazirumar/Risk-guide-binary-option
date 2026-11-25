# Phase 8 Implementation Report — Forex Market Intelligence & Economic Calendar

**Date:** 2026-11-25 · **Status: COMPLETE** (acceptance criteria met; honest limitations below)

## 1. Pre-implementation gate

- Prior-phase reports + source re-verified (Phases 3–7 deeply known from Phase 7's
  gate; planner/journal/MT5/risk-engine surfaces inspected again for this phase).
- Baseline re-run after rebuilding the sandbox's Postgres (the cleaner wiped the
  embedded binaries + `.env` again this turn — both restored):
  **86 files / 1625 tests, 1625 passed, exit 0**. Typecheck 0, lint 0 errors,
  build exit 0 (carried over from the Phase 7 gates on the same tree).

## 2. Provider research and selection (§3 — verified, nothing invented)

| Candidate                    | Verified finding                                                                                                                                                        | Decision                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Finnhub Economic Calendar    | Documented endpoint exists (`finnhub.io/docs/api/economic-calendar`) but it is a PAID add-on (community-reported ≈ $400/mo); schema unverifiable without a subscription | Rejected — no key, no verified contract |
| Trading Economics            | Calendar API documented; **`guest:guest` sample account DISCONTINUED** (verified via plan-listing sources)                                                              | Rejected                                |
| Investing.com / ForexFactory | No official API; scraping against ToS                                                                                                                                   | Rejected                                |

**Implementation follows the spec's no-provider path:** the `CalendarProvider`
interface, a `MOCK` provider (tests only, never wired into server runtime),
validated CSV import + manual event creation with explicit source labeling, and a
documented seam (`CALENDAR_PROVIDER` env + `resolveCalendarProvider()`) for a real
provider later. **No live provider was configured or tested — none is claimed.**

## 3. Database changes (§4/§12/§13 — strictly additive, `db:push`, no destructive migration)

- `EconomicEvent` (shared rows; unique `(provider, providerEventId)`; UTC
  timestamps; Decimal(24,8) value columns; impact/status/category enums;
  provenance `importedBy`/`sourceUpdatedAt`) + indexes for calendar windows.
- `EconomicEventRevision` (append-only field-level audit).
- `CalendarSyncState` (per-provider health: last success/attempt/error, counters).
- `NewsRiskSettings` (per-user Zod-validated config JSON, unique per user).
- `TradePlan.newsRiskSnapshot` + `TradePlan.newsEvaluatedAt` (planner snapshot §9).
- Back-relations on `User`. Both databases (riskguard + riskguard_test) pushed.

## 4. Backend architecture (§7/§8/§10/§14)

- **Pure lib** `src/lib/calendar/`: provider contract + vocabularies, currency
  relevance mapping (metals ordered BEFORE the FX-pair rule — test-caught),
  the news-risk engine (ALLOW / ALLOW_WITH_WARNING / BLOCK / INSUFFICIENT_DATA),
  Zod config schema + defaults, strict CSV parser (explicit-offset timestamps,
  plain-decimal values, per-row errors, all-or-nothing), mock provider.
- **Server**: `sync.ts` (upsert + VALUE-based revision detection — formatting-only
  deltas like `4` vs `4.0` are not revisions (test-caught); 2 retries on retryable
  errors; health bookkeeping), `service.ts` (filters + 60-day range cap +
  pagination, per-user settings, news evaluation wrapper, notification sweep
  targets), `news-rule.ts` (NEWS_BLACKOUT rule folded into `evaluateForexTradeRisk`;
  engine authoritative; binary logic untouched).
- **Actions**: CSV import, manual events, honest manual refresh, settings save,
  planner news preview. **APIs**: events list (validated filters, pagination),
  event detail + revisions, sync status. **Cron**: `/api/cron/calendar-sync`
  (CRON_SECRET) — sync when a provider is configured (else honest no-op) +
  approaching-event notifications (impact threshold, currency filter, quiet hours,
  deduped per user+event, respecting notification prefs).
- **Risk engine vocabulary additions**: `NEWS_BLACKOUT` / `NEWS_CALENDAR_UNAVAILABLE`
  rule codes (additive), `POSTPONE_ENTRY` / `SYNC_CALENDAR` recommended actions,
  category mapping entries.

## 5. Calendar UI (§5) + planner integration (§9)

- `/app/forex-calendar`: source/freshness banner (never implies live), six views,
  four filters, day-grouped events with impact/status coloring and prev/fcst/actual,
  expandable detail with revision history, Import & manual tab (template download,
  all-or-nothing CSV, manual form), News-risk settings tab (windows, modes, watch
  currencies, disabled categories, mandatory validation, engine mode, notifications).
- Planner: live "News risk at planned entry" panel + frozen per-plan snapshot;
  snapshot preservation under later revisions is integration-tested.

## 6. Security (§13)

`requireUser()` on every action/route; settings strictly per-user (cross-user
isolation tested); shared event rows have no per-user mutation path; import
validation with audit rows; rate limits (import 10/10min, manual 30/10min,
refresh 6/10min); cron token-gated; **no provider credentials exist or reach the
browser** (none are stored at all).

## 7. Tests executed — exact results (§15)

New suites (`tests/calendar/`): `news-risk.test.ts` (17), `mapping-csv.test.ts`
(19 — incl. DST offsets `-04:00`→12:00Z / `-05:00`→13:00Z, naive-timestamp
rejection, dedupe-id determinism), `mock-provider.test.ts` (5), and
`calendar-integration.test.ts` (21 — import/dedupe/all-or-nothing, revisions,
cancellation, manual events, honest refresh, timeout retry → attempts=3,
malformed fail-fast, sync health, listing caps, settings ownership, news
evaluation, risk-engine BLOCK/WARN/OFF modes, planner snapshot preservation,
notification sweep filters).

**Full suite: 90 files / 1687 tests, 1687 passed, exit 0** (baseline 1625 + 62 new).
Behavior change surfaced and asserted in 4 pre-existing tests: with no calendar
data, forex decisions now carry an honest `NEWS_*` WARN disclosure instead of a
silent ALLOW (spec §7) — Binary Options suites unchanged and green.

| Gate                           | Result                                           |
| ------------------------------ | ------------------------------------------------ |
| Typecheck (`npx tsc --noEmit`) | **0 errors**                                     |
| Lint (`npm run lint`)          | **0 errors** (1 pre-existing warning, unchanged) |
| Tests                          | **1687 passed / 1687, exit 0**                   |
| Build (`npm run build`)        | **exit 0**, compiled successfully                |

## 8. Known limitations (honest)

1. **No live provider data** — the calendar holds CSV/manual entries (labeled) in
   this environment; nothing claims live verification. The provider seam + setup
   doc make a real integration a contained task.
2. **Price-triggered intra-window alerts** (e.g. "price reached entry during a
   blackout") remain future work; the notification sweep is time-based only.
3. **Email/Telegram channels** for news notifications reuse the existing prefs
   infrastructure (`createNotificationIfAllowed` — in-app by default; email/Telegram
   follow the user's existing channel settings); delivery is not confirmed beyond
   what the channel writes (no fabricated delivery claims).
4. The demo database starts with an empty calendar → planner/risk decisions show
   the `NEWS_CALENDAR_UNAVAILABLE`/`SYNC_CALENDAR` disclosure until data is
   imported (by design, §7).

## 9. Acceptance criteria (§17) — checklist

✅ Previous-phase dependencies verified · ✅ Provider architecture works (interface +
mock + seam) · ✅ Event import/updates work (CSV/manual/idempotent) · ✅ Revisions
preserved (value-based, append-only) · ✅ Calendar UI functional · ✅ Currency mapping
works (incl. XAUUSD + unsupported disclosure) · ✅ News-risk evaluation works (all 4
outcomes) · ✅ Blackout windows configurable (per-impact windows + OFF/WARN/BLOCK) ·
✅ Risk-engine integration works (modes + override hardening) · ✅ Planner integration
works (live preview + frozen snapshots) · ✅ Historical snapshots preserved (tested) ·
✅ Provider failure handled safely (retry + health + honest errors) · ✅ Security tests
pass (ownership/isolation) · ✅ Binary regression passes · ✅ Migrations safe (additive
`db:push`) · ✅ Build/lint/typecheck/tests pass · ✅ Documentation complete (7 docs).

**STOP — Phase 8 complete. Phase 9 NOT started; awaiting instruction.**
