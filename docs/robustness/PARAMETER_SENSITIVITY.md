# Parameter Sensitivity

**Phase 14 — spec §8** (`startSensitivityAction` + executor chunk `SENSITIVITY` + `parameterStability`)

## Bounded experiments

The user selects a grid of catalog param paths (e.g.
`entry:stopLoss.params.mult`, `cond:<id>:threshold`) with 2–8 values each,
max 3 paths. The engine builds the cross-product via **Phase 11's
`buildGrid`**, hard-capped at **25 combinations** (`capped: true` beyond) —
no unbounded search (§8/§17/§20). Override paths are validated against the
strategy version's real condition ids BEFORE any run.

## Metrics per combination

Full-range Phase 11 backtest per combination (run names
`Sensitivity <k>`); net profit (or the chosen objective) recorded per combo.
Finalization computes:

- **parameter stability** — reuses Phase 11's `parameterStability()` (value
  spreads of mean objective per parameter value; `unstable` when the mean
  objective swings > 50% across neighboring values — the knife-edge signature),
- **neighbor degradation** — mean relative drop of every combination's
  objective vs. the best; ≤ 0.25 = stable plateau (SUPPORTS in the overfit
  classifier), > 0.5 = knife-edge (CONCERN, weight 20).

## Output

Persisted on `SensitivityExperiment.result`:
`{rows, stability, neighborDegradation, comboCount, capped}` — chunked at 40s
budgets with resumable progress (`combosDone` bookkeeping in `PortfolioJob`).
