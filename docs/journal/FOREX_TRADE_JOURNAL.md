# Forex Trade Journal

**Phase 5 · Modules: `src/lib/forex-journal/`, `src/server/actions/forex-journal.ts`, `src/server/lib/forex-journal-queries.ts`, `/app/forex-journal`**

---

## 1. Data model (§3)

The Trade spine keeps its existing semantics; forex specifics live on `ForexTradeDetail` (Phase 2), extended ADDITIVELY in Phase 5:

| Group     | Fields (all DECIMAL-safe money/prices)                                                                                                                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity  | Trade spine: id, accountId, userId, asset, `ForexTradeDetail.direction`, `status` (OPEN / PARTIALLY_CLOSED / CLOSED / CANCELLED), `strategyId` → ForexStrategy, `setupType` (free-form), `tags[]`, setup notes                    |
| Entry     | `entryPrice` (18,8), openedAt, `stopLoss`, `takeProfit`, `volumeLots` (12,2), `plannedRiskAmount` (18,2), `plannedRiskPct` (10,4), `plannedRR` (10,4), `timeframe` (spine), `session` (DST-aware classification or user override) |
| Exit      | `exitPrice`, `exitAt`, `closeReason` (MANUAL/SL/TP/TRAIL_STOP/TIME_EXIT/PARTIAL/OTHER), `closedVolume`, `realizedPnl` (18,2, cumulative), `realizedPips` (volume-weighted), `commission`/`swap` (18,2), net = realized P&L        |
| Execution | `spreadPips`, `slippagePips`, `entryScreenshotUrl`, `exitScreenshotUrl`, execution notes (close-execution `note`), attachments (§5)                                                                                               |
| Review    | `setupQuality`/`executionQuality` (1-5), `disciplineScore` (0-100), `ruleViolations[]` (canonical keys + free-form), `lessonsLearned`, `reviewNotes`                                                                              |

Manually entered vs calculated: the create form marks required fields; pips, R-multiple and realized P&L are ENGINE-CALCULATED at close time (Phase 3 engines) and are never user-editable. The UI states this on the form.

## 2. Journal interface (§7)

- **List**: date, symbol, direction, strategy, entry, lots, pips, net P&L, R-multiple, status badge (text + shape, never color-only).
- **Filters** (server-side, ownership-scoped): account, date range, symbol, BUY/SELL, strategy, setup type, session, win/loss/BE, status, tags.
- **Detail drawer**: full lifecycle (close executions), screenshots, risk info, review form, related Phase 4 risk events (via `proposedTradeId`).
- **Guided create**: only account/symbol/direction/volume/entry required; strategy, setup type, session, planned R:R, tags and reason are optional and can be attached later — no valid trade is ever blocked by optional fields.

## 3. Lifecycle (§4)

`status` transitions: `OPEN → PARTIALLY_CLOSED → CLOSED`; `CANCELLED` only for records with ZERO executions (a journaling correction, excluded from analytics). Every close is an **append-only** `ForexCloseExecution` row — history is never overwritten by partial closes. Validation (`src/lib/forex-journal/lifecycle.ts`):

- never close more volume than remains (`OVER_CLOSE`, remaining disclosed);
- positive-volume invariant (`INVALID_EXECUTION`);
- already-closed guard (`ALREADY_CLOSED`);
- duplicate client execution ids rejected at the DB level (`@@unique([tradeId, clientExecId])`).

Per-execution realized P&L comes from the verified Phase 3 engine (`calculateForexPnl` with the execution's volume, entry → exit, costs). Multi-record updates run in a Prisma transaction; the account balance is credited per execution DIRECTLY (no Transaction row) and recomputed from rows at full close — the two accounting paths agree because the spine's cumulative `profitLoss` is the single realized source of truth (double-counting was caught and fixed during integration testing).

Worked example (unit + DB tested): 1.0 lot EURUSD LONG @ 1.0850 → close 0.4 @ 1.0900 (−1.4 commission) = +198.60; close 0.3 @ 1.0870 (−1.05) = +58.95; close 0.3 @ 1.0830 (−1.05) = −61.05 → cumulative +196.50, status CLOSED, spine result WIN.

## 4. Strategy library (§6)

`ForexStrategy` is per-user with name/description/market conditions/preferred instruments (normalized)/timeframe/entry & exit criteria/risk rules/tags/active flag. Custom naming is the norm — the setup-type input only SUGGESTS the standard taxonomy (ICT, SMC, Liquidity sweep, MSS, FVG, Order Block, Breaker, BOS, Trend continuation, Reversal, Range, S/R) and accepts anything. Trades reference a strategy by id; editing a strategy never rewrites the historical setup text of trades (tested). Archiving preserves references.

## 5. Attachments (§5)

`TradeAttachment` rows reference provider-stored files (never inline in the DB). Upload path: MIME allow-list (PNG/JPEG/WebP/GIF), ≤ 5 MB, non-empty, safe UUID storage name. Downloads flow ONLY through `/api/attachments/[id]` which authenticates the session and loads the attachment scoped to the requesting user (foreign/unknown id → 404, no disclosure), streams with `no-store` + `nosniff`. The existing `/api/upload` route has no GET — there is no public read path.
