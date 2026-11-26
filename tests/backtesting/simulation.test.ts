/**
 * Phase 11 — Execution simulation, risk & analytics tests (spec §20).
 * Pure — deterministic synthetic candles.
 */
import { describe, it, expect } from "vitest";
import { runSimulation, type SimulatorDeps } from "@/lib/backtesting/simulator";
import { computeAnalytics, drawdownSeries } from "@/lib/backtesting/analytics";
import { STRATEGY_REGISTRY } from "@/lib/backtesting/strategies";
import type { StrategyDefinition } from "@/lib/backtesting/types";
import { z } from "zod";
import { backtestConfigSchema, type BacktestConfig, type Candle } from "@/lib/backtesting/types";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import { resolveInstrumentSpec } from "@/lib/forex/instrument-spec";

const SPEC = resolveInstrumentSpec({ symbol: "EURUSD" });
if (!SPEC.ok) throw new Error("spec");
const spec = SPEC.spec;
const rates = buildReferenceRateProvider();
const deps: SimulatorDeps = { spec, rates };

// EURUSD: pipSize 0.0001 → pipette (point) = 0.00001. Spread 10 points = 0.00010.
const POINT = spec.pipetteSize ?? spec.pipSize / 10;

function baseConfig(overrides: Partial<BacktestConfig> = {}): BacktestConfig {
  return backtestConfigSchema.parse({
    market: {
      symbol: "EURUSD",
      timeframe: "M15",
      datasetId: "cj000000000000000000000000",
      startDate: "2026-01-01",
      endDate: "2026-02-01",
    },
    account: { startingBalance: 10000, currency: "USD", leverage: 100, riskPercentPerTrade: 1 },
    strategy: { key: "ma-trend", version: "1.0.0", params: {}, direction: "BOTH" },
    execution: {
      spreadModel: "FIXED",
      fixedSpreadPoints: 10,
      slippageModel: "FIXED_PIPS",
      slippageValue: 0,
      commissionModel: "NONE",
      commissionValue: 0,
      swapLongAnnualPercent: 0,
      swapShortAnnualPercent: 0,
    },
    risk: {
      sizingMethod: "FIXED_LOT",
      sizingValue: 0.1,
      maxOpenRiskPercent: 0,
      maxDailyLossPercent: 0,
      maxDrawdownPercent: 0,
      maxConcurrentPositions: 3,
      maxTradesPerDay: 50,
      maxConsecutiveLosses: 0,
      maxMarginUtilizationPercent: 80,
      maxExposurePercent: 0,
    },
    filters: {
      sessionStartUtc: "",
      sessionEndUtc: "",
      weekdays: [],
      newsBlackoutMinutes: 0,
      minAtrPercent: null,
      maxAtrPercent: null,
    },
    ...overrides,
  });
}

/** Deterministic candle factory: monotonic 15-min timestamps, weekends skipped. */
let candleCounter = 0;
function candleBar(open: number, high = open + 0.0005, low = open - 0.0005, close = open): Candle {
  let t = Date.UTC(2026, 0, 5, 0, 0) + candleCounter * 15 * 60_000;
  candleCounter++;
  const day = new Date(t).getUTCDay();
  const hour = new Date(t).getUTCHours();
  if (day === 5 && hour >= 22) t += 2 * 86_400_000 + 30 * 60_000;
  return { time: t, open, high, low, close, spread: 10 };
}

function mkSeries(prices: number[]): Candle[] {
  return prices.map((p, i) =>
    candleBar(
      p,
      Math.max(p, prices[Math.max(0, i - 1)]) + 0.0005,
      Math.min(p, prices[Math.max(0, i - 1)]) - 0.0005,
    ),
  );
}

function registerProbe(key: string, decide: StrategyDefinition["decide"]): void {
  STRATEGY_REGISTRY[key] = {
    key,
    name: key,
    description: "",
    version: "1",
    paramsSchema: z.object({}),
    indicators: [],
    defaultParams: {},
    decide,
  };
}
function unregisterProbe(key: string): void {
  delete STRATEGY_REGISTRY[key];
}

