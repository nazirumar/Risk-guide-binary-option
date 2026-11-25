/**
 * Phase 5 — Analytics metrics tests (§16): formulas, zero denominators,
 * break-even handling, R-multiples, drawdown, streaks, open-trade exclusion.
 * Fixtures computed by hand.
 */
import { describe, it, expect } from "vitest";
import { computeForexMetrics, type AnalyticsTradeInput } from "@/lib/forex-analytics";
import { breakdown, type BreakdownTrade } from "@/lib/forex-analytics";
import { computeEquityCurve } from "@/lib/forex-analytics";

const T0 = new Date("2026-01-01T10:00:00.000Z");
const at = (day: number, hour: number, min = 0) => new Date(Date.UTC(2026, 0, day, hour, min));

function t(
  partial: Partial<AnalyticsTradeInput> & { netPnl: number; closedAt?: Date | null },
): AnalyticsTradeInput {
  return {
    tradeId: partial.tradeId ?? `t${Math.random()}`,
    netPnl: partial.netPnl,
    rMultiple: partial.rMultiple ?? null,
    riskPct: partial.riskPct ?? null,
    openedAt: partial.openedAt ?? T0,
    closedAt: partial.closedAt === undefined ? at(1, 11) : partial.closedAt,
    lots: partial.lots ?? 1,
    pips: partial.pips ?? null,
  };
}

describe("core metrics (§8)", () => {
  it("win rate EXCLUDES break-even; counts disclosed", () => {
    // 2 wins, 1 loss, 1 BE (0.001 < epsilon)
    const m = computeForexMetrics([
      t({ netPnl: 100 }),
      t({ netPnl: 50 }),
      t({ netPnl: -80 }),
      t({ netPnl: 0.001 }),
    ]);
    expect(m.wins).toBe(2);
    expect(m.losses).toBe(1);
    expect(m.breakEven).toBe(1);
    expect(m.winRate).toBeCloseTo((2 / 3) * 100, 9);
    expect(m.winRateIncludingBE).toBeCloseTo(50, 9);
    expect(m.notes.join(" ")).toContain("break-even");
  });

  it("profit factor: grossProfit / grossLoss = 150/80; zero losses → infinite flag (not 0)", () => {
    const m = computeForexMetrics([t({ netPnl: 100 }), t({ netPnl: 50 }), t({ netPnl: -80 })]);
    expect(m.grossProfit).toBeCloseTo(150, 9);
    expect(m.grossLoss).toBeCloseTo(80, 9);
    expect(m.profitFactor).toBeCloseTo(1.875, 9);
    expect(m.netProfit).toBeCloseTo(70, 9);

    const inf = computeForexMetrics([t({ netPnl: 100 }), t({ netPnl: 20 })]);
    expect(inf.profitFactor).toBeNull();
    expect(inf.profitFactorInfinite).toBe(true);
    expect(inf.notes.join(" ")).toContain("no losing trades");
  });

  it("expectancy = wr×avgWin − lr×avgLoss (hand-computed)", () => {
    // wins: 100, 50 (avg 75); losses: −80 (avg 80); wr = 2/3
    const m = computeForexMetrics([t({ netPnl: 100 }), t({ netPnl: 50 }), t({ netPnl: -80 })]);
    expect(m.avgWin).toBeCloseTo(75, 9);
    expect(m.avgLoss).toBeCloseTo(80, 9);
    expect(m.expectancyPerTrade).toBeCloseTo((2 / 3) * 75 - (1 / 3) * 80, 9);
  });

  it("largest winner / loser, avg R, total R with missing-R disclosure", () => {
    const m = computeForexMetrics([
      t({ netPnl: 200, rMultiple: 2 }),
      t({ netPnl: -100, rMultiple: -1 }),
      t({ netPnl: 50, rMultiple: 0.5 }),
      t({ netPnl: -30 }), // no R recorded
    ]);
    expect(m.largestWin).toBe(200);
    expect(m.largestLoss).toBe(-100);
    expect(m.totalR).toBeCloseTo(1.5, 9);
    expect(m.averageR).toBeCloseTo(0.5, 9);
    expect(m.rMissingCount).toBe(1);
    expect(m.expectancyInR).toBeCloseTo(0.5, 9);
    expect(m.notes.join(" ")).toContain("no recorded R-multiple");
  });

  it("max drawdown on the cumulative curve: peak 100 → trough 40 → dd 60 (60%)", () => {
    const m = computeForexMetrics([
      t({ netPnl: 100, closedAt: at(1, 11) }),
      t({ netPnl: -60, closedAt: at(2, 11) }),
      t({ netPnl: 0, closedAt: at(3, 11) }),
      t({ netPnl: 120, closedAt: at(4, 11) }),
    ]);
    expect(m.maxDrawdown).toBeCloseTo(60, 9);
    expect(m.maxDrawdownPercent).toBeCloseTo(60, 9);
    expect(m.recoveryFactor).toBeCloseTo(m.netProfit / 60, 9);
  });

  it("streaks: 3 wins then 2 losses → 3W / 2L", () => {
    const m = computeForexMetrics([
      t({ netPnl: 10, closedAt: at(1, 11) }),
      t({ netPnl: 20, closedAt: at(2, 11) }),
      t({ netPnl: 5, closedAt: at(3, 11) }),
      t({ netPnl: -5, closedAt: at(4, 11) }),
      t({ netPnl: -10, closedAt: at(5, 11) }),
    ]);
    expect(m.longestWinStreak).toBe(3);
    expect(m.longestLossStreak).toBe(2);
  });

  it("holding times: avg/longest/shortest in minutes", () => {
    const m = computeForexMetrics([
      { tradeId: "a", netPnl: 10, openedAt: at(1, 10), closedAt: at(1, 11, 30) }, // 90 min
      { tradeId: "b", netPnl: -10, openedAt: at(2, 10), closedAt: at(2, 10, 30) }, // 30 min
    ]);
    expect(m.avgHoldingMinutes).toBeCloseTo(60, 9);
    expect(m.longestHoldingMinutes).toBeCloseTo(90, 9);
    expect(m.shortestHoldingMinutes).toBeCloseTo(30, 9);
    expect(m.tradesPerActiveDay).toBeCloseTo(1, 9);
    expect(m.activeDays).toBe(2);
  });

  it("open trades are counted but NEVER treated as closed", () => {
    const m = computeForexMetrics([
      t({ netPnl: 0, closedAt: null }), // open — netPnl ignored
      t({ netPnl: 100 }),
    ]);
    expect(m.openPositions).toBe(1);
    expect(m.sampleSize).toBe(1);
    expect(m.notes.join(" ")).toContain("open position");
  });

  it("zero-trade account → nulls + explicit note (not zeros pretending to be data)", () => {
    const m = computeForexMetrics([]);
    expect(m.sampleSize).toBe(0);
    expect(m.winRate).toBeNull();
    expect(m.expectancyPerTrade).toBeNull();
    expect(m.profitFactor).toBeNull();
    expect(m.maxDrawdown).toBeNull();
    expect(m.notes.join(" ")).toContain("No closed trades yet");
  });

  it("avg risk pct over trades that recorded it", () => {
    const m = computeForexMetrics([
      t({ netPnl: 10, riskPct: 1 }),
      t({ netPnl: -5, riskPct: 2 }),
      t({ netPnl: 3 }),
    ]);
    expect(m.avgRiskPct).toBeCloseTo(1.5, 9);
  });
});

