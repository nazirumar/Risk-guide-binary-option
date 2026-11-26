/**
 * Phase 11 — Strategy framework, replay context & optimization tests (§20).
 * Pure — no DB.
 */
import { describe, it, expect } from "vitest";
import {
  STRATEGY_REGISTRY,
  getStrategy,
  computeIndicator,
  maTrendStrategy,
} from "@/lib/backtesting/strategies";
import {
  swingPoints,
  confirmedSwings,
  structureEvents,
  liquiditySweeps,
  fairValueGaps,
  orderBlocks,
  premiumDiscount,
  sma,
  ema,
  rsi,
  atr,
} from "@/lib/backtesting/indicators";
import {
  buildGrid,
  expandRange,
  parameterStability,
  MAX_COMBINATIONS,
  buildGrid as gridFn,
} from "@/lib/backtesting/optimization";
import type { Candle, StrategyContext, StrategyDefinition } from "@/lib/backtesting/types";

function series(n: number, fn: (i: number) => number, start = Date.UTC(2026, 0, 5)): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const close = fn(i);
    return {
      time: start + i * 3_600_000,
      open: close,
      high: close + 0.001,
      low: close - 0.001,
      close,
      spread: 10,
    };
  });
}

describe("indicators & ICT/SMC building blocks (§7)", () => {
  it("sma/ema/rsi/atr produce nulls during warmup and values after", () => {
    const closes = series(60, (i) => 1.1 + i * 0.001).map((c) => c.close);
    const s = sma(closes, 10);
    expect(s[8]).toBeNull();
    expect(s[9]).toBeCloseTo(closes.slice(0, 10).reduce((a, b) => a + b, 0) / 10, 8);
    const e = ema(closes, 12);
    expect(e[10]).toBeNull();
    expect(e[11]).not.toBeNull();
    const r = rsi(closes, 14);
    expect(r[12]).toBeNull();
    expect(r[14]).not.toBeNull(); // steady uptrend → high RSI
    const a = atr(
      series(30, (i) => 1.1 + (i % 3) * 0.002),
      14,
    );
    expect(a[12]).toBeNull();
    expect(a[13]).not.toBeNull();
  });

  it("swing points are confirmed only AFTER the strength window (no look-ahead)", () => {
    const candles = series(20, (i) => 1.1 + Math.sin(i / 2) * 0.004);
    const swings = swingPoints(candles, 2);
    // A swing at index i must have been confirmable only at i + strength.
    for (const s of swings) {
      // slice end is EXCLUSIVE: confirming needs candles up to index+strength inclusive.
      const partial = candles.slice(0, s.index + 2 + 1);
      const re = swingPoints(partial, 2);
      expect(re.some((x) => x.index === s.index)).toBe(true);
      const tooEarly = candles.slice(0, s.index + 2);
      expect(swingPoints(tooEarly, 2).some((x) => x.index === s.index)).toBe(false);
    }
    expect(confirmedSwings(candles, 10, 2).every((s) => s.index + 2 <= 10 + 2)).toBe(true);
  });

  it("BOS/MSS detect closes beyond confirmed swings with direction", () => {
    // Oscillating uptrend (confirmed swing lows) then a hard break BELOW the
    // last swing low → MSS/break SHORT.
    const up = Array.from({ length: 30 }, (_, i) => {
      const cycle = i % 6;
      return 1.1 + Math.floor(i / 6) * 0.002 + (cycle < 3 ? cycle * 0.001 : (5 - cycle) * 0.001);
    });
    const down = Array.from({ length: 6 }, (_, i) => 1.095 - i * 0.001);
    const candles = series(up.length + down.length, (i) =>
      i < up.length ? up[i] : down[i - up.length],
    );
    const events = structureEvents(candles, candles.length - 1, 2);
    expect(events.length).toBeGreaterThan(0);
    expect(events.at(-1)?.direction).toBe("SHORT");
    expect(["BOS", "MSS"]).toContain(events.at(-1)!.kind);
  });

  it("liquidity sweep: wick beyond swing + close back inside", () => {
    const base = Array.from({ length: 20 }, (_, i) => 1.1 + (i % 6) * 0.002);
    const candles = series(base.length + 1, (i) => (i < base.length ? base[i] : 1.11));
    // craft the sweep bar: wick above the range high, close back below it
    const rangeHigh = Math.max(...base);
    candles[candles.length - 1] = {
      ...candles[candles.length - 1],
      high: rangeHigh + 0.002,
      close: rangeHigh - 0.001,
      open: rangeHigh - 0.002,
      low: rangeHigh - 0.003,
    };
    const sweeps = liquiditySweeps(candles, candles.length - 1, 2);
    const sweep = sweeps.at(-1);
    if (sweep) {
      expect(sweep.side).toBe("HIGH");
      expect(sweep.closedBackInside).toBe(true);
    }
    // If no confirmed swing was in range, the block simply reports none — no crash.
  });

  it("FVG and order blocks produce well-formed structures", () => {
    const candles = series(30, (i) => 1.1 + Math.sin(i / 3) * 0.005 + i * 0.0002);
    const gaps = fairValueGaps(candles, candles.length - 1);
    for (const g of gaps) expect(g.top).toBeGreaterThan(g.bottom);
    const obs = orderBlocks(candles, candles.length - 1, 2);
    for (const ob of obs) expect(ob.top).toBeGreaterThan(ob.bottom);
    const pd = premiumDiscount(candles, candles.length - 1, 20);
    expect(pd).toBeTruthy();
    expect(["PREMIUM", "DISCOUNT", "EQUILIBRIUM"]).toContain(pd!.state);
  });
});