describe("chronological execution & no look-ahead (§8A)", () => {
  it("entries decided on bar close fill at the NEXT bar's open (+ spread)", () => {
    registerProbe("probe-enter", (ctx) =>
      ctx.openPositions.length > 0
        ? { action: "NO_ACTION", reason: "" }
        : { action: "ENTER_LONG", reason: "probe" },
    );
    try {
      const candles = [
        candleBar(1.1),
        candleBar(1.1005),
        candleBar(1.101),
        candleBar(1.1015),
        candleBar(1.102),
        candleBar(1.1025),
      ];
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-enter", version: "1", params: {}, direction: "BOTH" },
        }),
        deps,
      );
      expect(sim.trades).toHaveLength(1);
      // Decision at bar 1 (close 1.1005) → fill at bar 2 open (1.1010) + 10 points (0.0001).
      expect(sim.trades[0].entryPrice).toBeCloseTo(1.101 + 10 * POINT, 6);
      expect(sim.trades[0].entryPrice).toBeGreaterThan(candles[2].open);
    } finally {
      unregisterProbe("probe-enter");
    }
  });

  it("the strategy context NEVER contains future candles (structural probe)", () => {
    let lastSeenTime = 0;
    let decisionTime = 0;
    let violations = 0;
    registerProbe("probe-lookahead", (ctx) => {
      const last = ctx.candles[ctx.candles.length - 1];
      decisionTime = ctx.candles[ctx.index].time;
      if (last.time > decisionTime) violations++;
      lastSeenTime = Math.max(lastSeenTime, ctx.candles.length);
      return { action: "NO_ACTION", reason: "probe" };
    });
    try {
      const candles = mkSeries(Array.from({ length: 60 }, (_, i) => 1.1 + i * 0.0001));
      runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-lookahead", version: "1", params: {}, direction: "BOTH" },
        }),
        deps,
      );
    } finally {
      unregisterProbe("probe-lookahead");
    }
    expect(violations).toBe(0);
    expect(lastSeenTime).toBeLessThanOrEqual(60);
  });

  it("identical inputs produce IDENTICAL results (deterministic)", () => {
    const candles = mkSeries(Array.from({ length: 80 }, (_, i) => 1.1 + Math.sin(i / 6) * 0.003));
    const a = runSimulation(candles, baseConfig(), deps);
    const b = runSimulation(candles, baseConfig(), deps);
    expect(a.trades).toEqual(b.trades);
    expect(a.finalBalance).toBe(b.finalBalance);
  });
});

describe("SL/TP & ambiguous intrabar policy (§8C)", () => {
  it("counts ambiguous intrabar outcomes when both levels are inside one candle; SL fills first", () => {
    registerProbe("probe-sltp2", (ctx) => {
      if (ctx.openPositions.length > 0) return { action: "NO_ACTION", reason: "" };
      const price = ctx.candles[ctx.index].close;
      return {
        action: "ENTER_LONG",
        reason: "probe",
        stopLoss: price - 0.001,
        takeProfit: price + 0.001,
      };
    });
    try {
      const warmup = candleBar(1.1); // decisions start at i ≥ 1
      const decisionBar = candleBar(1.1); // decision close 1.1000 → SL 1.0990 / TP 1.1010
      const wide = candleBar(1.101, 1.1015, 1.0985, 1.1); // fill open 1.1010; low ≤ SL AND high ≥ TP
      const rest = Array.from({ length: 5 }, (_, i) => candleBar(1.1 + i * 0.0001));
      const sim = runSimulation(
        [warmup, decisionBar, wide, ...rest],
        baseConfig({
          strategy: { key: "probe-sltp2", version: "1", params: {}, direction: "BOTH" },
        }),
        deps,
      );
      expect(sim.ambiguousSlTpCount).toBe(1);
      const closed = sim.trades.find((t) => t.status === "CLOSED");
      expect(closed?.exitPrice).toBeCloseTo(1.099, 4); // STOP filled FIRST — never the favorable outcome
      expect(closed?.exitReason).toContain("ambiguous");
    } finally {
      unregisterProbe("probe-sltp2");
    }
  });

  it("TP fills when only the target is touched; SL fills when only the stop is touched", () => {
    registerProbe("probe-sltp3", (ctx) => {
      if (ctx.openPositions.length > 0) return { action: "NO_ACTION", reason: "" };
      const price = ctx.candles[ctx.index].close;
      return {
        action: "ENTER_LONG",
        reason: "probe",
        stopLoss: price - 0.001,
        takeProfit: price + 0.002,
      };
    });
    try {
      // Decision close 1.1000 → SL 1.0990 / TP 1.1020; fill at the NEXT bar open.
      const warmup = candleBar(1.1);
      const decision = candleBar(1.1);
      const tpBar = candleBar(1.1005, 1.103, 1.1, 1.1025); // high ≥ TP only
      const sim1 = runSimulation(
        [warmup, decision, tpBar],
        baseConfig({
          strategy: { key: "probe-sltp3", version: "1", params: {}, direction: "BOTH" },
        }),
        deps,
      );
      expect(sim1.trades[0]?.exitReason).toBe("TP");
      const slBar = candleBar(1.1005, 1.1008, 1.0985, 1.1); // low ≤ SL only
      const sim2 = runSimulation(
        [warmup, candleBar(1.1), slBar],
        baseConfig({
          strategy: { key: "probe-sltp3", version: "1", params: {}, direction: "BOTH" },
        }),
        deps,
      );
      expect(sim2.trades[0]?.exitReason).toBe("SL");
    } finally {
      unregisterProbe("probe-sltp3");
    }
  });
});

