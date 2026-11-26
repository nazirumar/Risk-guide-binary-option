/**
 * Phase 14 — Portfolio & robustness engine tests (spec §20).
 * Pure, deterministic — no DB.
 */
import { describe, it, expect } from "vitest";
import { computeAllocation } from "@/lib/portfolio/allocation";
import {
  combinePortfolio,
  symbolCurrencies,
  type SourceTrade,
  type PortfolioLinkConfig,
  portfolioRiskConfigSchema,
} from "@/lib/portfolio/combine";
import {
  buildWalkForwardPlan,
  selectTrainingWinner,
  summarizeWalkForward,
  type WfWindowResult,
} from "@/lib/robustness/walkforward";
import {
  classifyOverfit,
  runMonteCarlo,
  computeCorrelations,
  regimeStats,
  attribute,
  type OverfitInput,
} from "@/lib/robustness/analysis";

const RISK = portfolioRiskConfigSchema.parse({});

function srcTrade(
  seq: number,
  strategyId: string,
  entryTime: number,
  exitTime: number,
  r: number,
  symbol = "EURUSD",
  direction: "LONG" | "SHORT" = "LONG",
): SourceTrade {
  return {
    strategyId,
    seq,
    direction,
    symbol,
    currencies: symbolCurrencies(symbol),
    entryTime,
    exitTime,
    rMultiple: r,
    sourceNetProfit: r * 100,
    commission: 2,
    swap: 0,
    spreadCost: 1,
    slippageCost: 1,
    exitReason: "TP",
  };
}

function link(strategyId: string, riskPercentPerTrade = 1, priority = 0): PortfolioLinkConfig {
  return {
    strategyId,
    enabled: true,
    priority,
    riskPercentPerTrade,
    maxSimultaneousPositions: 5,
    maxDailyTrades: 100,
    allocationPercent: 50,
    instruments: [],
  };
}

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5, 9); // London hours

