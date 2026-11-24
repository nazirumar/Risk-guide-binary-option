# MT5 Sync Recovery, Freshness & Error Handling

**Phase 6 · §11/§13/§16/§17 — checkpoints, staleness, retries, taxonomy**

---

## 1. Sync sessions (§11)

Every push creates an `Mt5SyncSession` (`INITIAL`/`INCREMENTAL`/`MANUAL`/`SCHEDULED`, `RUNNING` → `SUCCESS`/`PARTIAL`/`FAILED`, with stats + duration). **Overlapping runs for one connection are impossible** (RUNNING check → `409 SYNC_BUSY`; the agent treats 409 as a no-op skip). Idempotency: repeated pushes import nothing twice (unique keys per entity).

**PARTIAL** = the push applied but some items were skipped (malformed positions/candles/quotes, rejected specs) — warnings surface on the connection + session, data quality stays visible.

## 2. Checkpoints (§11/§17)

`Mt5SyncCheckpoint` (`DEALS`, per account) stores `{lastDealTimeSec, lastDealTicket}`; the account row mirrors it. After a crash/failed push, the next successful push resumes from the checkpoint — no repeated account history, no gaps below the watermark. Tested.

## 3. Freshness & staleness (§15/§16)

`evaluateFreshness` (pure): **LIVE** ≤ 60s, **RECENT** ≤ 15 min, **STALE** beyond (badges on every UI section; age disclosed, e.g. "STALE · 2h 3m ago").

**The risk gate (§16 — no false approvals):** `evaluateMt5AccountRisk` refuses to run when the account's data is stale — `runnable=false`, `staleData=true`, `openRisk=null`, and an explicit warning ("stale broker data must never be treated as live"). Every evaluation carries `source: "MT5_SYNC"` and its `freshness` label, so the Risk Center can show WHICH data a decision used. Integration-tested: a 2-hour-old snapshot blocks the evaluation; a fresh one runs it.

Additional exclusions are always explicit: STALE positions, positions without a valid broker spec (`never guessed`), non-active accounts.

## 4. Error taxonomy (§17) — actionable, categorized

| Code                    | Meaning                              | Agent behavior                                |
| ----------------------- | ------------------------------------ | --------------------------------------------- |
| TERMINAL_NOT_INSTALLED  | MetaTrader5 package/terminal missing | stop with install instructions                |
| TERMINAL_NOT_RUNNING    | terminal closed/not initialized      | retryable; backoff                            |
| TERMINAL_NOT_AUTHORIZED | login failed                         | config guidance; no blind retry loop          |
| HISTORY_UNAVAILABLE     | history request failed               | retryable; next cycle resumes from checkpoint |
| RATE_LIMITED (429)      | push too frequent                    | backoff, treat as cycle failure               |
| SYNC_BUSY (409)         | server already syncing               | skip this cycle (idempotent)                  |
| 401/403                 | token invalid/revoked                | NO retry — rotate the token (UI)              |

Server-side: malformed items are skipped with per-item warnings (sync continues, PARTIAL); payload > 12 MB → 413; invalid JSON → 400; all denials audited.

**Retry policy:** agent exponential backoff 5s → 300s cap (never a tight loop that overloads MT5 or the server); server rate limit 60 pushes/min/connection.

## 5. What sync never does on failure

- It never deletes journal records because a snapshot missed them (see `MT5_POSITION_SYNC.md` §3).
- It never marks a position closed without OUT/INOUT deal evidence.
- It never overwrites a valid symbol spec with malformed data.
- It never treats stale data as live anywhere in the UI or risk engine.