describe("costs (§8D–§8G)", () => {
  it("spread raises long entry fills and is recorded as a cost", () => {
    registerProbe("probe-enter2", (ctx) =>
      ctx.openPositions.length > 0
        ? { action: "NO_ACTION", reason: "" }
        : { action: "ENTER_LONG", reason: "probe" },
    );
    try {
      const candles = [
        candleBar(1.1),
        candleBar(1.1005),
        candleBar(1.101),
        candleBar(1.1015),
        candleBar(1.102),
        candleBar(1.1025),
      ];
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-enter2", version: "1", params: {}, direction: "BOTH" },
        }),
        deps,
      );
      expect(sim.trades[0].entryPrice).toBeCloseTo(1.101 + 10 * POINT, 6);
      expect(sim.trades[0].spreadCost).toBeGreaterThan(0);
    } finally {
      unregisterProbe("probe-enter2");
    }
  });

  it("commission per lot round-turn is charged and reported", () => {
    registerProbe("probe-comm", (ctx) =>
      ctx.openPositions.length > 0
        ? { action: "NO_ACTION", reason: "" }
        : { action: "ENTER_LONG", reason: "probe" },
    );
    try {
      const candles = [
        candleBar(1.1),
        candleBar(1.1005),
        candleBar(1.101),
        candleBar(1.1015),
        candleBar(1.102),
        candleBar(1.1025),
      ];
      const cfg = baseConfig({
        strategy: { key: "probe-comm", version: "1", params: {}, direction: "BOTH" },
        execution: {
          spreadModel: "FIXED",
          fixedSpreadPoints: 0,
          slippageModel: "FIXED_PIPS",
          slippageValue: 0,
          commissionModel: "PER_LOT_ROUND_TRIP",
          commissionValue: 7,
          swapLongAnnualPercent: 0,
          swapShortAnnualPercent: 0,
        },
      });
      const sim = runSimulation(candles, cfg, deps);
      expect(sim.trades[0].commission).toBeCloseTo(7 * 0.1, 2);
    } finally {
      unregisterProbe("probe-comm");
    }
  });

  it("slippage (FIXED_PIPS) is applied adversely", () => {
    registerProbe("probe-slip", (ctx) =>
      ctx.openPositions.length > 0
        ? { action: "NO_ACTION", reason: "" }
        : { action: "ENTER_LONG", reason: "probe" },
    );
    try {
      const candles = [
        candleBar(1.1),
        candleBar(1.1005),
        candleBar(1.101),
        candleBar(1.1015),
        candleBar(1.102),
        candleBar(1.1025),
      ];
      const cfg = baseConfig({
        strategy: { key: "probe-slip", version: "1", params: {}, direction: "BOTH" },
        execution: {
          spreadModel: "FIXED",
          fixedSpreadPoints: 0,
          slippageModel: "FIXED_PIPS",
          slippageValue: 2,
          commissionModel: "NONE",
          commissionValue: 0,
          swapLongAnnualPercent: 0,
          swapShortAnnualPercent: 0,
        },
      });
      const sim = runSimulation(candles, cfg, deps);
      expect(sim.trades[0].entryPrice).toBeCloseTo(1.101 + 2 * spec.pipSize, 6); // 2 pips adverse
      expect(sim.trades[0].slippageCost).toBeGreaterThan(0);
    } finally {
      unregisterProbe("probe-slip");
    }
  });
});

