# Strategy Engine

**Phase 11 — spec §7 — interface, built-in strategies, ICT/SMC blocks**

## Interface

```ts
interface StrategyDefinition {
  key;
  name;
  description;
  version; // version is frozen into every run
  paramsSchema; // Zod-validated parameters
  indicators: string[]; // precomputed once per run
  defaultParams;
  decide(ctx: StrategyContext): StrategyDecision;
}
```

The context contains **only candles[0..index]** — look-ahead is impossible by
construction (probe-tested). Decisions: `NO_ACTION | ENTER_LONG | ENTER_SHORT |
EXIT | REDUCE_POSITION` (+ optional SL/TP/reduce fraction/setup tag). Every
action is re-validated by the execution + risk engines. A crashing strategy
never breaks a run (recorded warning, NO_ACTION).

## Built-in strategies (deterministic, documented — NOT edge claims)

| Key               | Rules (v1.0.0)                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ma-trend`        | Long when EMA(fast) crosses above EMA(slow) (short on cross below), optional RSI>50/<50 gate; SL = ATR×mult, TP = SL×RR.                                            |
| `breakout`        | Close beyond the PREVIOUS N-bar Donchian extreme → entry; SL = ATR×mult, TP = SL×RR.                                                                                |
| `range-reversal`  | Near the N-bar low (≤20% of range) with RSI ≤ oversold → long to the midpoint (mirror for shorts); SL = ATR×mult beyond. Skips when the range is narrower than ATR. |
| `liquidity-sweep` | Wick beyond the last confirmed opposite swing + close back inside (stop hunt) → enter against the sweep; ATR SL/TP.                                                 |
| `mss-bos`         | After a structure break, enter on the first pullback toward the broken level within the age window; ATR SL/TP.                                                      |

All built-ins trade one position at a time (refuse when positions are open) —
explicit, testable behavior.

## ICT/SMC building blocks (`indicators.ts`) — research tools

Swing highs/lows (fractal, **confirmed only after the strength window** — no
look-ahead), BOS/MSS(CHOCH) with direction, liquidity sweeps (wick beyond +
close back inside), FVG (3-bar imbalance), order blocks (last opposite candle
before a structure break), premium/discount (dealing-range equilibrium),
session highs/lows (UTC).

These blocks describe structure; **nothing here claims an edge**. Every
strategy using them documents its exact rules and is reproducible.

## Versioning

`strategy.version` is stored on every run; editing a strategy later NEVER
changes historical results (the config snapshot is immutable, §17).
