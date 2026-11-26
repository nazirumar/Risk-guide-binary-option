# Optimization & Overfitting Protection

**Phase 11 — spec §16 — bounded parameter testing**

## Structural limits (runaway jobs are impossible)

- Grids are **capped at 120 combinations** (`MAX_COMBINATIONS`) — exceeding the
  cap is rejected with a useful message ("narrow the ranges or increase the
  step"), not silently truncated into a random subset.
- Max 5 parameters per grid; ≤40 values per range.
- Execution is **chunked**: each `runOptimizationChunkAction` call computes ≤
  `chunkCombos` (≤12) new combos within a 40 s budget; the client loops until
  the job completes — bounded work per request.
- Jobs are **cancellable** (`cancelRequested` checked between combos and at
  chunk boundaries) and resumable (progress persisted on the job row).
- Rate limit: 5 optimization jobs per hour per user.

## In-sample / out-of-sample (§16)

Setting `inSampleEnd` splits the range: parameters run on the IS window, and
each result ALSO carries **OOS metrics** computed on the held-out window. The
UI shows `metric (IS→OOS)` so the user judges parameters ONLY by their
out-of-sample behavior. (Walk-forward: use multiple jobs with sliding
inSampleEnd dates — the mechanics are identical.)

## Parameter stability (§16)

`parameterStability` groups results by parameter value and flags a parameter as
**unstable** when neighboring values swing the mean objective by >50% of the
best value — the signature of a knife-edge optimum rather than a plateau.

## Overfitting warnings (shown on every job + the optimization page)

1. Optimized parameters are FITTED TO PAST DATA — no guarantee of future performance.
2. Multiple-testing bias: many combinations inflate fluke odds.
3. Best-grid results are often knife-edge (curve fitting).
4. Small trade samples amplify every bias.
5. Judge optimized parameters ONLY on out-of-sample data.

No optimized historical result is ever presented as guaranteed future
performance.
