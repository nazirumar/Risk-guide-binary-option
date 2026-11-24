# Daily Loss, Baselines and Drawdown Protection

**Phase 4 · Modules: `src/lib/forex-risk/daily-loss.ts`, `src/lib/forex-risk/drawdown.ts`**

---

## 1. Timezone-aware daily resets (§7)

The trading day is defined in the **account's configured IANA timezone** (from the user profile), computed with `Intl` — never the server's or the device's clock. Changing the device clock cannot reset a limit; the boundary depends only on the injected evaluation instant.

Pure helpers (all unit-tested against known instants):

- `startOfDayUtc(now, tz)` — local midnight in UTC terms (Tokyo = 15:00Z of the previous day)
- `startOfWeekUtc(now, tz)` — local Monday 00:00
- `startOfMonthUtc(now, tz)` — local 1st 00:00
- `tradingDayKey(now, tz)` — stable `YYYY-MM-DD` bucket

**DST note (documented limitation):** the offset used is the one at the evaluation instant; on DST transition days the boundary can shift by one hour — disclosed in the assumptions, never hidden.

## 2. Loss methodology — explicit, user-selected (§7)

`lossBasis` on the profile:

| Basis                                | Day P&L                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `REALIZED_ONLY`                      | today's realized P&L                                                      |
| `REALIZED_PLUS_UNREALIZED` (default) | realized + current unrealized − accrued costs (commissions + swap + fees) |

Phase 4 has no live prices → the unrealized component is 0 **with a disclosed assumption**; the basis machinery is complete and switches on automatically once prices flow.

### Baseline and account flows

```
adjustedBaseline = dayStartValue + deposits − withdrawals
```

Deposits/withdrawals/transfers/adjustments are **flows, not P&L**: they move the baseline so funding never looks like profit and withdrawing never looks like a loss (unit-tested). `dayStartValue` = the first `AccountEquitySnapshot` at/after the day boundary; without one, the current account value is used and the approximation is disclosed.

## 3. Daily limits

| Rule                          | Fires when                                            | Details                     |
| ----------------------------- | ----------------------------------------------------- | --------------------------- |
| `DAILY_LOSS_LIMIT`            | `dayLoss ≥ maxDailyLossPercent% × adjustedBaseline`   | loss, cap, baseline, dayPnl |
| `DAILY_LOSS_AMOUNT_LIMIT`     | `dayLoss ≥ maxDailyLossAmount`                        | loss, cap                   |
| `DAILY_PROFIT_TARGET_REACHED` | `dayPnl ≥ dailyProfitLockPercent% × adjustedBaseline` | dayPnl, lock target         |

`dayLoss = max(0, −dayPnl)`. On a breach the decision is a CRITICAL-class BLOCK (policy applies per-rule); the response carries the **remaining loss budget** `min(pct-cap remainder, amount-cap remainder)` and the violated rule's actual numbers. Positions are never auto-closed (§7).

## 4. Drawdown protection (§8)

Reference points are explicit — peaks come **only** from the `AccountEquitySnapshot` series (written by evaluations and the risk center); historical equity is never reconstructed from trade rows:

| Measure          | Reference                          | Formula                         |
| ---------------- | ---------------------------------- | ------------------------------- |
| Daily            | peak **within today's window**     | `(peak − current) ÷ peak × 100` |
| Weekly / Monthly | peak within the local week / month | same                            |
| Account          | all-time peak (whole series)       | same                            |
| Max historical   | running-peak worst over the series | same                            |

- `drawdownBasis` chooses the BALANCE or EQUITY series (policy disclosed in every result).
- Peaks ≤ 0 are skipped; a window with no positive value yields `drawdownPercent: null` and the limit is **not evaluated** (not guessed).
- Rules: `DAILY_DRAWDOWN_LIMIT`, `WEEKLY_DRAWDOWN_LIMIT`, `MONTHLY_DRAWDOWN_LIMIT`, `MAX_DRAWDOWN_LIMIT` — each independently enabled/threshold/action-configured.
- The dashboard shows all four with peak, current, timestamp.

## 5. Worked examples (unit-tested)

- Realized −300, unrealized −100, costs 20 (REALIZED_PLUS_UNREALIZED) → loss 420 → 4.2% of 10 000 → `DAILY_LOSS_LIMIT` fires at 3%; remaining budget 0 (pct cap exhausted).
- Withdrawal 3 000 on a flat day → loss **0** (flows are not losses).
- Peak 12 000 → current 10 500 → account drawdown 12.5% → `MAX_DRAWDOWN_LIMIT` fires at 12%.
