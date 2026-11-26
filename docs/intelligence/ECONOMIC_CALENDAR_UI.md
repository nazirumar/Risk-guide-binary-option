# Economic Calendar UI

**Phase 8 — spec §5**

## Route

`/app/forex-calendar` (nav entry "Economic Calendar", `CalendarClock` icon). The
spec suggested `/forex/calendar`; the page follows the established
`/app/forex-*` shell/routing/auth conventions — same decision as the Phase 7
planner.

## Source & freshness banner (always visible)

- **Data source badge**: `MOCK (test fixture — NEVER live data)` /
  `CSV import + manual entries` / `Manual entries only` / provider name — derived
  from `CalendarSyncState`, never claimed live (§3/§5).
- Freshness text: "calendar data present" vs "last synchronization FAILED — data
  may be stale" vs "no synchronization yet — manual/CSV data only" (stale data is
  displayed as stale, §5).
- Stored-event count, "Refresh from provider" (honest failure without a
  provider), "Check sync status".

## Calendar tab

- **Views**: Today, Tomorrow, This week, Upcoming (next 30d), History (last 30d),
  Custom date range.
- **Filters**: currency (text), impact, event status, event category — debounced
  re-fetch through `GET /api/forex/calendar/events` (server-validated, 60-day cap,
  200/page).
- **Day-grouped rows**: flag emoji for common currencies, impact badge
  (HIGH red / MEDIUM amber / LOW muted), event name, local release time
  (`Intl.DateTimeFormat` — DST-safe), status coloring (`REVISED` violet,
  `DELAYED` amber, `CANCELLED` red + strikethrough, `RELEASED` green), and
  previous / forecast / **actual** columns.
- **Expandable detail**: source, last-updated time, description + the full
  revision history (field, old → new, source, time) via
  `GET /api/forex/calendar/events/[id]`.

## Import & manual tab (§3)

- CSV textarea + downloadable template; import is all-or-nothing with per-line
  error reporting; rows carry the "CSV import" source label.
- Manual event form (name, country, currency, ISO timestamp with explicit offset,
  impact, status, values, unit, category, description) — labeled "MANUAL".

## News-risk settings tab (§7/§11 — personal)

- Master enable switch.
- Per-impact windows (before/after minutes) and blackout modes (OFF/WARN/BLOCK).
- Watch currencies, disabled categories (chip toggles).
- Mandatory-validation toggle (missing/stale calendar → INSUFFICIENT_DATA, never
  a silent ALLOW) + staleness limit (hours).
- Risk-engine integration mode (OFF/WARN/BLOCK).
- Approaching-event notifications: enable, min impact, minutes before, currency
  filter, quiet hours (UTC) — honored by the cron sweep.

## Planner integration (§9)

The Phase 7 workspace gains a "News risk at planned entry" card: mapped currencies

- rationale, decision badge, reasons with time-to-release, the relevant events,
  data freshness, and the disclosure "Decision support only — the calendar never
  predicts market direction." Plan detail shows the FROZEN snapshot taken at save
  time (`newsRiskSnapshot`), which later event revisions never rewrite.
