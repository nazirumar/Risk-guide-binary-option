# Economic Calendar Architecture

**Phase 8 — RiskGuard Forex Market Intelligence**

## Purpose

A decision-support system for scheduled economic events: a shared Economic Calendar
with validated event data, per-user news-risk rules, and integrations into the Phase 4
forex risk engine and the Phase 7 planner. It NEVER executes trades and NEVER predicts
market direction — it reports potential relevance of scheduled releases to a moment in
time, with the data source always labeled.

## Layering

```
src/lib/calendar/                 PURE logic (no DB, no React)
  types.ts        EconomicImpact/EconomicEventStatus/category vocabularies +
                  the CalendarProvider interface (§3)
  impact-mapping.ts  instrument → currency relevance (§6, transparent rules)
  defaults.ts     Zod-validated NewsRiskConfig + DEFAULTS (§7 — examples, not
                  universal rules)
  news-risk.ts    the news-risk rule engine: ALLOW / ALLOW_WITH_WARNING /
                  BLOCK / INSUFFICIENT_DATA (§7)
  csv.ts          validated CSV import parsing (§3/§4) + template
  mock.ts         mock provider for tests (§3/§15) — never wired in production

src/server/lib/calendar/
  sync.ts         upsert + revision detection + retry + health (§10/§12)
  service.ts      queries, filters, range caps, per-user settings, the news
                  evaluation wrapper, notification sweep targets (§11)
  news-rule.ts    the NEWS_BLACKOUT rule folded into the Phase 4 engine (§8)

src/server/actions/forex-calendar.ts   CSV import, manual events, refresh,
                                       settings, planner news preview (§14)
src/app/api/forex/calendar/…           events list / detail / sync-status APIs
src/app/api/cron/calendar-sync         scheduled sync + approaching-event
                                       notifications (CRON_SECRET-gated)
src/app/app/forex-calendar/page.tsx    calendar UI (§5)
```

## Provider decision (§3 — researched, not invented)

| Candidate                    | Finding (verified 2026-11)                                                                                                                                          | Decision                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Finnhub Economic Calendar    | Endpoint documented (`/docs/api/economic-calendar`) but a PAID add-on (community reports ≈ $400/mo tier); exact schema could not be verified without a subscription | Not implementable here — no key, unverifiable schema |
| Trading Economics            | Calendar API documented (1000-row request cap), but the long-standing `guest:guest` sample account is DISCONTINUED                                                  | Not implementable here                               |
| Investing.com / ForexFactory | No official API; scraping is against ToS and unreliable                                                                                                             | Rejected                                             |

**Result:** the spec's fallback path is implemented — the provider INTERFACE, a
MOCK provider for tests, validated CSV import + manual event creation, explicit
source labeling, and a documented seam (`CALENDAR_PROVIDER` env +
`resolveCalendarProvider()`) for connecting a real provider later. No API endpoint,
key or capability has been invented; nothing claims live provider verification.

## Data flow

1. **Import/sync** writes normalized rows into the SHARED `EconomicEvent` table
   (dedupe key `(provider, providerEventId)`), appending `EconomicEventRevision`
   rows for every changed field (§12).
2. **News evaluation** (pure engine) maps the instrument to currencies (§6), loads
   the user's config + the event window, and returns a structured decision with
   reasons, relevant events, blackout status, severity, freshness (§7).
3. **Risk engine** folds the result in as the `NEWS_BLACKOUT` rule — WARN or BLOCK
   per the user's `riskEngineMode`, hardenable/disableable by the forex profile
   override. The engine remains authoritative; Binary Options logic untouched (§8).
4. **Planner** snapshots the news decision AT THE PLANNED ENTRY TIME when a plan is
   saved (§9). Later event revisions append history but never rewrite snapshots.

## Honesty rules (spec-critical)

- Empty provider results mean "no events in range"; failures (timeout, rate limit,
  malformed payloads) are ERROR RESULTS — never an empty success (§10).
- A missing/stale calendar yields `INSUFFICIENT_DATA` when news validation is
  mandatory — never a silent ALLOW (§7).
- Mock data is labeled `MOCK` everywhere and never wired into server runtime (§3).
- Manual/CSV rows are labeled with their source and importer (§13).
