# Economic Event Data Model

**Phase 8 — spec §4**

## Model (`EconomicEvent` in prisma/schema.prisma — strictly additive)

| Field                                             | Type           | Notes                                                                                                                                                |
| ------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                              | cuid           | Internal identifier                                                                                                                                  |
| `provider`                                        | string         | `"CSV"` \| `"MANUAL"` \| `"MOCK"` \| future HTTP provider id                                                                                         |
| `providerEventId`                                 | string         | Provider id, or a deterministic SHA-256-based key (`name\|currency\|scheduledAt`) for CSV/manual rows — makes re-imports idempotent                  |
| `eventName` / `country` / `currency`              | string         | `currency` is the 3-letter ISO code the event is relevant for                                                                                        |
| `category`                                        | string?        | `INTEREST_RATE` \| `CPI` \| `EMPLOYMENT` \| `GDP` \| `PMI` \| `RETAIL_SALES` \| `CLAIMS` \| `CENTRAL_BANK_SPEECH` \| `MONETARY_POLICY` \| `OTHER`    |
| `scheduledAt`                                     | DateTime       | **Stored in UTC**; converted for display with `Intl.DateTimeFormat` (browser locale/timezone — DST handled by the platform, never by manual offsets) |
| `impact`                                          | enum           | `LOW` \| `MEDIUM` \| `HIGH` \| `UNKNOWN`                                                                                                             |
| `previousValue` / `forecastValue` / `actualValue` | Decimal(24,8)? | Numeric strings **without interpretation** — units differ per indicator and no engine math touches them                                              |
| `unit`                                            | string?        | Displayed verbatim (`%`, `K`, `bn`, …) — never normalized                                                                                            |
| `status`                                          | enum           | `SCHEDULED` \| `UPCOMING` \| `RELEASED` \| `DELAYED` \| `CANCELLED` \| `REVISED` \| `UNKNOWN`                                                        |
| `affectedInstruments`                             | string[]       | Optional explicit list supplied by the source/import                                                                                                 |
| `description`                                     | string?        | Free text                                                                                                                                            |
| `importedBy`                                      | string?        | Provenance userId for CSV/MANUAL rows                                                                                                                |
| `sourceUpdatedAt`                                 | DateTime?      | Provider's own last-update stamp when supplied                                                                                                       |

Unique `(provider, providerEventId)` = dedupe key. Indexes on `scheduledAt`,
`(currency, scheduledAt)` and `(impact, scheduledAt)` keep calendar windows fast.

## Revisions (`EconomicEventRevision` — §12, append-only)

One row per changed field: `field` (`SCHEDULED_AT` \| `PREVIOUS` \| `FORECAST` \| `ACTUAL` \| `IMPACT` \| `STATUS` \| `CREATED`), `oldValue`, `newValue`, `source`
(`sync:<provider>` \| `csv-import:<userId>` \| `manual:<userId>`), timestamp.
Numeric comparisons are VALUE-based (Decimal equality) — a formatting-only delta
(`4` vs `4.0`) is never recorded as a revision. Values used by saved trade plans
are snapshotted on the PLAN — revisions never rewrite history.

## Sync health (`CalendarSyncState`)

Per provider: `lastSuccessAt`, `lastAttemptAt`, `lastErrorAt`, `lastError`,
`eventsImported`, `requestsToday`. The UI derives `OK` / `ERROR` / `NEVER_SYNCED`
health from these.

## Parsing rules (CSV/manual — §4)

- Timestamps MUST carry an explicit UTC offset (`Z` or `±HH:MM`); naive datetimes
  are rejected (DST safety). `2026-07-15T08:00:00-04:00` → `12:00Z`,
  `2026-12-15T08:00:00-05:00` → `13:00Z` — verified by tests.
- Numeric values must be plain decimals (`[+-]?\d+(\.\d+)?`); anything else
  (`185K`, `~3%`) is a row error. The unit column carries the qualifier.
- Impact/status validated against the enums (case-insensitive).
- Import is all-or-nothing: any invalid row rejects the WHOLE import with
  per-line error messages, so verified and broken data never mix.
