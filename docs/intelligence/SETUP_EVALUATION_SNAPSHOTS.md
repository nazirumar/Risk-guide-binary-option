# Setup Evaluation Snapshots

**Phase 9 — spec §11 — persistence, audit, reproducibility**

## Model (`SetupEvaluation` — append-only, per-user)

One row per evaluation run, containing EVERYTHING needed to reproduce the result:

| Group        | Fields                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| Identity     | `userId` (owner), `planId?` (Phase 7 plan link, SetNull on plan delete), `market`, `symbol`, `direction`           |
| Profile      | `profileId?` + **`profileSnapshot`** (the frozen weights/config/name used)                                         |
| Engine       | `engineVersion` (semantics stamp — currently `1.0.0`)                                                              |
| Scores       | `categoryScores` (full per-category breakdown), `overallScore`, `classification`                                   |
| Decision     | `outcome`, `outcomeReasons`                                                                                        |
| Engines      | `riskDecision` (the authoritative Phase 4 decision, frozen), `newsDecision` (Phase 8 snapshot)                     |
| Transparency | `dataQuality` (per-source ages/missing/stale), `confluence` (supporting/conflicting/correlated/duplicates/missing) |
| Time         | `evaluatedAt` (the evaluation instant — the planned entry time when supplied), `createdAt`                         |

## Reproducibility guarantees

- The profile is frozen INSIDE the snapshot: editing or archiving the profile
  never changes historical evaluations (tested).
- The scoring engine is deterministic: identical (request, profile, evaluatedAt)
  → identical scores (tested).
- Rows are never updated or deleted by the application; `engineVersion` marks
  which scoring semantics produced the stored numbers.

## Security (§13/§14)

- Every read path (actions + REST) filters by the session user — foreign ids 404.
- Cross-user evaluation requests fail with `ACCOUNT_NOT_FOUND` (account ownership
  is checked before any engine runs); foreign plan/profile ids are rejected the
  same way.
- Snapshot creation runs in a transaction together with its
  `SETUP_EVALUATION_RUN` AuditLog row.
- History endpoints are paginated (≤50/page); no unbounded dumps.

## UI

The planner's dashboard renders the live result; the collapsible "Evaluation
history" lists recent runs (time, symbol, direction, score, classification,
outcome, profile). Full details are fetchable via
`GET /api/forex/setup-intel/evaluations/[id]`.