describe("breakdowns (§9) — sample sizes + low-sample flags", () => {
  const trades: BreakdownTrade[] = [
    {
      ...t({ netPnl: 100, rMultiple: 1 }),
      tradeId: "a",
      symbol: "EURUSD",
      direction: "LONG",
      strategyName: "S1",
      closedAt: at(1, 11),
    },
    {
      ...t({ netPnl: -50, rMultiple: -0.5 }),
      tradeId: "b",
      symbol: "EURUSD",
      direction: "SHORT",
      strategyName: "S1",
      closedAt: at(2, 11),
    },
    {
      ...t({ netPnl: 30 }),
      tradeId: "c",
      symbol: "GBPUSD",
      direction: "LONG",
      strategyName: "S2",
      closedAt: at(3, 11),
    },
    {
      ...t({ netPnl: 0, closedAt: null }),
      tradeId: "d",
      symbol: "EURUSD",
      direction: "LONG",
      strategyName: "S1",
    }, // open — excluded
  ];

  it("groups by symbol with net pnl; open trade excluded", () => {
    const rows = breakdown("SYMBOL", trades);
    const eur = rows.find((r) => r.key === "EURUSD")!;
    expect(eur.sampleSize).toBe(2);
    expect(eur.netPnl).toBeCloseTo(50, 9);
    expect(rows.find((r) => r.key === "GBPUSD")!.sampleSize).toBe(1);
    expect(rows.find((r) => r.key === "GBPUSD")!.lowSample).toBe(true);
  });

  it("direction breakdown: BUY vs SELL separated", () => {
    const rows = breakdown("DIRECTION", trades);
    expect(rows.find((r) => r.key === "LONG")!.netPnl).toBeCloseTo(130, 9);
    expect(rows.find((r) => r.key === "SHORT")!.netPnl).toBeCloseTo(-50, 9);
  });

  it("unclassified values fall into an explicit group (never dropped)", () => {
    const rows = breakdown("STRATEGY", trades);
    expect(rows.find((r) => r.key === "S1")!.sampleSize).toBe(2);
    expect(rows.find((r) => r.key === "S2")!.sampleSize).toBe(1);
  });
});

describe("equity curve & drawdown analytics (§10)", () => {
  it("realized curve chronological, peak/current/drawdown correct", () => {
    const r = computeEquityCurve(
      [
        { tradeId: "a", closedAt: at(1, 12), netPnl: 100 },
        { tradeId: "b", closedAt: at(2, 12), netPnl: -60 },
        { tradeId: "c", closedAt: at(3, 12), netPnl: 20 },
      ],
      { startBalance: 1000, userTimeZone: "UTC" },
    );
    expect(r.points.map((p) => p.balance)).toEqual([1100, 1040, 1060]);
    expect(r.peakBalance).toBe(1100);
    expect(r.currentBalance).toBe(1060);
    expect(r.maxDrawdown).toBeCloseTo(60, 9);
    expect(r.currentDrawdown).toBeCloseTo(40, 9);
    expect(r.equityIsRealizedOnly).toBe(true);
    expect(r.notes.join(" ")).toContain("REALIZED-ONLY");
  });

  it("daily P&L buckets in the USER timezone (not UTC-blind)", () => {
    // 23:30 UTC = next day 08:30 Tokyo → bucketed under the Tokyo date.
    const r = computeEquityCurve(
      [{ tradeId: "a", closedAt: new Date("2026-01-15T23:30:00.000Z"), netPnl: 50 }],
      { userTimeZone: "Asia/Tokyo" },
    );
    expect(r.dailyPnl[0].day).toBe("2026-01-16");
    expect(r.dailyPnl[0].pnl).toBe(50);
  });
});
