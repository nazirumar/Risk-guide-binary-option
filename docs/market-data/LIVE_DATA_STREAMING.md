# Live Data Streaming

**Phase 16 — spec §9**

- **Deriv** supports `TICK_STREAM` (verified WebSocket in Phase 26); the
  worker uses it for current conditions. MT5 quotes (bid/ask/spread +
  provider timestamp) come from the Phase 6 agent tables (`Mt5Quote`).
- The WEB path never opens provider sockets (repo rule): it serves quotes
  from the persisted store/cache with explicit freshness metadata.
- **No simulated ticks, ever** (§9): when no live feed is connected the UI
  shows `DISCONNECTED` / `UNKNOWN` freshness — never fake activity. Every
  envelope carries `stalenessWarning` when data is stale/cached, and
  `isUsableForRisk()` lets risk-sensitive consumers reject it (§12).
- Provider-compliant polling (for REST providers) is configurable per
  registry row (`pollingMs`, bounded ≥5s) and rate-limit aware.
