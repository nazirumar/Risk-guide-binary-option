# Alert Lifecycle

**Phase 10 — spec §6/§7/§11 — deduplication, cooldowns, escalation, resolution**

## Alert record (`RiskAlert`)

Unique id, user, account, position reference, category, severity (INFO→
CRITICAL), title, description, triggered rule key, observed value, configured
threshold, data source (MT5_SYNC/CALENDAR/PORTFOLIO/SYSTEM), detection +
event timestamps, acknowledgement status, resolution status, escalation level,
stable `dedupeKey` (condition identity: `RULE:account[:ticket|event][:scope]`),
and `lastSeenAt` (re-trigger tracking).

## The engine's six actions (`planAlertActions` — pure, deterministic)

| Situation                             | Action                               | Notification?                              | History       |
| ------------------------------------- | ------------------------------------ | ------------------------------------------ | ------------- |
| New condition (no unresolved episode) | **CREATE**                           | yes                                        | CREATED       |
| Same condition, higher severity       | **ESCALATE** (level +1)              | yes — even in cooldown, even acknowledged  | ESCALATED     |
| Same condition inside cooldown        | **TOUCH** (`lastSeenAt`/`updatedAt`) | no                                         | STILL_PRESENT |
| Same condition beyond cooldown        | **RETRIGGER**                        | yes — unless acknowledged AND non-critical | RETRIGGERED   |
| Condition absent from this cycle      | **RESOLVE** (auto, with note)        | no                                         | RESOLVED      |
| Condition returns after resolution    | new **CREATE** (fresh episode)       | yes                                        | (new) CREATED |

## The margin-level example (§7)

1. Margin level falls below 200 % → alert CREATED (HIGH), notified.
2. Every 15-second cycle while the level stays low → TOUCH (suppressed during
   the 15-minute cooldown), STILL_PRESENT recorded.
3. Level falls below 100 % → ESCALATED to CRITICAL, re-notified immediately.
4. Level recovers above the floor → RESOLVED ("condition no longer present").
5. It breaches again hours later → a NEW alert is created (fresh episode).

## Guarantees

- **No spam**: one row per condition episode; repeats are touches/retriggers.
- **No silent criticals**: escalation always notifies; acknowledged alerts still
  re-notify on CRITICAL retriggers; every repeat is audited on
  `RiskAlertHistory` even when not notified.
- **Acknowledge ≠ resolve** (§11): acknowledging sets `ACKNOWLEDGED` +
  `acknowledgedAt`; the underlying condition keeps being tracked and only the
  user (or the condition actually clearing) resolves it.
- **Complete audit trail**: CREATED/ESCALATED/ACKNOWLEDGED/RESOLVED/RETRIGGERED/
  STILL_PRESENT/NOTIFIED/NOTIFICATION_FAILED rows with timestamps and details.
