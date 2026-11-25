# Trade Plan Lifecycle

**Phase 7 — spec §6**

## Statuses

`DRAFT → READY → ACTIVE → EXECUTED → REVIEWED` is the expected workflow; `MISSED`,
`CANCELLED`, `EXPIRED` are the alternative outcomes. Defined in
`src/lib/forex-planner/lifecycle.ts` as a pure state machine — the server actions
enforce it (`assertTransition`), so a client can never push a plan into a status the
machine forbids.

## Transition matrix

| From                                    | Allowed to                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| DRAFT                                   | READY (validation only), BLOCKED (validation only), CANCELLED, EXPIRED                                                |
| BLOCKED                                 | DRAFT (edit cycle), READY (re-validation only), CANCELLED, EXPIRED                                                    |
| READY                                   | DRAFT (edit cycle), BLOCKED (failed re-validation), ACTIVE (validated), CANCELLED, EXPIRED, MISSED (explicit confirm) |
| ACTIVE                                  | EXECUTED (confirmed), MISSED, CANCELLED, EXPIRED                                                                      |
| EXECUTED                                | REVIEWED                                                                                                              |
| REVIEWED / MISSED / CANCELLED / EXPIRED | — (terminal)                                                                                                          |

Key enforcement points:

- **READY is server-gated.** Only `validatePlanAction`/`activatePlanAction` move a plan
  to READY, and only when the Phase 4 engine returns ALLOW / ALLOW_WITH_WARNING. There
  is no path that marks an invalid risk plan as approved.
- **BLOCKED stays blocked** until the conditions are corrected (BLOCKED → DRAFT → fix)
  and a re-evaluation passes. Blocked plans refuse trading-field edits.
- **Activation re-validates** — a fresh BLOCK outcome sends READY → BLOCKED, not ACTIVE.
- Terminal states (`MISSED`, `CANCELLED`, `EXPIRED`, `REVIEWED`) allow nothing.

## Status history (audit)

Every transition appends a `TradePlanStatusHistory` row — previous status, new status,
user, timestamp and reason — inside the same transaction as the status change. The
plan detail panel shows the full history (`∅ → DRAFT (Plan created)`,
`DRAFT → READY (ALLOW)`, `ACTIVE → EXECUTED (Execution confirmed (AS_PLANNED), …)`, …).
Mutations additionally write `AuditLog` rows.

## Expiration

Plans may carry `expiresAt` (planned-entry expiry). A sweep
(`expireStalePlans`, called on every dashboard load) moves `DRAFT/BLOCKED/READY/ACTIVE`
plans past their expiration into `EXPIRED` with a history row; the sweep is idempotent
(already-expired plans are not re-counted). EXECUTED/REVIEWED plans never expire.

## Execution bookkeeping per status

- ACTIVE plans show the execution-confirmation form (§12 doc)
- EXECUTED plans (AS_PLANNED / MODIFIED) can convert to a journal trade (§13 doc)
- NOT_EXECUTED confirmations land in MISSED with the trader's note
