# Economic Calendar Provider Setup

**Phase 8 — spec §3/§10/§13**

## Current state (honest)

This build ships **NO live provider integration**. Research verified (2026-11):

- **Finnhub** documents an economic calendar endpoint, but it is a PAID add-on
  (community-reported pricing ≈ $400/mo); the exact response schema could not be
  verified without a subscription. No key exists in this environment.
- **Trading Economics** documents a calendar API (1000-row request cap per call,
  260-char URL limit) but has DISCONTINUED its long-standing `guest:guest`
  sample account.
- No other free/reliable/ToS-compliant source was found.

Per the phase spec ("If no reliable provider is available…"), the calendar is fed
by **validated CSV import** and **manual entries**, labeled as such everywhere the
data appears, and the `MOCK` provider exists for automated tests only.

## Connecting a real provider later

1. Implement the seam in `src/lib/calendar/types.ts`:
   ```ts
   export interface CalendarProvider {
     readonly name: string;
     fetchEvents(range: CalendarEventRange): Promise<CalendarFetchResult>;
   }
   ```
   The implementation must return normalized `CalendarProviderEvent` rows and
   MUST return error results (`PROVIDER_TIMEOUT` / `PROVIDER_RATE_LIMITED` /
   `MALFORMED_RESPONSE`) instead of empty successes on failure.
2. Add `resolveCalendarProvider(name)` in `src/server/lib/calendar/` and wire it
   into `refreshCalendarAction` + `/api/cron/calendar-sync` (both currently
   report honestly that no provider is configured).
3. Store the API key server-side only (`process.env.CALENDAR_API_KEY`) — never in
   browser-reachable code (§13). Check the provider's licensing for shared-row
   use before syncing into the SHARED calendar table.
4. Reuse `synchronizeCalendar(provider, {from, to})` unchanged: dedupe, revision
   detection, retry (2 retries on retryable errors), health bookkeeping are
   already implemented and tested.
5. Update the UI source badge (it derives from `CalendarSyncState.providers`).

## Operational setup

- **Scheduled sync**: `GET /api/cron/calendar-sync` (CRON_SECRET Bearer/`?token=`,
  recommended every 15 min). Without a configured provider the cron performs the
  approaching-event notification sweep only — no fake sync successes.
- **Manual refresh**: the calendar page's "Refresh from provider" button
  (rate-limited 6 per 10 min per user); honest failure message without a provider.
- **CSV import**: calendar page → Import & manual → template download + paste.
  All-or-nothing; provenance `csv-import:<userId>`; rate-limited 10/10min.
- **Manual events**: same tab; provenance `manual:<userId>`; rate-limited 30/10min.

## Attribution / licensing notes

Before enabling any provider for the shared calendar, verify: commercial-use
terms, attribution requirements, historical-data rights and redistribution
limits. The data model keeps `provider` + `providerEventId` + `sourceUpdatedAt`
on every row so provenance can always be shown.
