# Walk-Forward Validation

**Phase 14 — spec §6** (`src/lib/robustness/walkforward.ts` + executor chunk `WALK_FORWARD`)

## Window algebra (pure, tested)

`buildWalkForwardPlan(start, end, config)` builds chronological windows with
`train → (validation) → out-of-sample`:

- **ROLLING**: fixed-length train window sliding by `stepMonths`.
- **ANCHORED**: train start pinned at data start (growing window).
- OOS segments never overlap each other and never overlap train/validation
  (asserted; `OOS_OVERLAP` issue otherwise).
- `INSUFFICIENT_SPAN` when even one window does not fit; `TRUNCATED` when the
  next window would run past the data end; `maxWindows` caps the count.

## Per-window execution (leakage prevented BY CONSTRUCTION)

1. **Training** — bounded grid (≤ `WF_TRAIN_CAPS.maxCombosPerWindow` = 12,
   ≤ 5 params) of catalog-param overrides (`cond:<id>:<param>` /
   `entry:stopLoss.params.mult`) runs through the Phase 11 engine on the
   TRAIN range only; winner = best objective, ties broken deterministically by
   param JSON (`selectTrainingWinner`).
2. **Validation** — the winner is evaluated on the validation range;
   results are RECORDED but never used for re-selection (§6).
3. **Out-of-sample** — the frozen winner runs on the untouched OOS range.

Each phase is a separate date-bounded engine run, so no window's evaluation can
see another's data (§6/§20: no future leakage, parameter freezing, OOS
isolation — all integration-tested end-to-end).

## Aggregation

`summarizeWalkForward` reports completed/skipped windows (skip =
`SKIPPED_INSUFFICIENT_TRADES` below `minTradesPerWindow`), OOS profitability
share (`consistencyScore`), OOS win-rate/PF stability (window st-devs), and net
OOS profit — the evidence the overfitting classifier consumes (§7).