describe("position sizing & risk gates (§9/§10)", () => {
  it("FIXED_LOT below the broker minimum is skipped with a reason", () => {
    registerProbe("probe-min", (ctx) =>
      ctx.openPositions.length > 0
        ? { action: "NO_ACTION", reason: "" }
        : { action: "ENTER_LONG", reason: "probe" },
    );
    try {
      const candles = [
        candleBar(1.1),
        candleBar(1.1005),
        candleBar(1.101),
        candleBar(1.1015),
        candleBar(1.102),
        candleBar(1.1025),
      ];
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-min", version: "1", params: {}, direction: "BOTH" },
          risk: {
            sizingMethod: "FIXED_LOT",
            sizingValue: 0.001,
            maxOpenRiskPercent: 0,
            maxDailyLossPercent: 0,
            maxDrawdownPercent: 0,
            maxConcurrentPositions: 3,
            maxTradesPerDay: 50,
            maxConsecutiveLosses: 0,
            maxMarginUtilizationPercent: 80,
            maxExposurePercent: 0,
          },
        }),
        deps,
      );
      expect(sim.trades).toHaveLength(0);
      expect(
        sim.skipped.some(
          (s) => s.reason === "SIZING_REJECTED" && s.detail?.includes("below broker minimum"),
        ),
      ).toBe(true);
    } finally {
      unregisterProbe("probe-min");
    }
  });

  it("risk-based sizing without a stop-loss is rejected (missing SL ≠ zero risk)", () => {
    registerProbe("probe-nostop", (ctx) =>
      ctx.openPositions.length > 0
        ? { action: "NO_ACTION", reason: "" }
        : { action: "ENTER_LONG", reason: "probe" },
    );
    try {
      const candles = [
        candleBar(1.1),
        candleBar(1.1005),
        candleBar(1.101),
        candleBar(1.1015),
        candleBar(1.102),
        candleBar(1.1025),
      ];
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-nostop", version: "1", params: {}, direction: "BOTH" },
          risk: {
            sizingMethod: "PERCENT_BALANCE",
            sizingValue: 0.01,
            maxOpenRiskPercent: 0,
            maxDailyLossPercent: 0,
            maxDrawdownPercent: 0,
            maxConcurrentPositions: 3,
            maxTradesPerDay: 50,
            maxConsecutiveLosses: 0,
            maxMarginUtilizationPercent: 80,
            maxExposurePercent: 0,
          },
        }),
        deps,
      );
      expect(sim.trades).toHaveLength(0);
      expect(sim.skipped.some((s) => s.detail?.includes("NO_STOP_LOSS"))).toBe(true);
    } finally {
      unregisterProbe("probe-nostop");
    }
  });

  it("max concurrent positions blocks further entries with recorded reasons", () => {
    registerProbe("probe-always", () => ({
      action: "ENTER_LONG",
      reason: "probe",
      stopLoss: 1.0,
      takeProfit: 1.2,
    }));
    try {
      const candles = mkSeries(Array.from({ length: 60 }, (_, i) => 1.1 + i * 0.0002));
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-always", version: "1", params: {}, direction: "BOTH" },
          risk: {
            sizingMethod: "FIXED_LOT",
            sizingValue: 0.01,
            maxOpenRiskPercent: 0,
            maxDailyLossPercent: 0,
            maxDrawdownPercent: 0,
            maxConcurrentPositions: 1,
            maxTradesPerDay: 50,
            maxConsecutiveLosses: 0,
            maxMarginUtilizationPercent: 80,
            maxExposurePercent: 0,
          },
        }),
        deps,
      );
      expect(sim.trades.length).toBeGreaterThanOrEqual(1);
      expect(sim.skipped.some((s) => s.reason === "MAX_CONCURRENT_POSITIONS")).toBe(true);
    } finally {
      unregisterProbe("probe-always");
    }
  });

  it("max drawdown halts the simulation with a reason", () => {
    registerProbe("probe-lose", (ctx) =>
      ctx.openPositions.length > 0
        ? { action: "NO_ACTION", reason: "" }
        : { action: "ENTER_LONG", reason: "probe", stopLoss: 1.0, takeProfit: 1.5 },
    );
    try {
      const up = Array.from({ length: 30 }, (_, i) => 1.1 + i * 0.001);
      const down = Array.from({ length: 10 }, (_, i) => 1.129 - i * 0.004);
      const candles = mkSeries([...up, ...down]);
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-lose", version: "1", params: {}, direction: "BOTH" },
          risk: {
            sizingMethod: "FIXED_LOT",
            sizingValue: 1,
            maxOpenRiskPercent: 0,
            maxDailyLossPercent: 0,
            maxDrawdownPercent: 5,
            maxConcurrentPositions: 3,
            maxTradesPerDay: 50,
            maxConsecutiveLosses: 0,
            maxMarginUtilizationPercent: 80,
            maxExposurePercent: 0,
          },
        }),
        deps,
      );
      expect(sim.haltedReason).toMatch(/Max drawdown 5%/);
    } finally {
      unregisterProbe("probe-lose");
    }
  });

  it("daily loss limit pauses entries for the rest of the day", () => {
    // Always signals — the concurrent-position cap enforces the discipline;
    // trailing 0.003 SL realizes losses once the price turns down.
    registerProbe("probe-dayloss", (ctx) => {
      const price = ctx.candles[ctx.index].close;
      return {
        action: "ENTER_LONG",
        reason: "probe",
        stopLoss: price - 0.003,
        takeProfit: price + 1,
      };
    });
    try {
      const up = Array.from({ length: 30 }, (_, i) => 1.1 + i * 0.001);
      // Falls past the first entry's SL (~1.099): realized loss → daily gate.
      const down = Array.from({ length: 34 }, (_, i) => 1.128 - i * 0.001);
      const candles = mkSeries([...up, ...down]);
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-dayloss", version: "1", params: {}, direction: "BOTH" },
          risk: {
            sizingMethod: "FIXED_LOT",
            sizingValue: 1,
            maxOpenRiskPercent: 0,
            maxDailyLossPercent: 2,
            maxDrawdownPercent: 0,
            maxConcurrentPositions: 1,
            maxTradesPerDay: 50,
            maxConsecutiveLosses: 0,
            maxMarginUtilizationPercent: 80,
            maxExposurePercent: 0,
          },
        }),
        deps,
      );
      expect(sim.skipped.some((s) => s.reason === "DAILY_LOSS_LIMIT")).toBe(true);
    } finally {
      unregisterProbe("probe-dayloss");
    }
  });

  it("session and direction filters skip entries with reasons", () => {
    registerProbe("probe-filtered", () => ({
      action: "ENTER_LONG",
      reason: "probe",
      stopLoss: 1.0,
      takeProfit: 1.2,
    }));
    try {
      const candles = mkSeries(Array.from({ length: 80 }, (_, i) => 1.1 + i * 0.0002));
      // Direction filter: probe always goes long, SHORT-only config skips them.
      const sim1 = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-filtered", version: "1", params: {}, direction: "SHORT" },
        }),
        deps,
      );
      expect(sim1.trades).toHaveLength(0);
      expect(sim1.skipped.some((s) => s.reason === "DIRECTION_FILTER")).toBe(true);
      // Session filter: 01:00–02:00 UTC window → bars outside it are skipped.
      const sim2 = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-filtered", version: "1", params: {}, direction: "BOTH" },
          filters: {
            sessionStartUtc: "01:00",
            sessionEndUtc: "02:00",
            weekdays: [],
            newsBlackoutMinutes: 0,
            minAtrPercent: null,
            maxAtrPercent: null,
          },
        }),
        deps,
      );
      expect(sim2.skipped.some((s) => s.reason === "SESSION_FILTER")).toBe(true);
    } finally {
      unregisterProbe("probe-filtered");
    }
  });

  it("max trades per day stops further entries that day", () => {
    registerProbe("probe-perday", () => ({
      action: "ENTER_LONG",
      reason: "probe",
      stopLoss: 1.0,
      takeProfit: 1.2,
    }));
    try {
      const candles = mkSeries(Array.from({ length: 80 }, (_, i) => 1.1 + i * 0.0002));
      const sim = runSimulation(
        candles,
        baseConfig({
          strategy: { key: "probe-perday", version: "1", params: {}, direction: "BOTH" },
          risk: {
            sizingMethod: "FIXED_LOT",
            sizingValue: 0.01,
            maxOpenRiskPercent: 0,
            maxDailyLossPercent: 0,
            maxDrawdownPercent: 0,
            maxConcurrentPositions: 50,
            maxTradesPerDay: 2,
            maxConsecutiveLosses: 0,
            maxMarginUtilizationPercent: 80,
            maxExposurePercent: 0,
          },
        }),
        deps,
      );
      expect(sim.skipped.some((s) => s.reason === "MAX_TRADES_PER_DAY")).toBe(true);
    } finally {
      unregisterProbe("probe-perday");
    }
  });
});

