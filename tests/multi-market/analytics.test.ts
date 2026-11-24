/**
 * Phase 2 — Analytics interface tests: market providers + unified combining.
 * Pure unit tests (fixtures, no DB).
 */
import { describe, it, expect } from "vitest";
import { binaryAnalyticsProvider } from "@/lib/analytics/binary-provider";
import { forexAnalyticsProvider } from "@/lib/analytics/forex-provider";
import { combineReports } from "@/lib/analytics/combine";
import type { CombinedAnalytics } from "@/lib/analytics/contract";
import type { TradeLike } from "@/lib/calc/types";
import type { UnifiedTrade } from "@/server/lib/trade-core";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const binaryTrades: TradeLike[] = [
  { profitLoss: "85", result: "WIN", stake: "100", payoutPercent: "0.85" },
  { profitLoss: "85", result: "WIN", stake: "100", payoutPercent: "0.85" },
  { profitLoss: "-100", result: "LOSS", stake: "100", payoutPercent: "0.85" },
  { profitLoss: "0", result: "TIE", stake: "100", payoutPercent: "0.85" },
];

function forexTrade(overrides: {
  id: string;
  result: "WIN" | "LOSS" | "TIE" | "OPEN";
  profitLoss: string;
  direction?: "LONG" | "SHORT";
  rMultiple?: number | null;
  pipsMoved?: number | null;
  volumeLots?: string;
}): UnifiedTrade {
  return {
    id: overrides.id,
    userId: "u1",
    tradingAccountId: "acc_fx",
    market: "FOREX",
    asset: "EUR/USD",
    result: overrides.result,
    profitLoss: overrides.profitLoss,
    strategyId: null,
    sessionId: null,
    openedAt: new Date("2026-01-01T10:00:00Z"),
    closedAt: overrides.result === "OPEN" ? null : new Date("2026-01-01T11:00:00Z"),
    setupNotes: null,
    tags: [],
    screenshotUrl: null,
    binary: null,
    forex: {
      direction: overrides.direction ?? "LONG",
      volumeLots: overrides.volumeLots ?? "0.50",
      entryPrice: "1.085",
      exitPrice: overrides.result === "OPEN" ? null : "1.09",
      stopLoss: "1.08",
      takeProfit: "1.09",
      pipsMoved: overrides.pipsMoved ?? null,
      commission: "3.50",
      swap: "-1.20",
      rMultiple: overrides.rMultiple ?? null,
      riskAmount: "50.00",
      instrumentId: null,
      closeReason: overrides.result === "OPEN" ? null : "MANUAL",
    },
  } as UnifiedTrade;
}

// ─── Binary provider ─────────────────────────────────────────────────────────

describe("BinaryAnalyticsProvider — payout statistics", () => {
  const report = binaryAnalyticsProvider.compute(binaryTrades, "USD", ["acc_bin"]);

  it("keeps the market envelope + currency", () => {
    expect(report.market).toBe("BINARY_OPTIONS");
    expect(report.currency).toBe("USD");
    expect(report.accountIds).toEqual(["acc_bin"]);
  });

  it("computes win/loss/tie rates over closed trades", () => {
    expect(report.metrics.sampleSize).toBe(4);
    expect(report.metrics.winRate).toBeCloseTo(0.5, 12);
    expect(report.metrics.lossRate).toBeCloseTo(0.25, 12);
    expect(report.metrics.tieRate).toBeCloseTo(0.25, 12);
  });

  it("computes expectancy + net P/L from the verified calc engine", () => {
    // expectancy = 0.5×85 + 0.25×(−100) + 0.25×0 = 17.5 per trade
    expect(report.metrics.expectancyPerTrade).toBeCloseTo(17.5, 10);
    expect(report.metrics.netPL).toBeCloseTo(70, 10); // 85+85−100
    expect(report.metrics.totalStaked).toBeCloseTo(400, 10);
    expect(report.metrics.averagePayout).toBeCloseTo(0.85, 12);
  });

  it("reports streaks and drawdown", () => {
    expect(report.metrics.longestWinStreak).toBe(2);
    expect(report.metrics.longestLossStreak).toBe(1);
    expect(report.metrics.maxDrawdown).toBeGreaterThanOrEqual(0);
    expect(report.metrics.maxDrawdownPercent).toBeGreaterThanOrEqual(0);
  });
});

// ─── Forex provider ──────────────────────────────────────────────────────────

