# Setup Evaluation API

**Phase 9 — spec §12 — validation, authorization, conventions**

## Server actions (mutations — repo convention)

| Action                            | Input                                   | Notes                                                                                                             |
| --------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `evaluateSetupAction`             | full request (below)                    | Rate-limited 20/10min per user; runs risk engine + news + scoring server-side; persists a snapshot + AuditLog row |
| `createSetupProfileAction`        | `{name, strategyType, weights, config}` | Unique name per user; Zod-validated                                                                               |
| `updateSetupProfileAction`        | `+ id`                                  | Ownership-checked                                                                                                 |
| `duplicateSetupProfileAction`     | `id`                                    | "(copy)" naming; clash-safe                                                                                       |
| `archiveSetupProfileAction`       | `id`                                    | Soft delete                                                                                                       |
| `restoreDefaultProfilesAction`    | —                                       | Creates missing template copies                                                                                   |
| `getSetupEvaluationHistoryAction` | `{planId?, page, pageSize}`             | Ownership-scoped, paginated                                                                                       |
| `getSetupEvaluationDetailAction`  | `id`                                    | Ownership-checked full snapshot                                                                                   |

## REST endpoints (reads — repo convention)

- `GET /api/forex/setup-intel/profiles` — templates + stored profiles.
- `GET /api/forex/setup-intel/evaluations?planId&symbol&page&pageSize` — history
  (50/page cap), ownership-scoped; never recomputes scores.
- `GET /api/forex/setup-intel/evaluations/[id]` — frozen snapshot detail (404 for
  foreign ids).

## Request schema (validated server-side, `setupEvaluationRequestSchema`)

- `tradingAccountId` (cuid, must belong to the caller), `profileId?`, `planId?`.
- `symbol`, `direction (LONG|SHORT)`, `entryPrice`, `stopLossPrice`,
  `targetPrices[1..5]`, `volumeLots?` — all prices plain decimal strings.
- Geometry refinements: entry ≠ SL; every target ≠ entry (checked with Decimal;
  invalid formats fall through to the field-level regex errors).
- Optional evidence, each with provenance `{source, capturedAt, timeframe?, mode}`:
  `marketContext{regime}`, `htfBias{direction,timeframe}`, `structure{events[≤30],
alignment}`, `liquidity{events[≤30]}`, `confirmations[≤15]`, `session`,
  `volatility{atrValue,atrTimeframe,spreadPips}`, `rangeContext{swingHigh,swingLow}`.

## Response (`SetupEvaluationResult`)

Deterministic result incl. `categories[]` (score/max/weight/status/evidence/
missing/contradictions/explanation), `weightedPercent`, `classification`,
`outcome`, `outcomeReasons[]`, `confluence` (supporting/conflicting/correlated/
duplicates/missingConfirmations), `dataQuality`, `riskSummary` (from the Phase 4
decision), `newsSummary` (from Phase 8), `engineVersion`, and the standing
disclosure. Failure codes: `VALIDATION`, `PROFILE_NOT_FOUND`,
`ACCOUNT_NOT_FOUND`, `PLAN_NOT_FOUND`, `RATE_LIMIT`.

## Trust boundaries (§14)

The client submits EVIDENCE and configuration only — never scores, never the
final outcome. Scores are computed exclusively server-side from the validated
request + the authoritative engines.