describe("analytics (§12)", () => {
  it("win rate, profit factor, expectancy; Sharpe undefined with few samples (never fake 0)", () => {
    const trades = [tradeRow(1, 100), tradeRow(2, -50), tradeRow(3, 0), tradeRow(4, 200)];
    const sim = {
      trades,
      equityCurve: equityFor(trades),
      skipped: [],
      warnings: [],
      assumptions: {} as never,
      haltedReason: null,
      finalBalance: 10250,
      finalEquity: 10250,
      finalFloatingPnl: 0,
      openPositionsAtEnd: [],
      ambiguousSlTpCount: 0,
      barsProcessed: 100,
      peakEquity: 10250,
      maxDrawdownPercent: 2,
    } as unknown as Parameters<typeof computeAnalytics>[0];
    const a = computeAnalytics(sim, 10000);
    expect(a.core.closedTrades).toBe(4);
    expect(a.core.winningTrades).toBe(2);
    expect(a.core.breakEvenTrades).toBe(1);
    expect(a.core.winRatePercent).toBe(50);
    expect(a.core.profitFactor).toBeCloseTo(6, 1); // 300 / 50
    expect(a.core.expectancy).toBeCloseTo(62.5, 1);
    expect(a.core.sharpeRatio).toBeNull();
    expect(a.sampleSizeWarning).toMatch(/too small/);
  });

  it("drawdown series measures from the running peak", () => {
    const series = drawdownSeries([
      { time: 1, equity: 100, balance: 100, drawdownPercent: 0 },
      { time: 2, equity: 120, balance: 120, drawdownPercent: 0 },
      { time: 3, equity: 90, balance: 90, drawdownPercent: 25 },
      { time: 4, equity: 110, balance: 110, drawdownPercent: 8.33 },
    ]);
    expect(series[2].ddPercent).toBeCloseTo(25, 1);
    expect(series[3].ddPercent).toBeCloseTo(8.33, 1);
  });

  it("breakdowns bucket by direction and weekday", () => {
    const trades = [tradeRow(1, 100, "LONG"), tradeRow(2, -50, "SHORT")];
    const sim = {
      trades,
      equityCurve: equityFor(trades),
      skipped: [],
      warnings: [],
      assumptions: {} as never,
      haltedReason: null,
      finalBalance: 10050,
      finalEquity: 10050,
      finalFloatingPnl: 0,
      openPositionsAtEnd: [],
      ambiguousSlTpCount: 0,
      barsProcessed: 10,
      peakEquity: 10050,
      maxDrawdownPercent: 0.5,
    } as unknown as Parameters<typeof computeAnalytics>[0];
    const a = computeAnalytics(sim, 10000);
    expect(a.breakdowns.direction.find((b) => b.key === "LONG")?.trades).toBe(1);
    expect(a.breakdowns.direction.find((b) => b.key === "SHORT")?.netProfit).toBe(-50);
    expect(a.breakdowns.dayOfWeek.length).toBeGreaterThan(0);
  });
});

