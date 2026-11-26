# Replay Integration

**Phase 13 — spec §15 — builder strategies inside Phase 12 blind replay**

## Where

The Phase 12 replay workspace (`/app/forex-research/replay`) gained a
**"Builder strategy evaluation at cursor"** panel: pick a saved strategy →
**Evaluate now** → the evidence table for the current replay candle.

## How it evaluates

`evaluateAtReplayCursorAction(sessionId, strategyId)`:

1. Loads the frozen strategy version (ownership-checked).
2. Loads the replay session's dataset candles **strictly up to the session
   cursor** — in BLIND mode the cursor is the session's `currentIndex`
   (server-enforced; the same Phase 12 blind rule, §4/§20).
3. Aggregates the configured HTF from the SAME dataset and clips it to
   `time ≤ cursor time` — HTF conditions cannot see the future (§15, §5I).
4. Builds the news gate from the Phase 8 calendar (NO_DATA when the calendar
   has never been populated — never silently empty, §5K) and a risk-gate
   placeholder noting that hard limits are enforced by the engines.
5. Evaluates BOTH trees at the cursor: the entry tree (signal / WAITING FOR
   CONFIRMATION / not met) and the opposite tree (for strategies with
   opposite-signal exits).

## What the panel shows (§16)

Per condition: `[HTF] label — PASS/FAIL/WAITING/NO_DATA — detail` (e.g. the
actual RSI value, which level was swept and when, the FVG boundaries being
retested). The explicit footnote states that a passed-conditions count is NOT a
probability of winning (§16).

## Determinism & blindness

The evaluation is the same pure `evaluateGroup` used in preview, backtests and
the builder — one engine everywhere (§5 "same deterministic historical
calculation"). Stepping the replay forward and re-evaluating reproduces the
same statuses for the same cursor (deterministic, tested).