describe("ForexAnalyticsProvider — price/P&L statistics", () => {
  const trades = [
    forexTrade({
      id: "f1",
      result: "WIN",
      profitLoss: "100",
      rMultiple: 2,
      pipsMoved: 20,
      volumeLots: "0.50",
    }),
    forexTrade({
      id: "f2",
      result: "LOSS",
      profitLoss: "-50",
      rMultiple: -1,
      pipsMoved: -10,
      volumeLots: "0.30",
    }),
    forexTrade({ id: "f3", result: "OPEN", profitLoss: "0", volumeLots: "0.20" }),
  ];
  const report = forexAnalyticsProvider.compute(trades, "EUR", ["acc_fx"]);

  it("keeps the market envelope + currency", () => {
    expect(report.market).toBe("FOREX");
    expect(report.currency).toBe("EUR");
  });

  it("excludes OPEN positions from realized metrics but counts them", () => {
    expect(report.metrics.sampleSize).toBe(2);
    expect(report.metrics.openPositions).toBe(1);
    expect(report.metrics.netPL).toBeCloseTo(50, 10); // 100 − 50
  });

  it("aggregates lots across open + closed", () => {
    expect(report.metrics.totalLots).toBeCloseTo(1.0, 10);
  });

  it("averages recorded R-multiples and pips", () => {
    expect(report.metrics.averageR).toBeCloseTo(0.5, 12); // (2 + −1)/2
    expect(report.metrics.averagePips).toBeCloseTo(5, 12); // (20 + −10)/2
    expect(report.metrics.totalPips).toBeCloseTo(10, 12);
  });

  it("computes expectancy + profit factor", () => {
    expect(report.metrics.expectancyPerTrade).toBeCloseTo(25, 10);
    expect(report.metrics.profitFactor).toBeCloseTo(2, 12); // 100 / 50
    expect(report.metrics.maxDrawdown).toBeGreaterThanOrEqual(0);
  });

  it("returns null averages when no R/pips recorded (engine not yet run)", () => {
    const report2 = forexAnalyticsProvider.compute(
      [forexTrade({ id: "g1", result: "WIN", profitLoss: "10", rMultiple: null, pipsMoved: null })],
      "USD",
    );
    expect(report2.metrics.averageR).toBeNull();
    expect(report2.metrics.averagePips).toBeNull();
    expect(report2.metrics.totalPips).toBeNull();
  });

  it("ignores binary trades passed in by mistake (market-scoped)", () => {
    const binaryAsUnified = {
      ...forexTrade({ id: "b1", result: "WIN", profitLoss: "85" }),
      market: "BINARY_OPTIONS" as const,
      forex: null,
    } as unknown as UnifiedTrade;
    const report3 = forexAnalyticsProvider.compute([binaryAsUnified], "USD");
    expect(report3.metrics.sampleSize).toBe(0);
    expect(report3.metrics.netPL).toBe(0);
  });
});

// ─── Unified combining ───────────────────────────────────────────────────────

describe("combineReports — currency-isolated aggregation", () => {
  it("combines same-currency reports into one bucket", () => {
    const bin = binaryAnalyticsProvider.compute(binaryTrades, "USD", ["acc_bin"]);
    const fx = forexAnalyticsProvider.compute(
      [forexTrade({ id: "f1", result: "WIN", profitLoss: "100", rMultiple: 2, pipsMoved: 20 })],
      "USD",
      ["acc_fx"],
    );
    const combined: CombinedAnalytics = combineReports([bin, fx]);
    expect(combined.mixedCurrencies).toBe(false);
    expect(combined.byCurrency).toHaveLength(1);
    expect(combined.byCurrency[0].currency).toBe("USD");
    expect(combined.byCurrency[0].netPL).toBeCloseTo(170, 10); // 70 + 100
    expect(combined.byCurrency[0].trades).toBe(5); // 4 binary + 1 forex
    expect(combined.byCurrency[0].markets.sort()).toEqual(["BINARY_OPTIONS", "FOREX"]);
    expect(combined.totalTrades).toBe(5);
    expect(combined.markets.sort()).toEqual(["BINARY_OPTIONS", "FOREX"]);
  });

  it("NEVER sums across currencies — two currencies → two buckets + flag", () => {
    const bin = binaryAnalyticsProvider.compute(binaryTrades, "USD");
    const fx = forexAnalyticsProvider.compute(
      [forexTrade({ id: "f1", result: "WIN", profitLoss: "100" })],
      "EUR",
    );
    const combined = combineReports([bin, fx]);
    expect(combined.mixedCurrencies).toBe(true);
    expect(combined.byCurrency).toHaveLength(2);
    const usd = combined.byCurrency.find((b) => b.currency === "USD");
    const eur = combined.byCurrency.find((b) => b.currency === "EUR");
    expect(usd?.netPL).toBeCloseTo(70, 10);
    expect(eur?.netPL).toBeCloseTo(100, 10);
    // There is no "total P/L" field that could hide an implicit conversion.
    expect(Object.keys(combined)).not.toContain("netPL");
    expect(Object.keys(combined)).not.toContain("totalPL");
  });

  it("payout/pip metrics never leak into the combined shape", () => {
    const bin = binaryAnalyticsProvider.compute(binaryTrades, "USD");
    const combined = combineReports([bin]) as unknown as Record<string, unknown>;
    expect(combined.winRate).toBeUndefined();
    expect(combined.averagePayout).toBeUndefined();
    expect(combined.averageR).toBeUndefined();
    expect(combined.totalPips).toBeUndefined();
  });

  it("handles an empty report list", () => {
    const combined = combineReports([]);
    expect(combined.totalTrades).toBe(0);
    expect(combined.byCurrency).toEqual([]);
    expect(combined.mixedCurrencies).toBe(false);
    expect(combined.markets).toEqual([]);
  });
});
