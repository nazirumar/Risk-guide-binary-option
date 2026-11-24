# MT5 History Import

**Phase 6 · §8 — deals, entries/exits, dedup, incremental checkpoints**

---

## 1. What is imported

Every historical deal becomes an `Mt5Deal` row (INSERT-only — history is immutable):

| Field                                     | MT5 source                                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Deal ticket (dedup key)                   | `ticket` — unique per `(mt5AccountId, dealTicket)`                                              |
| Order ticket / position id                | `order` / `position_id` — the position id links entry↔exits                                     |
| Symbol (raw + normalized)                 | `symbol`                                                                                        |
| Deal type                                 | `DEAL_TYPE_*` codes → BUY/SELL/BALANCE/CREDIT/CHARGE/CORRECTION/BONUS/COMMISSION/INTEREST/TAX/… |
| Entry type                                | `DEAL_ENTRY_IN/OUT/INOUT/OUT_BY` — **partial exits are separate OUT deals, never merged**       |
| Volume / price                            | decimal-safe                                                                                    |
| Realized profit / commission / swap / fee | `profit` / `commission` / `swap` / `fee`                                                        |
| Executed time                             | `time` → **UTC** (`executedAt`); broker wall time preserved in `brokerTimeRaw` for audit        |
| Broker comment                            | `comment` (verbatim)                                                                            |

## 2. Duplicate prevention (§8)

The dedup key is **broker/account/deal identity**: unique constraint `(mt5AccountId, dealTicket)`. A repeated push (same full snapshot, overlapping ranges, agent retry after a timeout) skips existing deals (`dealsSkipped`) and imports only new ones — integration-tested: identical sync twice → 2 imports, then 0 imports / 2 skips.

Deal ordering is enforced at insert time (sorted by `executedAt`) so ordering can never be corrupted by out-of-order pushes.

## 3. Incremental synchronization (§11)

- The agent pushes deals **from a checkpoint** (`last_deal_time_sec` = last pushed deal time; first run = `history_days` back from today).
- The server records the watermark on `Mt5Account` (`lastDealTime`, `lastDealTicket`) and a durable `Mt5SyncCheckpoint` row (`kind=DEALS`, `scopeKey=accountId`, payload `{lastDealTimeSec, lastDealTicket}`).
- After an agent restart or a failed push, the next successful push resumes from the last checkpoint — **checkpoint recovery** is tested (checkpoint row holds the exact last imported deal).
- A user-triggered "Sync now" flips `syncNowRequested`; the agent's next handshake sees it and performs a FULL history pull (bounded by the terminal), then the flag clears.

## 4. Journal metadata is sacred (§8)

Sync writes ONLY broker facts. It **never** touches:

- manually written journal notes (`Trade.setupNotes`),
- strategy classifications / setup types / tags,
- reviews, quality scores, lessons learned,
- screenshots and attachments,
- partial-close execution history created through the Phase 5 journal.

Broker facts and user metadata live in different tables and different lifecycles; deleting a connection removes broker imports but never journal trades (cascade scope documented + tested).

## 5. Limitations

- Balance-type deals (deposits, bonuses, corrections) are imported as facts; they do not create RiskGuard `Transaction` rows (mapping is a user decision, future work).
- History depth is bounded by what the broker terminal exposes (the terminal's own history limits apply).
