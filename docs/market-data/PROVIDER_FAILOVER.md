# Provider Failover

**Phase 16 — spec §13** (`decideFailover` in routing.ts)

Configurable policies: PRIMARY_ONLY · PRIMARY_WITH_FALLBACK · AUTOMATIC ·
USER_SELECTED · HISTORICAL_PRIORITY. Switching happens ONLY when ALL of:
primary unusable → candidate connected → supports the SYMBOL and TIMEFRAME
(capability check, §13.2-4) → candidate data not stale (§13.5). The decision
records reasons + evidence (§13.8) and REFUSES unsafe switches
("refuse unsafe switch — no secondary meets capability/freshness
requirements", tested). PRIMARY_ONLY/USER_SELECTED never switch
automatically. Price divergence is checked by the service AFTER candidate
selection (§14) — flagged divergence prevents silent feed mixing. Recovery:
when the primary returns, the store is reconciled by the worker mirror
(idempotent upserts re-fill from the authoritative provider).
