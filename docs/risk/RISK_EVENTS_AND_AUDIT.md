# Risk Events & Audit History

**Phase 4 · Models: `ForexRiskEvent`, `AccountEquitySnapshot`, `AuditLog` (existing) · Orchestration: `persistRiskEvent` / `recordEquitySnapshot` / `saveForexRiskProfile`**

---

## 1. What is recorded (§13)

One `ForexRiskEvent` row per evaluation that fired **at least one rule** (clean ALLOWs are not audited — noise control):

| Column                                 | Content                                                                                                                                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `userId`, `tradingAccountId`, `market` | Ownership context (`market` = "FOREX" in Phase 4; the column exists so future markets can share the table)                                                                                                      |
| `category`                             | §13 category derived from the rule code (see table below)                                                                                                                                                       |
| `ruleCode`                             | First BLOCK rule, else first WARN rule                                                                                                                                                                          |
| `severity`                             | INFO…CRITICAL (worst fired rule)                                                                                                                                                                                |
| `decision`                             | ALLOW \| ALLOW_WITH_WARNING \| BLOCK                                                                                                                                                                            |
| `reasonCodes`                          | All fired codes (`String[]`)                                                                                                                                                                                    |
| `details` (Json)                       | Per-rule calculation values (proposed/permitted/excess risk, utilization, drawdown peaks, coefficients…) + `assumptions` + the full remaining-risk budget. Money values are strings — Decimal-safe round-trips. |
| `configVersion`                        | `ForexRiskProfile.version` at evaluation time                                                                                                                                                                   |
| `proposedTradeId`                      | Optional proposal reference (no FK — rejected proposals have no Trade row)                                                                                                                                      |
| `createdAt`                            | Indexed                                                                                                                                                                                                         |

### Event categories

| Rule code(s)                                                                              | Category                   |
| ----------------------------------------------------------------------------------------- | -------------------------- |
| TRADE_RISK_EXCEEDS_LIMIT / TRADE_RISK_INVALID / TRADE_SIZE_LIMIT / MIN_STOP_LOSS_DISTANCE | `TRADE_RISK_EXCEEDED`      |
| DAILY_LOSS_LIMIT / DAILY_LOSS_AMOUNT_LIMIT / DAILY_PROFIT_TARGET_REACHED                  | `DAILY_LOSS_LIMIT_REACHED` |
| DAILY/WEEKLY/MONTHLY/MAX_DRAWDOWN_LIMIT                                                   | `DRAWDOWN_LIMIT_REACHED`   |
| OPEN_RISK_LIMIT_EXCEEDED / MAX_OPEN_POSITIONS_EXCEEDED / AGGREGATE_EXPOSURE_EXCEEDED      | `OPEN_RISK_LIMIT_REACHED`  |
| MARGIN_*                                                                                  | `MARGIN_LIMIT_WARNING`     |
| TRADE_RISK_MISSING_STOP_LOSS                                                              | `MISSING_STOP_LOSS`        |
| CURRENCY_CONCENTRATION                                                                    | `CURRENCY_CONCENTRATION`   |
| CORRELATION_CONCENTRATION                                                                 | `CORRELATION_WARNING`      |
| MAX_CONSECUTIVE_LOSSES / LOSS_STREAK                                                      | `LOSS_STREAK`              |
| MAX_TRADES_PER_DAY / COOLDOWN_ACTIVE / ACTIVE_LOCKOUT                                     | `TRADE_FREQUENCY_LIMIT`    |

## 2. Security & isolation (§13/§15)

- Every event is written with the **server-verified** `userId`; the account lookup is ownership-scoped (`findFirst({ id, userId })`) — a foreign account id produces `ACCOUNT_NOT_FOUND` and **no** event.
- Reading: the dashboard queries are `where: { tradingAccountId, userId }`; API/queries never accept a client-supplied user id.
- Indexes: `(userId, createdAt)`, `(tradingAccountId, createdAt)`, `(tradingAccountId, ruleCode, createdAt)`.
- No sensitive data (no credentials, no personal data beyond ids) is stored.

## 3. Equity snapshots (drawdown series)

`AccountEquitySnapshot` rows (equity, balance, source, `recordedAt`) are written by evaluations (`RISK_EVALUATION`) and the risk center. A 60-second value-identical dedupe guards against noise. Drawdown peaks come exclusively from this series — historical equity is never reconstructed from trade rows.

## 4. Configuration audit trail

`saveForexRiskProfile` → ownership check → Zod parse (`parseForexRiskProfile`; invalid thresholds rejected with field-level messages) → upsert with **version++** → `AuditLog` row (`FOREX_RISK_PROFILE_UPDATE`, entity + id + full config in `meta`). Every subsequent event stamps the config version, so any historical decision can be traced to the exact rule set that produced it.
