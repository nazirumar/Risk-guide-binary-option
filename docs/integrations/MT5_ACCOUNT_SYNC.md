# MT5 Account Sync

**Phase 6 · §6 — account import, mapping, identity**

---

## 1. What is imported

Per push, `ingestAgentSync` upserts the account snapshot by the unique key `(connectionId, mt5Login)` — duplicate account creation is structurally impossible:

| Field                                   | Source (MT5 `account_info`)                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| Broker name                             | `company`                                                                                 |
| Account number                          | `login` (stored as text; **masked to last 3 digits** in UI/logs)                          |
| Currency                                | `currency` (strict 3-letter normalization; invalid → snapshot skipped with a warning)     |
| Balance / Equity / Margin / Free margin | decimal-safe strings, DECIMAL(18,2)                                                       |
| Margin level                            | `margin_level` (null when 0/absent)                                                       |
| Leverage                                | `leverage`                                                                                |
| Trade mode                              | `trade_mode` code                                                                         |
| Server                                  | `server`                                                                                  |
| Account status                          | derived (ACTIVE by default; agent-reported terminal state attaches in the connection row) |

Multiple MT5 accounts are supported: one agent can push several accounts (per-broker logins), each becoming its own `Mt5Account` row under the same connection.

## 2. Account identity (§6)

Identity = `(connectionId, mt5Login)` — never a display name. The connection token binds the agent; the login binds the account. Renaming the connection in the UI changes nothing.

## 3. Mapping to RiskGuard accounts

The user MAY map an imported MT5 account to one of their FOREX-market RiskGuard accounts (`mapMt5AccountAction`):

- the target must be owned by the user, FOREX market, not archived;
- **currency must match** the MT5 account currency — a USD MT5 account cannot be mapped to a EUR RiskGuard account (no silent currency mixing, consistent with §14/§15 principles);
- mapping is reversible (unmap restores null); `isMapped` tracks the state for dashboards.

## 4. What account sync does NOT do

- It does not modify RiskGuard TradingAccount balances (imported broker balances live on `Mt5Account` only; the journal keeps its own accounting).
- It does not create RiskGuard accounts automatically — mapping is a user decision.
- It does not treat margin/equity as live for risk purposes when data is stale (see `MT5_SYNC_RECOVERY.md` freshness gating).
