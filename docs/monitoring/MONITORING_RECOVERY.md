# Monitoring Recovery

**Phase 10 — spec §12 — reliability, idempotency, recovery**

## Job tracking

Every cron run writes an `AgentRun kind="FOREX_MONITOR"` row (status RUNNING →
SUCCEEDED/PARTIAL, `finishedAt`, `error`, item counts). The dashboard shows the
last cycle's status, start time and error — **a queued job is never assumed to
have run**; the last SUCCESSFUL cycle is visible from the per-account snapshot
`updatedAt` (the monitoring checkpoint).

## Idempotency & duplicate protection

- `MonitoringEvent.eventKey = dedupeKey:eventMinute` — duplicate agent pushes or
  repeated cycles cannot double-record the same event (tested).
- `planAlertActions` works on unresolved alerts per dedupeKey — re-running a
  cycle for unchanged data produces touches, not new alerts (tested).
- Same-cycle duplicate detections (account + position monitors reporting the
  same staleness key) collapse to the most severe observation (tested).

## Failure behavior

- Per-user cycle errors are caught and returned per user; one failing user does
  not abort the run (cron marks the run PARTIAL with the error recorded).
- Provider failure (FX rates, Phase 4 evaluation) leaves the value `null` —
  never fabricated, never turned into a green status (§12: if monitoring data is
  unavailable, the status is not healthy).
- Notification failures are recorded (FAILED + reason) without breaking the
  alert pipeline.

## Restart recovery

The cycle is stateless except for the persisted snapshots: after a restart it
reads `MonitoringSnapshot.positionsJson` (the last diff base), the daily
baseline and the equity peak from the DB and continues seamlessly. A missed day
simply re-freezes the baseline at the next cycle.

## Stale-data detection

Phase 6 freshness (`evaluateFreshness`) drives `freshness`/`isStale` on every
snapshot; the dashboard shows explicit STALE badges and the DATA_QUALITY/
CONNECTION alerts fire via the `CONNECTION_STALE` rule (default 15 min).

## Retention (§13)

The cron sweep prunes RESOLVED alerts and monitoring events older than the
user's `retentionDays` (default 90, min 7). OPEN/ACKNOWLEDGED alerts are never
pruned. Pruning runs AFTER cycles in the same cron request and is exercised by
tests.
