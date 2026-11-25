# Execution Tracking

**Phase 7 — spec §12**

## Manual execution confirmation

RiskGuard never places orders. After the trader executes (or skips) the trade in MT5,
they record the outcome on an ACTIVE plan via `confirmExecutionAction`:

- **Executed as planned** (`AS_PLANNED`) — plan → EXECUTED
- **Executed with modifications** (`MODIFIED`) — plan → EXECUTED (followedPlan=false on conversion)
- **Not executed** (`NOT_EXECUTED`) — plan → MISSED with the trader's note

Recorded fields: actual entry, actual volume (required), actual stop-loss /
take-profit (optional), execution spread (pips) and notes. `executedAt` defaults to
now. The signed **slippage in pips** is computed server-side from the spec's pip size
(positive = worse fill: actual−planned for BUY, planned−actual for SELL) and stored on
the plan; it transfers to the journal detail on conversion.

## MT5 position matching — reviewable and reversible (§12)

`listPlanMatchCandidates(userId, planId)` ranks the user's MT5 positions
(`src/lib/forex-planner/match.ts`) as SUGGESTIONS ONLY. Nothing links automatically.

Scoring (weights): symbol 30 (hard requirement — different symbol = REJECT),
direction 25, volume 20 (full ≤5% off, half ≤20% off), entry price 15 (full ≤0.1%
relative, half ≤0.3%), time 10 (full ≤30 min from the execution anchor, half ≤6 h).
A direction disagreement can never surface as STRONG. Broker spellings normalize the
same way the MT5 ingest does (`EURUSD.m ≡ EURUSD`).

When the plan has execution values recorded, the matcher uses the ACTUAL entry/volume;
otherwise the planned ones. The UI shows each candidate's score, strength (STRONG /
POSSIBLE / WEAK), matched criteria and mismatches so the confirmation stays an
informed human decision.

`linkMt5PositionAction` verifies ownership of BOTH the plan and the position before
storing `matchedMt5PositionId`; `unlinkMt5PositionAction` reverses it at any time.
Both write audit rows. Foreign position ids behave like missing ones.

## Reminders / notifications (spec §15)

Integrated with the existing notification preferences (`createNotificationIfAllowed`):

- **Plan blocked** — in-app notification when the risk engine blocks a plan
  (`PLANNER_PLAN_BLOCKED` type, respecting the user's prefs)
- **Expiration** — the expiry sweep flips overdue plans to EXPIRED; the dashboard
  surfaces them on the next load
- **Review reminder / executed-but-journal-missing** — the plan list and quality
  flags keep unconverted EXECUTED plans visible until converted or reviewed

**Not implemented (honest limitation):** price-reaching-entry alerts. That requires a
price-trigger evaluation loop in the market worker — the current architecture reads
precomputed `Mt5Quote` rows on request (§10) and no request path fetches pages/prices
in the background. Documented in the implementation report as future work; no
notification claims are made beyond what is actually sent.
