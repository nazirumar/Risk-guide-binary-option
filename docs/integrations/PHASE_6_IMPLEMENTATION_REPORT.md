# Phase 6 Implementation Report — MT5 Integration & Broker Data Synchronization

**Base:** `30da407` (Phase 5) · **Date:** 2026-11-24 · **Mode:** read-only integration · **Binary Options behavior preserved (full suite green).**

---

## 1. Gate execution (§1) — including an environment incident

Phases 1–5 verified at `30da407`; baseline re-run **1521/1521 on real PostgreSQL 16** before Phase 6 code. Deployment facts: Linux x86_64 cloud, no Windows → **Option A impossible**.

**Environment incident (recovered):** the sandbox had been recycled into a fresh remote clone (worktree reset to the initial commit, /tmp wiped). All five phases were recovered from the surviving git object store (`git reset --hard 30da407`) plus the delivered bundles. During redeployment a REAL blocker surfaced: the Phase 1/2 migration files were **SQLite-dialect SQL** (`DATETIME`, `PRAGMA`, `DEFAULT []`) that standard PostgreSQL builds reject. The whole chain was consolidated into ONE Prisma-generated, dialect-correct migration (`20261124150000_phase6_consolidated`, 1787 lines, phases 1–6), deployed cleanly from an empty database. The migration-existence test was updated for the consolidation (assertions preserved in meaning).

## 2. Architecture selected (§3/§23)

**Option C — hybrid local agent with outbound-HTTPS push**: `MT5 Terminal → Local Windows Agent → Secure API → RiskGuard Backend → Database → Frontend`. Chosen because the web server is Linux (MT5 cannot run there), the agent needs no inbound ports or hosted bridge, keeps MT5 credentials local (terminal-managed auth), and is the lowest-cost reliable topology. The server keeps an `Mt5Connector` abstraction (AgentIngest + Mock) for future brokers.

## 3. Modules implemented (§23)

| Layer            | Files                                                                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read-only guard  | `src/server/lib/mt5/readonly-guard.ts` (allowlist + forbidden set + typed violation)                                                                                                     |
| Normalization    | `normalize.ts` (UTC timestamps, direction/deal/entry types, decimal-safe with ranges, symbol mapping, currency, masking, log redaction, candle geometry)                                 |
| Freshness        | `freshness.ts` (LIVE/RECENT/STALE + risk gate)                                                                                                                                           |
| Reconciliation   | `reconcile.ts` (absence→STALE, deal-evidence→INACTIVE, drift report, never-delete)                                                                                                       |
| Spec gate        | `spec-validation.ts` (VALID/INCOMPLETE/REJECTED + versioned changes)                                                                                                                     |
| Connector        | `connector.ts` (interface + error taxonomy)                                                                                                                                              |
| Ingest           | `ingest.ts` (token lifecycle, payload normalization, idempotent upserts, checkpoints, sessions, audit)                                                                                   |
| Risk integration | `risk-from-mt5.ts` (Phase 4 input from broker data + provenance + stale blocking)                                                                                                        |
| Queries/actions  | `queries.ts`, `src/server/actions/mt5.ts`                                                                                                                                                |
| API              | `POST /api/mt5/agent/handshake`, `POST /api/mt5/agent/sync` (token auth, rate limit, size caps)                                                                                          |
| Frontend         | `/app/mt5` + `Mt5ConnectionCenter` (status/accounts/positions/history/sync controls/diagnostics/freshness badges)                                                                        |
| Windows agent    | `agent/mt5-agent/`: `agent.py`, `collector.py` (read-only guard), `normalize.py`, `sync_client.py` (retry/backoff), `config.py` (HTTPS-enforced), `redact.py`, `health.py`, example TOML |

## 4. Database changes (§13)

12 new tables (all CREATE, no destructive statements, inside the consolidated migration): `Mt5Connection` (tokenHash unique, symbol rules), `Mt5Account` (unique `[connectionId, mt5Login]`, optional mapping), `Mt5Position` (unique `[account, ticket]`), `Mt5Order`, `Mt5Deal` (unique `[account, dealTicket]` — the dedup key), `Mt5SymbolSpec` + `Mt5SpecRevision` (version history), `Mt5Quote`, `Mt5Candle` (unique `[connection, symbol, tf, time]`), `Mt5SyncSession`, `Mt5SyncCheckpoint` (unique `[connection, kind, scope]`), `Mt5AuditLog`.

## 5. Sync architecture (§11)

Initial (full pull, history bounded by config) → incremental (deal checkpoint + per-symbol candles) → scheduled (agent interval, default 60s; no server polling) → manual ("Sync now" flag picked up at next handshake) → event-driven: evaluated, deferred (MT5 Python has no reliable streaming; polling with checkpoints chosen — documented). Overlap prevention + idempotency tested.

## 6. Security controls (§18)

Capability allowlist enforced twice (server + agent collector, unit-proven); token = SHA-256 hash only, shown once, rotatable/revocable; HTTPS enforced agent-side; per-connection rate limiting (60/min → 429); audit log for handshake/sync/rotations/denials; login masking + log redaction; cross-user isolation tested (read/map/rotate/revoke/delete/sync all denied); no MT5 passwords ever stored or transmitted.

## 7. Test commands and exact results (§19/§21)

| Command                                                | Result                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `npx vitest run tests/mt5`                             | **2 files, 42 passed / 0 failed** (26 pure + 16 DB integration on real PG16) |
| `python -m pytest test_agent.py` (agent/, MT5 stubbed) | **14 passed / 0 failed**                                                     |
| `npm test` (FULL suite, real PostgreSQL 16)            | **80 files, 1563 passed / 0 failed — exit 0** (1521 prior + 42 new)          |
| `npx tsc --noEmit`                                     | exit 0                                                                       |
| `npx eslint .`                                         | 0 errors / 1 pre-existing warning                                            |
| `npm run build`                                        | exit 0                                                                       |
| `npx prisma migrate deploy` (fresh DB)                 | consolidated chain applied, exit 0                                           |

**Mocked vs real MT5:** all connector tests run against the stub module (CI-safe); **real-terminal tests were NOT RUN — no MT5 terminal exists in this environment** (explicitly marked per §19).

## 8. Binary Options regression (§19)

Full suite 1563/1563 includes every Binary journal/analytics/risk/ownership test unchanged; no Binary file modified.

## 9. Acceptance criteria (§22)

1 ✅ read-only connection (agent + token API) · 2 ✅ account import · 3 ✅ live positions (hedging/netting/drift/absent-SL) · 4 ✅ historical deals (incremental + partial exits) · 5 ✅ duplicates prevented (unique keys, tested) · 6 ✅ broker-aware specs (mapping/versioning/validation gate) · 7 ✅ market data (quotes/OHLC 8 timeframes, dedup) · 8 ✅ checkpoints + recovery (tested) · 9 ✅ freshness visible everywhere · 10 ✅ risk engine uses synced data with staleness blocking (tested) · 11 ✅ ownership/auth secure (tested) · 12 ✅ no order-execution exposure (allowlist, tested) · 13 ✅ regression green · 14 ✅ 9 docs · 15 ✅ production build.

**PHASE 6: COMPLETE.** Real-terminal verification remains the one environment-dependent follow-up (requires a Windows machine with MT5). **Phase 7 NOT started — awaiting instruction.**