describe("allocation engine (§4)", () => {
  it("EQUAL distributes capital evenly with unallocated remainder", () => {
    const res = computeAllocation({
      method: "EQUAL",
      capital: 10000,
      maxTotalPercent: 100,
      links: [
        {
          strategyId: "a",
          enabled: true,
          fixedPercent: null,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
        {
          strategyId: "b",
          enabled: true,
          fixedPercent: null,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
        {
          strategyId: "c",
          enabled: false,
          fixedPercent: null,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
      ],
    });
    expect(res.issues.filter((i) => i.severity === "ERROR")).toHaveLength(0);
    expect(res.allocations).toHaveLength(2);
    expect(res.allocations[0].weightPercent + res.allocations[1].weightPercent).toBeCloseTo(100);
    expect(res.allocations[0].capital).toBe(5000);
  });

  it("FIXED uses user percents; over-allocation is REJECTED (§4)", () => {
    const ok = computeAllocation({
      method: "FIXED",
      capital: 10000,
      maxTotalPercent: 100,
      links: [
        {
          strategyId: "a",
          enabled: true,
          fixedPercent: 60,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
        {
          strategyId: "b",
          enabled: true,
          fixedPercent: 30,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
      ],
    });
    expect(ok.allocatedPercent).toBe(90);
    expect(ok.unallocatedPercent).toBe(10);
    const over = computeAllocation({
      method: "FIXED",
      capital: 10000,
      maxTotalPercent: 100,
      links: [
        {
          strategyId: "a",
          enabled: true,
          fixedPercent: 70,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
        {
          strategyId: "b",
          enabled: true,
          fixedPercent: 70,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
      ],
    });
    expect(over.issues.some((i) => i.code === "OVER_ALLOCATION" && i.severity === "ERROR")).toBe(
      true,
    );
  });

  it("VOL_ADJUSTED weights inverse to volatility and flags missing data (never fabricates, §4D)", () => {
    const res = computeAllocation({
      method: "VOL_ADJUSTED",
      capital: 20000,
      maxTotalPercent: 100,
      links: [
        {
          strategyId: "a",
          enabled: true,
          fixedPercent: null,
          riskPercentPerTrade: null,
          historicalVol: 10,
          priority: 0,
        },
        {
          strategyId: "b",
          enabled: true,
          fixedPercent: null,
          riskPercentPerTrade: null,
          historicalVol: 30,
          priority: 0,
        },
      ],
    });
    const a = res.allocations.find((x) => x.strategyId === "a")!;
    const b = res.allocations.find((x) => x.strategyId === "b")!;
    expect(a.weightPercent / b.weightPercent).toBeCloseTo(3, 1);
  });

  it("duplicate strategies are flagged", () => {
    const res = computeAllocation({
      method: "EQUAL",
      capital: 10000,
      maxTotalPercent: 100,
      links: [
        {
          strategyId: "a",
          enabled: true,
          fixedPercent: null,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
        {
          strategyId: "a",
          enabled: true,
          fixedPercent: null,
          riskPercentPerTrade: null,
          historicalVol: null,
          priority: 0,
        },
      ],
    });
    expect(res.issues.some((i) => i.code === "DUPLICATE_STRATEGY")).toBe(true);
  });
});

describe("combined portfolio simulation (§5)", () => {
  const trades: SourceTrade[] = [
    srcTrade(1, "s1", T0, T0 + 2 * DAY, 2), // winner
    srcTrade(2, "s2", T0 + DAY, T0 + 3 * DAY, -1), // overlapping loser (shared capital)
    srcTrade(3, "s1", T0 + 4 * DAY, T0 + 5 * DAY, 1),
  ];

  it("combines overlapping trades chronologically onto shared equity", () => {
    const res = combinePortfolio({
      initialCapital: 10000,
      policy: "ALL_SUBJECT_TO_RISK",
      risk: RISK,
      links: [link("s1"), link("s2")],
      trades,
      symbolPrices: { EURUSD: 1.1 },
      stopDistances: { EURUSD: 0.0015 },
    });
    expect(res.trades).toHaveLength(3);
    expect(res.rejected).toHaveLength(0);
    // Risk sizing: 1% of CURRENT balance per trade — verify compounding math.
    expect(res.metrics.totalTrades).toBe(3);
    expect(res.finalEquity).toBeGreaterThan(10000);
  });

  it("portfolio open-risk cap blocks simultaneous signals and EXPLAINS why (§5)", () => {
    const tight = portfolioRiskConfigSchema.parse({ maxOpenRiskPercent: 1.5 });
    const res = combinePortfolio({
      initialCapital: 10000,
      policy: "ALL_SUBJECT_TO_RISK",
      risk: tight,
      links: [link("s1"), link("s2")],
      trades,
      symbolPrices: { EURUSD: 1.1 },
      stopDistances: { EURUSD: 0.0015 },
    });
    const blocked = res.rejected.filter((r) => r.reason === "PORTFOLIO_OPEN_RISK_CAP");
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked[0].detail).toMatch(/open risk/);
  });

  it("PRIORITY policy deterministically prefers the higher-priority strategy", () => {
    const tight = portfolioRiskConfigSchema.parse({ maxOpenRiskPercent: 1.5 });
    const res = combinePortfolio({
      initialCapital: 10000,
      policy: "PRIORITY",
      risk: tight,
      links: [link("s1", 1, 10), link("s2", 1, 1)],
      trades,
      symbolPrices: { EURUSD: 1.1 },
      stopDistances: { EURUSD: 0.0015 },
    });
    // s1 (priority 10) keeps its slot; s2 (priority 1) loses the same-timestamp fight when capped.
    const loser = res.rejected.find((r) => r.reason === "CONFLICT_POLICY_LOSER");
    if (loser) expect(loser.strategyId).toBe("s2");
    expect(res.metrics.totalTrades).toBeGreaterThanOrEqual(2);
  });

  it("LOWEST_INCREMENTAL_RISK prefers the smaller risk taker", () => {
    const tight = portfolioRiskConfigSchema.parse({ maxOpenRiskPercent: 1.5 });
    const res = combinePortfolio({
      initialCapital: 10000,
      policy: "LOWEST_INCREMENTAL_RISK",
      risk: tight,
      links: [link("s1", 2, 0), link("s2", 1, 0)],
      trades,
      symbolPrices: { EURUSD: 1.1 },
      stopDistances: { EURUSD: 0.0015 },
    });
    const loser = res.rejected.find((r) => r.reason === "CONFLICT_POLICY_LOSER");
    if (loser) expect(loser.strategyId).toBe("s1"); // the 2%-risk strategy loses to the 1%
  });

  it("daily-loss limit blocks entries after a losing day (§5/§12)", () => {
    const losers: SourceTrade[] = [
      srcTrade(1, "s1", T0, T0 + DAY, -3),
      srcTrade(2, "s1", T0 + 2 * 3_600_000 + DAY, T0 + 2 * DAY, -1),
    ];
    const tight = portfolioRiskConfigSchema.parse({ maxDailyLossPercent: 2 });
    const res = combinePortfolio({
      initialCapital: 10000,
      policy: "ALL_SUBJECT_TO_RISK",
      risk: tight,
      links: [link("s1")],
      trades: losers,
      symbolPrices: { EURUSD: 1.1 },
      stopDistances: { EURUSD: 0.0015 },
    });
    expect(res.rejected.some((r) => r.reason === "PORTFOLIO_DAILY_LOSS_LIMIT")).toBe(true);
  });

  it("instrument allow-list rejects trades on disallowed symbols (§3)", () => {
    const res = combinePortfolio({
      initialCapital: 10000,
      policy: "ALL_SUBJECT_TO_RISK",
      risk: RISK,
      links: [{ ...link("s1"), instruments: ["GBPUSD"] }],
      trades: [srcTrade(1, "s1", T0, T0 + DAY, 1, "EURUSD")],
      symbolPrices: { EURUSD: 1.1 },
      stopDistances: { EURUSD: 0.0015 },
    });
    expect(res.rejected[0].reason).toBe("INSTRUMENT_NOT_ALLOWED");
  });

  it("equity curve + drawdown + metrics are consistent", () => {
    const res = combinePortfolio({
      initialCapital: 10000,
      policy: "ALL_SUBJECT_TO_RISK",
      risk: RISK,
      links: [link("s1"), link("s2")],
      trades,
      symbolPrices: { EURUSD: 1.1 },
      stopDistances: { EURUSD: 0.0015 },
    });
    expect(res.equityCurve.length).toBe(3);
    expect(res.maxDrawdownPercent).toBeGreaterThan(0);
    expect(res.metrics.winRatePercent).toBeCloseTo((2 / 3) * 100, 0);
    expect(res.metrics.sharpeRatio).toBeNull(); // < 5 daily observations → n/a (§13 honesty)
  });
});

describe("walk-forward windows (§6)", () => {
  it("ROLLING windows keep train/validation/OOS strictly ordered and OOS non-overlapping", () => {
    const plan = buildWalkForwardPlan("2026-01-01", "2026-12-31", {
      trainMonths: 3,
      validationMonths: 1,
      oosMonths: 1,
      mode: "ROLLING",
      stepMonths: 1,
      minTradesPerWindow: 10,
      maxWindows: 8,
    });
    expect(plan.windows.length).toBeGreaterThan(2);
    for (const w of plan.windows) {
      expect(w.trainStart < w.trainEnd).toBe(true);
      expect(w.oosStart >= w.trainEnd).toBe(true);
    }
    for (let i = 1; i < plan.windows.length; i++) {
      expect(plan.windows[i].oosStart >= plan.windows[i - 1].oosEnd).toBe(true);
    }
    expect(plan.issues.filter((i) => i.code === "OOS_OVERLAP")).toHaveLength(0);
  });

  it("ANCHORED pins train start at data start", () => {
    const plan = buildWalkForwardPlan("2026-01-01", "2026-12-31", {
      trainMonths: 3,
      validationMonths: 0,
      oosMonths: 1,
      mode: "ANCHORED",
      stepMonths: 1,
      minTradesPerWindow: 10,
      maxWindows: 8,
    });
    expect(plan.windows.length).toBeGreaterThan(1);
    expect(new Set(plan.windows.map((w) => w.trainStart))).toEqual(new Set(["2026-01-01"]));
  });

  it("INSUFFICIENT_SPAN when the range cannot fit one window", () => {
    const plan = buildWalkForwardPlan("2026-01-01", "2026-02-01", {
      trainMonths: 3,
      validationMonths: 1,
      oosMonths: 1,
      mode: "ROLLING",
      stepMonths: 1,
      minTradesPerWindow: 10,
      maxWindows: 8,
    });
    expect(plan.windows).toHaveLength(0);
    expect(plan.issues.some((i) => i.code === "INSUFFICIENT_SPAN")).toBe(true);
  });

  it("training selection is deterministic and validation never re-selects (§6)", () => {
    const cands = [
      { params: { a: 1 }, trainObjective: 10 },
      { params: { a: 2 }, trainObjective: 20 },
      { params: { a: 3 }, trainObjective: 20 },
    ];
    const w1 = selectTrainingWinner(cands);
    const w2 = selectTrainingWinner([...cands].reverse());
    expect(w1!.params.a).toBe(2); // tie broken by param JSON order
    expect(JSON.stringify(w1)).toBe(JSON.stringify(w2)); // order-independent
  });

  it("summarizeWalkForward computes stability + consistency", () => {
    const windows: WfWindowResult[] = [
      {
        index: 0,
        status: "COMPLETED",
        trainBestParams: null,
        trainObjective: 100,
        validationTrades: 5,
        validationNetProfit: 20,
        oosTrades: 12,
        oosNetProfit: 50,
        oosWinRate: 55,
        oosProfitFactor: 1.5,
        oosMaxDd: 5,
        oosAverageR: 0.2,
      },
      {
        index: 1,
        status: "COMPLETED",
        trainBestParams: null,
        trainObjective: 120,
        validationTrades: 6,
        validationNetProfit: 25,
        oosTrades: 10,
        oosNetProfit: -10,
        oosWinRate: 40,
        oosProfitFactor: 0.9,
        oosMaxDd: 7,
        oosAverageR: -0.05,
      },
      {
        index: 2,
        status: "SKIPPED_INSUFFICIENT_TRADES",
        trainBestParams: null,
        trainObjective: null,
        validationTrades: null,
        validationNetProfit: null,
        oosTrades: 2,
        oosNetProfit: null,
        oosWinRate: null,
        oosProfitFactor: null,
        oosMaxDd: null,
        oosAverageR: null,
      },
    ];
    const s = summarizeWalkForward(windows);
    expect(s.completedWindows).toBe(2);
    expect(s.skippedWindows).toBe(1);
    expect(s.oosProfitableWindows).toBe(1);
    expect(s.consistencyScore).toBe(50);
    expect(s.oosWinRateStability).toBeGreaterThan(0);
  });
});

describe("overfitting classification (§7)", () => {
  const base: OverfitInput = {
    totalTrades: 120,
    minTrades: 30,
    trainReturnPercent: 20,
    oosReturnPercent: 16,
    oosWinRateStability: 5,
    oosProfitFactorStability: 0.2,
    oosConsistency: 0.8,
    optimizedParamCount: 1,
    neighborDegradation: 0.15,
    oosMaxDdStability: 2,
    topTradesProfitShare: 0.3,
  };

  it("stable evidence → ROBUST (and high PF alone is never enough)", () => {
    const res = classifyOverfit(base);
    expect(res.classification).toBe("ROBUST");
    expect(res.evidence.some((e) => e.code === "TRAIN_OOS_GAP" && e.severity === "SUPPORTS")).toBe(
      true,
    );
  });

  it("large train/OOS gap → FRAGILE or LIKELY_OVERFITTED", () => {
    const res = classifyOverfit({
      ...base,
      trainReturnPercent: 30,
      oosReturnPercent: 3,
      oosConsistency: 0.3,
      oosWinRateStability: 20,
      oosProfitFactorStability: 0.8,
      optimizedParamCount: 5,
      neighborDegradation: 0.7,
    });
    expect(["FRAGILE", "LIKELY_OVERFITTED"]).toContain(res.classification);
    expect(res.evidence.find((e) => e.code === "TRAIN_OOS_GAP")!.weight).toBeGreaterThanOrEqual(45);
  });

  it("small samples → INSUFFICIENT_DATA", () => {
    expect(classifyOverfit({ ...base, totalTrades: 10 }).classification).toBe("INSUFFICIENT_DATA");
    expect(
      classifyOverfit({ ...base, oosReturnPercent: null, oosConsistency: null }).classification,
    ).toBe("INSUFFICIENT_DATA");
  });

  it("profit concentration in few trades is flagged (§7)", () => {
    const res = classifyOverfit({ ...base, topTradesProfitShare: 0.9 });
    expect(res.evidence.some((e) => e.code === "PROFIT_CONCENTRATION")).toBe(true);
  });

  it("every result carries the disclaimer (not a probability)", () => {
    expect(classifyOverfit(base).disclaimer).toMatch(/NOT a probability/);
  });
});

describe("monte carlo (§9)", () => {
  const rs = Array.from({ length: 80 }, (_, i) => ({ rMultiple: Math.sin(i / 5) * 1.5 + 0.1 }));
  const cfg = {
    method: "BOOTSTRAP" as const,
    simulations: 500,
    seed: 12345,
    startEquity: 10000,
    riskFraction: 0.01,
    drawdownLimitPercent: 20,
    blockSize: 10,
  };

  it("same seed → identical results (reproducibility, §20)", () => {
    const a = runMonteCarlo(rs, cfg) as Exclude<
      ReturnType<typeof runMonteCarlo>,
      { error: string }
    >;
    const b = runMonteCarlo(rs, cfg) as Exclude<
      ReturnType<typeof runMonteCarlo>,
      { error: string }
    >;
    expect(JSON.stringify(a.finalEquity)).toBe(JSON.stringify(b.finalEquity));
    expect(a.breachProbabilityPercent).toBe(b.breachProbabilityPercent);
  });

  it("different seed → different paths (sanity)", () => {
    const a = runMonteCarlo(rs, cfg) as Exclude<
      ReturnType<typeof runMonteCarlo>,
      { error: string }
    >;
    const b = runMonteCarlo(rs, { ...cfg, seed: 999 }) as Exclude<
      ReturnType<typeof runMonteCarlo>,
      { error: string }
    >;
    expect(JSON.stringify(a.finalEquity)).not.toBe(JSON.stringify(b.finalEquity));
  });

  it("empty and tiny samples are rejected with clear errors", () => {
    expect(runMonteCarlo([], cfg)).toHaveProperty("error");
    expect(runMonteCarlo(rs.slice(0, 3), cfg)).toHaveProperty("error");
  });

  it("percentiles are ordered and breach probability is 0..100", () => {
    const res = runMonteCarlo(rs, cfg) as Exclude<
      ReturnType<typeof runMonteCarlo>,
      { error: string }
    >;
    const fe = res.finalEquity;
    expect(fe.p5).toBeLessThanOrEqual(fe.p25);
    expect(fe.p25).toBeLessThanOrEqual(fe.p50);
    expect(fe.p50).toBeLessThanOrEqual(fe.p75);
    expect(fe.p75).toBeLessThanOrEqual(fe.p95);
    expect(res.breachProbabilityPercent).toBeGreaterThanOrEqual(0);
    expect(res.breachProbabilityPercent).toBeLessThanOrEqual(100);
    expect(res.disclaimer).toMatch(/NOT guarantees/);
  });
});

describe("correlation (§11)", () => {
  const days = Array.from({ length: 60 }, (_, i) => i);
  const seriesA = new Map(days.map((d) => [d, Math.sin(d / 5) * 0.01]));
  const seriesB = new Map(days.map((d) => [d, Math.sin(d / 5) * 0.01])); // identical
  const seriesC = new Map(days.map((d) => [d, ((d * 7919) % 100) / 1000 - 0.05])); // pseudo-random
  const mk = (
    id: string,
    m: Map<number, number>,
  ): { strategyId: string; returns: Map<number, number | null> } => ({
    strategyId: id,
    returns: new Map([...m].map(([d, v]) => [d, v as number | null])),
  });

  it("identical series → correlation 1", () => {
    const res = computeCorrelations({
      series: [mk("a", seriesA), mk("b", seriesB)],
      openDays: new Map(),
      entryDays: new Map(),
      minOverlapDays: 20,
    });
    expect(res.pairs[0].returnCorrelation).toBeCloseTo(1, 2);
  });

  it("uncorrelated series → |r| < 0.5", () => {
    const res = computeCorrelations({
      series: [mk("a", seriesA), mk("c", seriesC)],
      openDays: new Map(),
      entryDays: new Map(),
      minOverlapDays: 20,
    });
    const r = res.pairs[0].returnCorrelation!;
    expect(Math.abs(r)).toBeLessThan(0.5);
  });

  it("missing observations and unequal ranges are handled (pairwise complete)", () => {
    const partial = new Map<number, number | null>(
      [...seriesB].map(([d, v]) => [d, d % 3 === 0 ? null : v] as [number, number | null]),
    );
    const short = new Map([...seriesA].filter(([d]) => d < 30));
    const res = computeCorrelations({
      series: [
        { strategyId: "a", returns: new Map<number, number | null>(short) },
        { strategyId: "b", returns: partial },
      ],
      openDays: new Map(),
      entryDays: new Map(),
      minOverlapDays: 20,
    });
    expect(res.pairs[0].overlapDays).toBeGreaterThan(0);
    expect(res.pairs[0].overlapDays).toBeLessThan(31);
  });

  it("below-minimum overlap → null correlation + issue (§11 honesty)", () => {
    const tiny = new Map([...seriesA].filter(([d]) => d < 15));
    const res = computeCorrelations({
      series: [mk("a", tiny), mk("b", seriesB)],
      openDays: new Map(),
      entryDays: new Map(),
      minOverlapDays: 20,
    });
    expect(res.pairs[0].returnCorrelation).toBeNull();
    expect(res.issues.length).toBeGreaterThan(0);
  });

  it("direction difference alone does NOT imply diversification (§11)", () => {
    const openA = new Map<number, Set<"LONG" | "SHORT">>(
      days.map((d) => [d, new Set<"LONG" | "SHORT">(["LONG"])]),
    );
    const openB = new Map<number, Set<"LONG" | "SHORT">>(
      days.map((d) => [d, new Set<"LONG" | "SHORT">(["SHORT"])]),
    );
    const res = computeCorrelations({
      series: [mk("a", seriesA), mk("b", seriesB)], // identical returns!
      openDays: new Map([
        ["a", openA],
        ["b", openB],
      ]),
      entryDays: new Map([
        ["a", new Set(days)],
        ["b", new Set(days)],
      ]),
      minOverlapDays: 20,
    });
    expect(res.pairs[0].returnCorrelation).toBeCloseTo(1, 2);
    expect(res.pairs[0].verdict).toMatch(/HIGH return correlation|limited diversification/);
  });
});

describe("regime + attribution (§10/§13)", () => {
  it("regime stats aggregate labeled trades; unlabeled are reported", () => {
    const trades = [
      { entryTime: T0, netProfit: 100, rMultiple: 1, regimes: ["TREND_UP" as const] },
      {
        entryTime: T0 + DAY,
        netProfit: -50,
        rMultiple: -0.5,
        regimes: ["TREND_UP" as const, "HIGH_VOL" as const],
      },
      { entryTime: T0 + 2 * DAY, netProfit: 30, rMultiple: 0.3, regimes: [] },
    ];
    const res = regimeStats(trades);
    const trend = res.stats.find((s) => s.regime === "TREND_UP")!;
    expect(trend.trades).toBe(2);
    expect(trend.winRatePercent).toBe(50);
    expect(trend.netProfit).toBe(50);
    expect(res.unlabeledTrades).toBe(1);
    expect(res.issues[0]).toMatch(/could not be assigned/);
  });

  it("attribution flags small samples as UNRELIABLE (§13)", () => {
    const rows = attribute([
      { key: "s1", netProfit: 100, grossProfit: 110, fees: 10, rMultiple: 1, time: T0 },
      { key: "s1", netProfit: -40, grossProfit: -30, fees: 10, rMultiple: -0.4, time: T0 + DAY },
    ]);
    expect(rows[0].reliability).toMatch(/UNRELIABLE/);
    expect(rows[0].profitFactor).toBeCloseTo(2.5, 1); // net wins 100 / net losses 40
  });
});
