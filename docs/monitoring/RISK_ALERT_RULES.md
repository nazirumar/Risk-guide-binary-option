# Risk Alert Rules

**Phase 10 — spec §5 — user-configurable, nothing hardcoded**

## The 12 rule keys

| Rule               | Default threshold                              | Default severity | Cooldown | Fires when                                 |
| ------------------ | ---------------------------------------------- | ---------------- | -------- | ------------------------------------------ |
| `DAILY_LOSS`       | 5 % (critical 8 %) of daily baseline           | HIGH             | 30 m     | daily loss ≥ threshold                     |
| `DRAWDOWN`         | 10 % (critical 15 %) from equity peak          | HIGH             | 60 m     | drawdown ≥ threshold                       |
| `MARGIN_LEVEL`     | floor 200 % (critical 100 %)                   | HIGH             | 15 m     | margin level ≤ floor                       |
| `FREE_MARGIN`      | floor 20 % (critical 10 %) of equity           | MEDIUM           | 30 m     | free margin ≤ floor (margin in use)        |
| `EQUITY_DECLINE`   | 2 % within 15 min                              | HIGH             | 15 m     | rapid drop vs previous snapshot            |
| `FLOATING_LOSS`    | 2 % (critical 4 %) of equity per position      | MEDIUM           | 30 m     | floating loss ≥ threshold                  |
| `OPEN_RISK`        | 6 % (critical 10 %); symbol concentration 60 % | MEDIUM           | 60 m     | Phase 4 open risk / concentration          |
| `MISSING_SL`       | —                                              | MEDIUM           | 240 m    | an open position has no stop-loss          |
| `STOP_PROXIMITY`   | 20 % of stop distance consumed                 | HIGH             | 15 m     | price near stop                            |
| `NEWS_EXPOSURE`    | 30 min window                                  | MEDIUM           | 60 m     | HIGH/MEDIUM event near exposed positions   |
| `CONNECTION_STALE` | 15 min                                         | MEDIUM           | 30 m     | MT5 data older than the freshness policy   |
| `POSITION_CHANGE`  | —                                              | INFO             | 0        | opened/closed/partial/volume/SL/TP changes |

## Per-rule configuration (all user-editable, Zod-validated)

- `enabled` — disabled rules never alert (fail-closed for unknown keys too).
- `threshold` — rule-specific numbers (validated per key; e.g. negative
  percentages are rejected).
- `severity` — INFO/LOW/MEDIUM/HIGH/CRITICAL: the user decides how serious each
  rule is; detections may only RAISE it (escalation), never lower it.
- `cooldownMinutes` — suppression window for the same unresolved condition.
- `channels` — `{ inApp, email, telegram }` per rule.
- `scopeAccounts` — `null` = all accounts, or an explicit account list.
- `markets` — FOREX only (Binary Options risk logic is separate, §15).

## Escalation thresholds

Rules with `criticalPercent`/`criticalPercent`-style fields escalate an existing
alert to CRITICAL when the harder line is crossed (§7 step 4) — always
re-notified, even inside the cooldown and even when acknowledged.

## Storage

`MonitoringRule` rows (unique per user+ruleKey). Missing keys fall back to
`DEFAULT_MONITORING_RULES`; invalid stored rules fall back to their default
rather than crashing cycles.
