# Partial Close & Execution History

**Phase 5 · Module: `src/lib/forex-journal/lifecycle.ts` + `closeForexPositionAction`**

---

## 1. The append-only execution model (§4)

A forex position may be closed in ANY number of legs. Each leg is one immutable `ForexCloseExecution`:

```
{ tradeId, userId, closingVolume, exitPrice, exitAt,
  commission, swap, otherFees, realizedPnl, realizedPips,
  clientExecId?, note }
```

Historical executions are NEVER rewritten: a partial close only APPENDS. The trade's cumulative state lives on `ForexTradeDetail` (`closedVolume`, `realizedPnl`, `realizedPips`, `status`) and is the aggregation of the executions.

## 2. The math (pure functions, unit-tested)

```
remainingLots = initialLots − closedLots − closingVolume      (≥ 0 enforced)
closedLots    = closedLots + closingVolume
realizedPnl   = realizedPnl + execution P&L
execution P&L = calculateForexPnl(direction, entry, THIS exit, THIS volume,
                                   THIS costs).netAccount      (Phase 3 engine)
realizedPips  = realizedPips + pipDistance(entry, exit)/pipSize × volume
weightedExit  = Σ(exitPriceᵢ × lotsᵢ) ÷ Σ lotsᵢ               (null when a leg lacks a price)
status        = OPEN (closed = 0) | PARTIALLY_CLOSED (0 < closed < initial) | CLOSED
```

Guarantees (typed `LifecycleError` → field-level action messages):

| Code                | Trigger                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `OVER_CLOSE`        | closing volume > remaining lots (message discloses the exact remaining)                        |
| `INVALID_EXECUTION` | non-positive/garbage volume                                                                    |
| `ALREADY_CLOSED`    | second close after the position is fully closed                                                |
| duplicate           | `clientExecId` already used on this trade → DB unique constraint → "Duplicate close execution" |

## 3. Transactional application

`closeForexPositionAction` runs ONE Prisma transaction: re-load trade+detail (ownership + FOREX market), compute the execution's realized P&L (Phase 3 engine + explicit rate provider), validate lifecycle, INSERT the execution, update the cumulative detail fields, update the spine on full close (`result` WIN/LOSS/TIE by the ±0.005 epsilon, `profitLoss` = cumulative, `closedAt`), and reconcile the account balance:

- **Partial close**: `currentBalance` incremented directly by THIS execution's P&L (no Transaction row — see below).
- **Full close**: `recomputeAccountBalanceInTx` rebuilds the balance from rows (startingBalance + transactions + closed trades' cumulative `profitLoss`).

The two paths agree because the spine's cumulative profitLoss is the single realized source of truth. (The first implementation booked partial ADJUSTMENT rows AND recomputed from the spine at full close — a double count of +257.55 in the worked example; caught by the integration test and fixed.)

## 4. Worked example (integration-tested)

1.0 lot EURUSD LONG, entry 1.08500, planned risk $50:

| Exec   | Close lots | Exit    | Commission | Realized | Remaining     |
| ------ | ---------- | ------- | ---------- | -------- | ------------- |
| 1      | 0.40       | 1.09000 | 1.40       | +198.60  | 0.60          |
| 2      | 0.30       | 1.08700 | 1.05       | +58.95   | 0.30          |
| 3 (SL) | 0.30       | 1.08300 | 1.05       | −61.05   | 0.00 → CLOSED |

Cumulative realized +196.50 → spine result WIN (net > +0.005), balance 10 000 → 10 196.50 after recompute.

## 5. Limitations

- Swap is attributed per execution as entered (no nightly swap accrual engine in Phase 5).
- `weightedExitPrice` is computed by the pure helper; the UI surfaces realized P&L and pips per leg (weighted exit shown when all legs carry prices).
- Cancel/invalidated records must have zero executions — use a close leg to record what actually happened instead.
