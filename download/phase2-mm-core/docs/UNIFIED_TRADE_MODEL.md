# Unified Trade Model (multi-market)

**Code:** `schema.prisma` (Trade, ForexTradeDetail) · `src/server/lib/trade-core.ts` · `src/lib/validation.ts` · `src/server/actions/forex-trades.ts` · **Tests:** `tests/multi-market/{trade-core,trade-validation,forex-trade-action}.test.ts`

## 1. Shape: one spine, market-specific detail

The `Trade` table remains the shared identity + journal spine for BOTH markets. Binary-specific data stays where it always was (spine columns); forex-specific data lives in a 1:1 side table. **No field is forced into a model where it is irrelevant.**

### Shared spine (both markets)

id · userId · tradingAccountId · `market` (discriminator, default `BINARY_OPTIONS`) · asset · strategyId · openedAt · closedAt · result (`WIN|LOSS|TIE|OPEN`) · **profitLoss (realized P/L, account currency, Decimal)** · balanceAfter · setupNotes · tags · screenshotUrl · timeframe · emotion · followedPlan · market-condition snapshot columns (Phase 29) · import provenance (Phase 30.3).

### Binary details — on the spine (unchanged, Phase 5 semantics)

`direction CALL|PUT` · `stake` (Decimal) · `payoutPercent` (Decimal fraction) · `expiryMinutes` (Int) — with the derived `settlesAt = openedAt + expiryMinutes` exposed by the mapper. Outcome semantics: WIN → +stake×payout, LOSS → −stake, TIE → 0 (refund).

### Forex details — `ForexTradeDetail` (1:1, FK → Trade, ON DELETE CASCADE)

`direction LONG|SHORT` · `volumeLots Decimal(12,2)` · `entryPrice Decimal(18,8)` · `exitPrice Decimal(18,8)?` · `stopLoss Decimal(18,8)?` · `takeProfit Decimal(18,8)?` · `pipsMoved Float?` · `commission Decimal(18,2) default 0` (account ccy) · `swap Decimal(18,2) default 0` (signed, account ccy) · `rMultiple Float?` · `riskAmount Decimal(18,2)?` · `instrumentId → Instrument?` (ON DELETE SET NULL) · `closeReason String?` · `exitAt DateTime?`.

Binary trades never have a detail row; forex trades always do. The mapper throws on violations of either invariant (data-corruption detector, covered by tests).

## 2. The neutral-placeholder contract (why forex rows carry binary-shaped values)

`Trade.stake / payoutPercent / expiryMinutes / direction` are NOT NULL legacy columns. The Phase 2 migration must not weaken them (that would touch the binary contract surface), so **forex rows carry neutral placeholders** — enforced and tested:

| Spine column    | Forex-row value                                | Rationale                                                                                                      |
| --------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `direction`     | mirror of forex side: `LONG→CALL`, `SHORT→PUT` | authoritative direction is `ForexTradeDetail.direction`; the mirror exists only because the column is NOT NULL |
| `stake`         | planned `riskAmount` snapshot (or 0)           | keeps the discipline-score stake-based rules meaningful for forex                                              |
| `payoutPercent` | `0`                                            | no binary payout semantics                                                                                     |
| `expiryMinutes` | `0`                                            | forex positions have no expiry                                                                                 |

Legacy binary rows are untouched by any of this (the migration only ADDs columns).

## 3. TypeScript abstraction

`src/server/lib/trade-core.ts` exposes the discriminated union:

```ts
type UnifiedTrade =
  | (TradeCore & { market: "BINARY_OPTIONS"; binary: BinaryTradeDetails; forex: null })
  | (TradeCore & { market: "FOREX"; binary: null; forex: ForexTradeDetails });
```

`toUnifiedTrade(row)` is pure (plain-row fixtures testable without Prisma). Ownership-scoped loaders: `getUnifiedTrade(userId, tradeId)` (returns null for other users' rows — tested) and `listUnifiedTradesForAccount(userId, accountId, { market? })`.

## 4. Forex trade creation (Phase 2 scope: OPEN positions only)

`createForexTradeAction` follows the binary path's conventions exactly:
`requireUser` → `createForexTradeSchema` (direction-aware price sanity: LONG SL < entry < TP; SHORT mirrored; lots 0.01–1000; commission ≥ 0; swap signed) → account ownership + registry market check → `evaluateTradeRisk` (V2, shared rules run) → atomic `$transaction` { Trade(market=FOREX, result=OPEN, profitLoss=0) + ForexTradeDetail + balance recompute + `FOREX_TRADE_OPENED` audit } → revalidate.

**Not implemented in Phase 2 (deliberate):** forex close / partial close / edit / delete flows, pip-value math, realized-P/L production. Until Phase 3's engine lands, forex positions remain OPEN with P/L 0 — journaling of closed forex results arrives with the engine.

## 5. Validation schemas

- `createForexTradeSchema` — full forex input contract incl. cross-field price sanity (`superRefine` attaches errors to the offending field).
- `binaryTradeContractSchema` — pinned pick of `createTradeSchema` used by regression tests to prove the Phase 5 binary contract did not drift.
