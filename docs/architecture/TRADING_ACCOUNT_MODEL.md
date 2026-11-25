# Trading Account Model (multi-market)

**Status:** implemented in Phase 2 · **Tests:** `tests/multi-market/forex-trade-action.test.ts`, `tests/multi-market/market-registry.test.ts`

## What changed (additive only)

`TradingAccount` gained five nullable columns — no existing column was touched, no row reinterpreted:

| Column            | Type                                    | Meaning                                                                                                                                                    |
| ----------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `market`          | `Market?` (`BINARY_OPTIONS` \| `FOREX`) | Dedicated market. **null = legacy/unrestricted** → resolves to `BINARY_OPTIONS` everywhere (every pre-Phase-2 account is a binary journal account).        |
| `leverage`        | `Int?`                                  | Forex-only configuration. Informational in Phase 2 (no margin math yet).                                                                                   |
| `marginCurrency`  | `String?`                               | Forex-only. Defaults to `currency` in Phase 3 flows.                                                                                                       |
| `equity`          | `Decimal?`                              | Floating-equity snapshot. Only markets with `supportsEquity` (FOREX) may populate it; binary accounts keep `currentBalance` as the single source of truth. |
| `equityUpdatedAt` | `DateTime?`                             | Freshness marker for `equity`.                                                                                                                             |

## What did NOT change

- Multiple accounts per user, multiple brokers, `type DEMO|REAL`, `currency`, `startingBalance`, `currentBalance`, `isArchived`, `highWaterMark` — all pre-existing and untouched.
- The balance invariant: `currentBalance = startingBalance + Σ signed(transactions) + Σ trade.profitLoss`, recomputed atomically in every mutation transaction. Forex trades write realized P/L into `Trade.profitLoss` like binary trades do, so the whole cash-flow spine (transactions, withdrawals, balance sync, high-water mark) works unchanged.
- Account creation/update history: every create/update/archive/restore already writes an `AuditLog` row; the audit meta now also records `market` on create.

## Server actions

- `createTradingAccountAction` accepts an optional `market` field (`marketKeySchema`-validated). Absent → `null` (legacy), so the existing Accounts UI keeps working identically.
- `updateTradingAccountAction` can pin a market (set-only; cannot clear back to null from the action — clearing is a deliberate act we did not need in Phase 2).
- Ownership checks unchanged: `findFirst({ id, userId })` before any mutation; archived accounts invisible to trading.

## Market-aware behaviors downstream

- `createForexTradeAction` rejects forex proposals on non-FOREX accounts (`MARKET_NOT_ALLOWED`) — via `accountAcceptsMarket` in the registry and again inside `evaluateTradeRisk` (defense in depth).
- `resolveAccountMarket()` (registry) is the ONLY place the null-vs-binary resolution is made. Do not write `account.market ?? "BINARY_OPTIONS"` inline anywhere else.

## Integrity tests (run against real Postgres)

1. Creating an account without `market` leaves it null; with `market: "FOREX"` pins it.
2. An invalid market key (`CRYPTO`) fails Zod validation with a field error.
3. Forex trade creation on a legacy account is rejected; on a FOREX account it succeeds.
4. Cross-user account access (A trading on B's account) is rejected by both the action and the risk engine.
