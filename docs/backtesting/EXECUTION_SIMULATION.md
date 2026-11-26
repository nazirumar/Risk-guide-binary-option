# Execution Simulation

**Phase 11 — spec §8 — chronological fills, costs, ambiguity policy**

## Per-bar order of operations (§8A — enforced, tested)

```
A. Fill PENDING orders at this bar's OPEN (exits first, then entries through
   the risk gate + sizing).
B. Update positions: swap accrual on UTC day boundaries; SL/TP intrabar checks.
C. Max-drawdown halt.
D. Strategy decides at bar CLOSE (sees candles[0..i] ONLY). Exits become
   pending; entries pass pre-checks (direction/session/weekday/news blackout/
   volatility band) and become pending.
E. Equity/balance update + sampled equity point (≤ ~3000 points).
```

Market orders decided on bar close fill at the **NEXT bar's open** — never the
decision bar (conservative, removes same-bar look-ahead debates). Intents left
at the end of data are dropped with a recorded reason.

## Entries / exits

- Long entry fill = next open + spread + adverse slippage; short entry = next
  open − slippage; long exit at bid (− slippage); short exit at ask (+ spread).
- SL/TP fill AT their levels (spread-adjusted for the short side).
- **Ambiguous intrabar** (one candle touches both SL and TP): the STOP fills
  FIRST — never the favorable outcome — and the run increments
  `ambiguousSlTpCount`, displayed on the results page (§8C).
- Open positions at the end of data are force-closed at the last close with
  reason `END_OF_DATA` (disclosed, not hidden).

## Costs

| Cost       | Models                                                                                                            | Disclosure                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Spread     | `FIXED` points / `HISTORICAL` (dataset spread column) / `VARIABLE_ATR` (≈10% of ATR, floor at fixed)              | Historical-missing bars fall back to the fixed value; fixed-0 warns ZERO_SPREAD (never silently free). |
| Slippage   | `NONE` / `FIXED_PIPS` / `SPREAD_AWARE` (k×spread) / `VOLATILITY_ATR` (k×10%×ATR) / `PERCENT`                      | Applied adversely on EVERY fill; tracked per trade.                                                    |
| Commission | `NONE` / `PER_LOT_ROUND_TRIP` (once at entry) / `PER_SIDE_PER_LOT` (entry + exit) / `PERCENT_NOTIONAL` (per fill) | Formula text persisted with the run; entry commission is attributed pro-rata to partial exits.         |
| Swap       | Long/short annual % → nightly = notional × % ÷ 365 on UTC day boundaries                                          | A configurable APPROXIMATION — never claimed to match broker swap points (§8G).                        |

All quote→account conversions use the Phase 6 rate provider; a missing rate
excludes the value and raises a warning (nothing is guessed).

## Position sizing (§9 — Phase 3 engine)

`FIXED_LOT` (floored onto the broker grid) / `FIXED_CASH` / `PERCENT_BALANCE` /
`PERCENT_EQUITY` (via `calculatePositionSize`). Rounding floors DOWN — never
exceeds the risk budget; below-minimum lots SKIP the trade with a reason.
Risk-based sizing WITHOUT a stop-loss is rejected (missing SL is never zero
risk). Skips are recorded as skipped opportunities with reasons (§10).
