# MT5 Integration Architecture

**Phase 6 · Decision, components and data flow (§3/§4/§14)**

---

## 1. Deployment facts that drove the decision

- RiskGuard runs as a **Linux x86_64 cloud deployment** (Next.js standalone + PostgreSQL); no Windows, no desktop session, no wine layer.
- The MetaTrader 5 terminal exists only for **Windows** (and unsupported macOS builds). It cannot run on the web server.
- Therefore **Option A (local MT5 bridge on the server) is architecturally impossible** and was rejected outright — the spec forbids forcing MT5 into an environment where the terminal cannot operate.

## 2. Selected architecture — Option C, hybrid local agent (outbound push)

```
MT5 Terminal (Windows, user's PC)
      │  local IPC (official MetaTrader5 Python package, terminal-managed auth)
      ▼
Local Windows Agent (agent/mt5-agent/, Python 3.11+, ~6 modules, no inbound ports)
      │  OUTBOUND HTTPS (bearer connection token) — agent initiates every connection
      ▼
RiskGuard API  POST /api/mt5/agent/handshake + /api/mt5/agent/sync
      │  token auth → per-connection rate limit → full server-side re-validation
      ▼
Ingest orchestrator (src/server/lib/mt5/ingest.ts) — idempotent, transactional
      ▼
PostgreSQL (12 MT5 tables) → Risk engine (Phase 4) + dashboards (/app/mt5)
```

Why this over Option B (remote bridge to a Windows box): the agent pattern needs **no separately hosted bridge service**, no inbound firewall ports anywhere, works behind home NAT, and the user's own machine is the only component that touches the broker. Cost is lowest (one small Python script) and the failure domain is local.

## 3. Server-side connector abstraction (§4)

`src/server/lib/mt5/connector.ts` defines `Mt5Connector` (detectTerminal / pullAccount / pullPositions / pullOrders / pullSymbols / pullDeals / pullQuotes / pullCandles / disconnect) with:

- **`AgentIngestConnector`** (production): the "pull" is satisfied by agent pushes persisted as snapshots — the orchestrator is the connector's read surface.
- **`MockMt5Connector`** (CI): the same interface over fixture data; connector tests run without a terminal.

A future broker (cTrader, MT4 via bridge) implements the same interface — expansion is additive (§2 "future broker expansion").

## 4. Connector responsibilities

| Responsibility                          | Implementation                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Terminal detection                      | agent `initialize` + `terminal_info`; server sees the snapshot in the handshake                             |
| Connection status                       | `Mt5Connection.status`: PENDING → CONNECTED → ERROR/DISCONNECTED/REVOKED                                    |
| Last successful sync / error / duration | `lastSyncAt`, `lastSyncError`, `lastSyncDurationMs`                                                         |
| Retry policy                            | agent: exponential backoff (5s → 300s cap) on transient failures; 401/403 never retried (rotate the token)  |
| Timeout handling                        | agent HTTP timeout 30s; server payload cap 12 MB                                                            |
| Graceful shutdown                       | SIGINT/SIGTERM finish the current cycle, disconnect the terminal cleanly                                    |
| Health checks                           | agent optional `/health` on **127.0.0.1 only**; server session log (`Mt5SyncSession`)                       |
| No concurrent corruption                | one collector instance per agent; server rejects overlapping runs per connection (409 + `Mt5SyncBusyError`) |

## 5. Real-terminal tests status

CI runs with the stub module (`conftest.py`); **no real MT5 terminal was available in this environment** — real-terminal tests are marked `real_mt5` and explicitly NOT RUN (§19 requirement to mark them).
