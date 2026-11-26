# Blind Backtesting Mode

**Phase 12 — spec §5 — trade the market "as if live"; future data hidden**

## What blind mode hides (ALL server-enforced, §5)

- Future candles: restore/step payloads stop at the session cursor.
- Future analysis: `analyzeMarketAction` clamps to the cursor in BLIND sessions.
- Future indicator values: the strategy explanation runs on the visible slice.
- Future structure/liquidity/FVG/OB statuses: statuses are computed from
  visible candles only (see MARKET_STRUCTURE_ENGINE / LIQUIDITY_MAPPING /
  FVG_ANALYSIS / ORDER_BLOCK_ANALYSIS).
- Future outcomes: simulated trades resolve ONLY against newly revealed candles.

## Workflow

1. Create a session in **BLIND** mode (or start a saved one).
2. Advance with play/step; analyze; draw levels; plan a simulated trade
   (direction, entry, SL, TP, lots or risk % — validated server-side, sized by
   the Phase 3 engine).
3. Advance: `PLANNED` fills at the first new candle's open, then the lifecycle
   runs — SL/TP resolve with the Phase 11 conservative policy (SL first when a
   candle touches both), or close manually at the last close.
4. **Reveal chart** switches the session to `REVEALED`, restores the full
   window and allows the debrief.

## Invariants (tested)

- Restoring a BLIND session returns candles ending at the cursor (never beyond).
- Stepping backward clamps at `startIndex` — no past-rewind past the anchor.
- Simulated-trade P&L/R uses the actual exit price and initial risk.
- Research only: simulated trades are NEVER connected to live execution (§14).