// ─── helpers ─────────────────────────────────────────────────────────────────

function tradeRow(
  seq: number,
  profit: number,
  direction: "LONG" | "SHORT" = "LONG",
): import("@/lib/backtesting/types").SimTradeRecord {
  const entry = Date.UTC(2026, 0, 5, 10, 0) + seq * 3_600_000;
  return {
    seq,
    ticket: `T${seq}`,
    direction,
    volumeLots: 0.1,
    entryTime: entry,
    entryPrice: 1.1,
    exitTime: entry + 3_600_000,
    exitPrice: 1.105,
    stopLoss: 1.095,
    takeProfit: 1.11,
    profit,
    grossProfit: profit,
    commission: 0,
    swap: 0,
    spreadCost: 0,
    slippageCost: 0,
    rMultiple: profit / 10,
    status: "CLOSED",
    entryReason: "test",
    exitReason: "TP",
    partialExits: 0,
    durationMs: 3_600_000,
    setupTag: "test",
  };
}

function equityFor(
  trades: { profit: number; exitTime: number | null }[],
): { time: number; equity: number; balance: number; drawdownPercent: number }[] {
  let eq = 10000;
  const out = [{ time: Date.UTC(2026, 0, 5), equity: eq, balance: eq, drawdownPercent: 0 }];
  for (const t of trades) {
    eq += t.profit;
    out.push({
      time: t.exitTime ?? Date.UTC(2026, 0, 6),
      equity: eq,
      balance: eq,
      drawdownPercent: 0,
    });
  }
  return out;
}
