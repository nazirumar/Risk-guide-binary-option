# Live Forex Monitoring Architecture

**Phase 10 — RiskGuard Live Forex Monitoring & Risk Alerts (spec §2/§3/§12)**

## Data flow

```
MT5 Terminal → Local MT5 Agent → Secure HTTPS (Phase 6 ingest, token auth)
  → RiskGuard Backend (Phase 6 sync rows: Mt5Connection/Mt5Account/Mt5Position)
  → Monitoring Engine (cycle, Phase 10) → Alert Engine (dedupe/cooldown/escalate)
  → User Dashboard (polling) + Notifications (in-app/email/telegram)
```

The Phase 6 integration is the ONLY MT5 connector — monitoring CONSUMES its rows
(`Mt5Account`, `Mt5Position`, `Mt5Connection.lastSyncAt`) and its freshness
policy (`freshness.ts`). There is no second connector and no direct MT5
exposure: agents push to `/api/mt5/agent/handshake` + `/api/mt5/agent/sync`
(token-hash authenticated per `Mt5Connection`). MT5 passwords never enter
RiskGuard. Monitoring adds NO order placement/modification/closing anywhere.

## Monitoring engine (one cycle per enabled user)

`src/server/lib/monitoring/cycle.ts` — `runMonitoringCycleForUser(userId)`:

1. Load `MonitoringConfiguration` + effective rules (stored rows validated by
   Zod; defaults fill missing keys).
2. Per ACTIVE MT5 account: build the monitoring input (balance/equity/margin/
   freeMargin/marginLevel from MT5 rows), freshness from Phase 6, **open-risk
   from the Phase 4 engine via `evaluateMt5AccountRisk`** (never re-computed),
   the daily baseline (first cycle of a UTC day freezes it), the running equity
   peak, and the position list.
3. Run the pure monitors: account (`account-monitor.ts`), positions diff
   (`position-monitor.ts`), portfolio when enabled (`portfolio-monitor.ts`),
   news exposure from Phase 8 calendar rows (`news-monitor.ts`).
4. `planAlertActions` (pure alert engine) → persist
   creates/escalations/touches/retriggers/resolutions + MonitoringEvent rows
   (idempotent `eventKey`) + RiskAlertHistory (full audit trail).
5. Dispatch notifications with delivery bookkeeping (`notify.ts`).
6. Upsert the per-account `MonitoringSnapshot` — **the monitoring checkpoint**
   (its `updatedAt` = last successful cycle for that account; its frozen
   `positionsJson` is the next cycle's diff base).
7. Job status: every cron run is audited on `AgentRun kind="FOREX_MONITOR"`
   (started/finished/error/items) — a queued job is never assumed to have run.

## Detection → alert severity mapping

The user's per-rule severity is the BASE; detections may propose higher
(e.g. a critical threshold crossed) — the engine takes the max, never lowers.

## What monitoring is NOT

Not an execution system, not a signal service. It observes, detects, alerts and
records. Forex lots/margin/pip math never touches Binary Options stake/payout/
expiry concepts (§15) — the shared pieces are only the notification transport
and the alert lifecycle models.
