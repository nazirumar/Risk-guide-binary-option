# News-Risk Rules

**Phase 8 — spec §7/§8**

## The pure engine (`src/lib/calendar/news-risk.ts`)

`evaluateNewsRisk(input)` → structured decision. Inputs: evaluation instant,
mapped currencies, calendar events, the user's `NewsRiskConfig`, calendar status.

### Outcomes

| Outcome              | When                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOW`              | No relevant event inside any configured window (or news evaluation disabled — disclosed with `NEWS_DISABLED`)                                               |
| `ALLOW_WITH_WARNING` | Event inside a WARN-mode blackout, inside the 60-min approach horizon, or 2h recent-release horizon                                                         |
| `BLOCK`              | Event inside an active blackout window whose per-impact mode is `BLOCK`                                                                                     |
| `INSUFFICIENT_DATA`  | News validation mandatory (`requireCalendarData`) but the calendar was never synced or is older than `dataMaxAgeHours` — **deliberately NOT an ALLOW** (§7) |

### Relevance chain

1. Currency mapping (§6) — events for the instrument's currencies.
2. User watch list — `watchCurrencies` narrows further (empty = all mapped).
3. Disabled categories — e.g. turn off `CENTRAL_BANK_SPEECH`.
4. `CANCELLED` events carry no release risk.

### Config (`NewsRiskConfig`, Zod-validated, per user)

- `windows` per impact: `{beforeMin, afterMin}` — **defaults are the spec's
  EXAMPLES** (high 15/30, medium 10/15, low 0/0), never universal rules.
- `blackoutModes` per impact: `OFF` / `WARN` / `BLOCK`.
- `watchCurrencies`, `disabledCategories`.
- `requireCalendarData` (default true) + `dataMaxAgeHours` (default 48h).
- `riskEngineMode`: `OFF` / `WARN` / `BLOCK` — how the Phase 4 engine treats
  news results for new trades (§8).
- `notifications` (§11): enabled, minImpact, minutesBefore, currencies, quiet hours.

Every decision discloses: reasons (with code, event, timestamps, minutes-delta),
relevant events, blackout status, severity, recommended action, evaluation
timestamp, data freshness, and the config snapshot it ran under.

## Reason codes

`NEWS_DISABLED`, `NEWS_NO_RELEVANT_EVENTS`, `NEWS_CALENDAR_UNAVAILABLE`,
`NEWS_CALENDAR_STALE`, `NEWS_BLACKOUT_BEFORE`, `NEWS_BLACKOUT_AFTER`,
`NEWS_EVENT_APPROACHING`, `NEWS_EVENT_RECENTLY_RELEASED`.

## Risk-engine integration (§8)

`evaluateNewsRuleForProposal` (server) folds the news result into
`evaluateForexTradeRisk` as one more rule — the engine stays authoritative and
can never be bypassed:

- `riskEngineMode OFF` → the news rule is not evaluated at all.
- `WARN` → `NEWS_BLACKOUT` fires with action WARN (`ALLOW_WITH_WARNING`).
- `BLOCK` → action BLOCK (trade blocked) — the forex profile's
  `ruleOverrides.NEWS_BLACKOUT` can harden a WARN to BLOCK or disable the rule.
- `INSUFFICIENT_DATA` → `NEWS_CALENDAR_UNAVAILABLE` WARN ("SYNC_CALENDAR"
  recommended action) — never a silent ALLOW.
- Binary Options risk logic is untouched; correlation/other forex rules unaffected.

Recommended actions map: `NEWS_BLACKOUT → POSTPONE_ENTRY`,
`NEWS_CALENDAR_UNAVAILABLE → SYNC_CALENDAR` (added to the shared `ACTION_BY_CODE`).

## Planner integration (§9)

At plan save, the server evaluates news risk AT THE PLANNED ENTRY TIME and stores
the full snapshot (`newsRiskSnapshot` + `newsEvaluatedAt`). The workspace shows a
live preview (next relevant event, impact, currency, time-to-release, blackout
status, decision); the plan detail shows the frozen snapshot. If the event is
revised later, the revision lives on the event and the snapshot keeps the
original values (covered by an integration test).