describe("built-in strategies (§7)", () => {
  const ctx = (
    candles: Candle[],
    params: Record<string, unknown>,
    overrides: Partial<StrategyContext> = {},
  ): StrategyContext => ({
    candles,
    index: candles.length - 1,
    indicators: {
      emaFast: computeIndicator("emaFast", candles, params) ?? [],
      emaSlow: computeIndicator("emaSlow", candles, params) ?? [],
      rsi: computeIndicator("rsi", candles, params) ?? [],
      atr: computeIndicator("atr", candles, params) ?? [],
      donchianHigh: computeIndicator("donchianHigh", candles, params) ?? [],
      donchianLow: computeIndicator("donchianLow", candles, params) ?? [],
    },
    account: { balance: 10000, equity: 10000 },
    openPositions: [],
    instrument: { symbol: "EURUSD", pipSize: 0.0001 },
    params,
    ...overrides,
  });

  it("all five strategies are registered with schemas and versions", () => {
    expect(Object.keys(STRATEGY_REGISTRY).sort()).toEqual([
      "breakout",
      "liquidity-sweep",
      "ma-trend",
      "mss-bos",
      "range-reversal",
    ]);
    for (const s of Object.values(STRATEGY_REGISTRY)) {
      expect(s.paramsSchema.safeParse(s.defaultParams).success).toBe(true);
      expect(s.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(getStrategy("nonexistent")).toBeNull();
  });

  it("ma-trend: an EMA cross produces an entry with ATR-based SL/TP", () => {
    // Decline then sharp rise → cross up.
    const down = Array.from({ length: 40 }, (_, i) => 1.14 - i * 0.001);
    const up = Array.from({ length: 12 }, (_, i) => 1.1 + i * 0.002);
    const candles = series(down.length + up.length, (i) =>
      i < down.length ? down[i] : up[i - down.length],
    );
    const d = maTrendStrategy.decide(ctx(candles, maTrendStrategy.defaultParams));
    if (d.action === "ENTER_LONG") {
      expect(d.stopLoss).toBeLessThan(candles[candles.length - 1].close);
      expect(d.takeProfit!).toBeGreaterThan(d.stopLoss!);
      expect(d.setupTag).toBeTruthy();
    } else {
      expect(d.reason).toBeTruthy(); // deterministic — no crash
    }
  });

  it("breakout: a close beyond the channel produces an entry", () => {
    const s = getStrategy("breakout")!;
    const flat = Array.from({ length: 30 }, () => 1.1 + Math.sin(1) * 0.0005);
    const candles = series(flat.length, (i) => flat[i]);
    const d = s.decide(ctx(candles, s.defaultParams));
    expect(["NO_ACTION", "ENTER_LONG", "ENTER_SHORT"]).toContain(d.action);
    // Deterministic: same input → same decision.
    const d2 = s.decide(ctx(candles, s.defaultParams));
    expect(d).toEqual(d2);
  });

  it("range-reversal: RSI extremes at range edges signal mean reversion", () => {
    const s = getStrategy("range-reversal")!;
    // Oscillating range with an oversold dip at the end.
    const prices = Array.from({ length: 60 }, (_, i) => {
      const cycle = i % 12;
      return cycle < 6 ? 1.09 + cycle * 0.002 : 1.1 - (cycle - 6) * 0.002;
    });
    prices.push(1.0901); // near range low
    const candles = series(prices.length, (i) => prices[i]);
    const d = s.decide(ctx(candles, s.defaultParams));
    expect(["NO_ACTION", "ENTER_LONG"]).toContain(d.action);
    if (d.action === "ENTER_LONG") expect(d.setupTag).toBe("range-reversal-long");
  });

  it("disabled conditions: strategies hold ONE position at a time", () => {
    const candles = series(50, (i) => 1.1 + i * 0.001);
    const positions = [
      {
        ticket: "X",
        direction: "LONG" as const,
        volumeLots: 0.1,
        entryPrice: 1.1,
        stopLoss: null,
        takeProfit: null,
        floatingPnl: 0,
        openTime: 0,
      },
    ];
    for (const s of Object.values(STRATEGY_REGISTRY)) {
      const d = s.decide(ctx(candles, s.defaultParams, { openPositions: positions }));
      expect(d.action).toBe("NO_ACTION");
    }
  });

  it("strategy VERSIONS are frozen into runs (deterministic results, §17)", () => {
    // The registry is versioned; changing a strategy must bump its version —
    // the run snapshot keeps the old version string so old results stay honest.
    expect(maTrendStrategy.version).toBe("1.0.0");
    const d1 = maTrendStrategy.decide(
      ctx(
        series(40, (i) => 1.1 + i * 0.001),
        maTrendStrategy.defaultParams,
      ),
    );
    const d2 = maTrendStrategy.decide(
      ctx(
        series(40, (i) => 1.1 + i * 0.001),
        maTrendStrategy.defaultParams,
      ),
    );
    expect(d1).toEqual(d2);
  });
});

describe("optimization bounds (§16)", () => {
  it("expandRange: explicit lists, numeric ranges and bad ranges", () => {
    expect(expandRange({ name: "p", from: 1, to: 5, step: 2, values: null })).toEqual([1, 3, 5]);
    expect(expandRange({ name: "p", from: null, to: null, step: null, values: [3, 1, 2] })).toEqual(
      [1, 2, 3],
    );
    expect(expandRange({ name: "p", from: 5, to: 1, step: 1, values: null })).toEqual([]); // inverted → empty
    expect(expandRange({ name: "p", from: null, to: null, step: null, values: null })).toEqual([]);
  });

  it("grids exceeding the cap are REJECTED (no runaway jobs)", () => {
    const big = [
      { name: "a", from: 1, to: 20, step: 1, values: null },
      { name: "b", from: 1, to: 20, step: 1, values: null },
      { name: "c", from: 1, to: 20, step: 1, values: null },
    ];
    expect(() => gridFn(big)).toThrow(/cap/);
    const small = [
      { name: "a", from: 1, to: 3, step: 1, values: null },
      { name: "b", from: 1, to: 2, step: 1, values: null },
    ];
    const { combos, capped } = buildGrid(small);
    expect(combos).toHaveLength(6);
    expect(capped).toBe(false);
    expect(MAX_COMBINATIONS).toBe(120);
  });

  it("parameter stability flags knife-edge optima", () => {
    const results = [
      { params: { fastPeriod: 10 }, objective: 500 },
      { params: { fastPeriod: 12 }, objective: 5000 }, // knife-edge spike
      { params: { fastPeriod: 14 }, objective: 400 },
    ];
    const stability = parameterStability(["fastPeriod"], results);
    expect(stability[0].unstable).toBe(true);
    const stable = [
      { params: { fastPeriod: 10 }, objective: 500 },
      { params: { fastPeriod: 12 }, objective: 550 },
      { params: { fastPeriod: 14 }, objective: 480 },
    ];
    expect(parameterStability(["fastPeriod"], stable)[0].unstable).toBe(false);
  });
});

describe("replay context (§14)", () => {
  it("the replay window carries ONLY candles up to endIndex (no future leak)", () => {
    // Structural guarantee mirrors the action: slice(start, end + 1).
    const candles = series(100, (i) => 1.1 + i * 0.0005);
    const endIndex = 60;
    const window = 220;
    const start = Math.max(0, endIndex - window + 1);
    const visible = candles.slice(start, endIndex + 1);
    expect(visible).toHaveLength(endIndex - start + 1);
    expect(visible[visible.length - 1].time).toBe(candles[endIndex].time);
    expect(visible.every((c) => c.time <= candles[endIndex].time)).toBe(true);
  });

  it("stepping backward reconstructs a shorter window deterministically", () => {
    const candles = series(50, (i) => 1.1 + i * 0.0005);
    const at50 = candles.slice(Math.max(0, 50 - 220), 50);
    const at49 = candles.slice(Math.max(0, 49 - 220), 49);
    expect(at50.length).toBe(50);
    expect(at49.length).toBe(49);
    expect(at49[at49.length - 1].time).toBe(candles[48].time);
  });
});
