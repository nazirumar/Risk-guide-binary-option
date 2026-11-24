/**
 * Phase 5 — Portfolio analytics + provider tests (§14/§16): multi-account,
 * currency conversion, missing rates, forex/binary isolation, insights.
 */
import { describe, it, expect } from "vitest";
import {
  combineForexAccounts,
  computeForexMetrics,
  generateInsights,
  type AnalyticsTradeInput,
} from "@/lib/forex-analytics";
import { ForexAnalyticsProvider } from "@/lib/forex-analytics";
import { createStaticRateProvider } from "@/lib/forex";
import { TEST_RATES, RATE_OPTIONS } from "../forex/helpers";

const provider = createStaticRateProvider(TEST_RATES);

const trade = (
  netPnl: number,
  closedAt = new Date("2026-01-15T10:00:00.000Z"),
): AnalyticsTradeInput => ({
  tradeId: `t${netPnl}`,
  netPnl,
  openedAt: new Date("2026-01-15T09:00:00.000Z"),
  closedAt,
});

describe("portfolio analytics (§14 — currency-safe)", () => {
  it("compatible currencies convert into the target and combine", () => {
    const r = combineForexAccounts(
      [
        {
          accountId: "a",
          accountName: "USD account",
          currency: "USD",
          trades: [trade(100), trade(-30)],
        },
        { accountId: "b", accountName: "EUR account", currency: "EUR", trades: [trade(50)] },
      ],
      { targetCurrency: "USD", rateProvider: provider, rateOptions: RATE_OPTIONS },
    );
    expect(r.accounts[0].netPnlInTarget).toBeCloseTo(70, 4);
    // EUR 50 → USD 54.25 (rate 1.0850)
    expect(r.accounts[1].netPnlInTarget).toBeCloseTo(54.25, 4);
    expect(r.combined.netPnl).toBeCloseTo(70 + 54.25, 4);
    expect(r.combined.tradeCount).toBe(3);
    expect(r.nativeBuckets.length).toBe(0);
  });

  it("missing conversion keeps the native bucket and EXCLUDES it from the combined total", () => {
    const r = combineForexAccounts(
      [
        { accountId: "a", accountName: "USD", currency: "USD", trades: [trade(100)] },
        { accountId: "b", accountName: "BRL", currency: "BRL", trades: [trade(500)] },
      ],
      { targetCurrency: "USD", rateProvider: provider, rateOptions: RATE_OPTIONS },
    );
    expect(r.accounts[1].netPnlInTarget).toBeNull();
    expect(r.accounts[1].conversionUnavailable).toContain("BRL");
    expect(r.nativeBuckets).toEqual([{ currency: "BRL", netPnl: 500, accounts: ["BRL"] }]);
    expect(r.combined.netPnl).toBeCloseTo(100, 4); // BRL NOT silently added
    expect(r.notes.join(" ")).toContain("NOT converted");
  });

  it("per-account metrics stay currency-scoped (win rate not convertible)", () => {
    const r = combineForexAccounts(
      [{ accountId: "a", accountName: "A", currency: "USD", trades: [trade(100), trade(-50)] }],
      { targetCurrency: "USD", rateProvider: provider, rateOptions: RATE_OPTIONS },
    );
    expect(r.accounts[0].winRate).toBeCloseTo(50, 6); // 1 win / 1 loss
    expect(r.accounts[0].maxDrawdown).toBeCloseTo(50, 4);
  });
});

describe("ForexAnalyticsProvider (Phase 2 contract compliance)", () => {
  it("maps the rich engine onto the reserved forexMetricsSchema family", () => {
    const p = new ForexAnalyticsProvider();
    const report = p.compute([trade(100), trade(-40)], "USD", ["a"]);
    expect(report.market).toBe("FOREX");
    expect(report.currency).toBe("USD");
    expect(report.metrics.sampleSize).toBe(2);
    expect(report.metrics.netPL).toBe(60);
    expect(report.metrics.profitFactor).toBeCloseTo(2.5, 9);
    // Validates against the Phase 2 zod schema inside compute().
  });

  it("zero trades → schema-valid zeros (rich engine returns nulls separately)", () => {
    const p = new ForexAnalyticsProvider();
    const report = p.compute([], "USD");
    expect(report.metrics.sampleSize).toBe(0);
    expect(report.metrics.netPL).toBe(0);
    expect(report.metrics.averageR).toBeNull();
  });

  it("STRUCTURAL market isolation: forex provider carries no binary fields", () => {
    const p = new ForexAnalyticsProvider();
    const report = p.compute([trade(10)], "USD");
    // No payout/win-rate-by-stake/tie-rate fields exist on the forex family.
    expect((report.metrics as unknown as Record<string, unknown>).averagePayout).toBeUndefined();
    expect((report.metrics as unknown as Record<string, unknown>).tieRate).toBeUndefined();
    expect((report.metrics as unknown as Record<string, unknown>).totalStaked).toBeUndefined();
  });
});

describe("insights (§13 — data-driven only)", () => {
  const mk = (
    id: string,
    pnl: number,
    strategy: string,
    symbol: string,
    session: string,
  ): AnalyticsTradeInput & {
    strategyName: string;
    symbol: string;
    session: string;
    direction: string;
  } => ({
    tradeId: id,
    netPnl: pnl,
    openedAt: new Date("2026-01-15T09:00:00.000Z"),
    closedAt: new Date("2026-01-15T10:00:00.000Z"),
    strategyName: strategy,
    symbol,
    session,
    direction: "LONG",
  });

  it("requires ≥ 2 strategies with ≥ 5 trades each before ranking", () => {
    const trades = [
      mk("1", 100, "S1", "EURUSD", "LONDON"),
      mk("2", 80, "S1", "EURUSD", "LONDON"),
      mk("3", -10, "S1", "EURUSD", "LONDON"),
      mk("4", 20, "S1", "EURUSD", "LONDON"),
      mk("5", 40, "S1", "EURUSD", "LONDON"),
      mk("6", 10, "S2", "GBPUSD", "ASIAN"), // S2 below the sample floor
    ];
    const metrics = computeForexMetrics(trades);
    const { insights, notes } = generateInsights({
      metrics,
      byStrategy: [
        {
          key: "S1",
          label: "S1",
          sampleSize: 5,
          wins: 4,
          losses: 1,
          winRate: 80,
          netPnl: 230,
          avgR: null,
          expectancy: null,
          profitFactor: null,
          avgHoldingMinutes: null,
          lowSample: false,
        },
        {
          key: "S2",
          label: "S2",
          sampleSize: 5,
          wins: 3,
          losses: 2,
          winRate: 60,
          netPnl: 10,
          avgR: null,
          expectancy: null,
          profitFactor: null,
          avgHoldingMinutes: null,
          lowSample: false,
        },
      ],
      bySession: [],
      bySymbol: [],
    });
    expect(insights.find((i) => i.kind === "BEST_STRATEGY")?.title).toContain("S1");
    expect(insights.find((i) => i.kind === "WEAKEST_STRATEGY")?.title).toContain("S2");
    expect(notes.join(" ")).not.toContain("Strategy insights need");
    void trades;
  });

  it("largest recurring loss pattern emerges only from real violation data", () => {
    const { insights } = generateInsights({
      metrics: computeForexMetrics([trade(1)]),
      byStrategy: [],
      bySession: [],
      bySymbol: [
        {
          key: "EURUSD",
          label: "EURUSD",
          sampleSize: 3,
          wins: 1,
          losses: 2,
          winRate: 33.3,
          netPnl: -40,
          avgR: null,
          expectancy: null,
          profitFactor: null,
          avgHoldingMinutes: null,
          lowSample: false,
        },
      ],
      quality: {
        trades: [],
        avgScore: null,
        avgSetupQuality: null,
        avgExecutionQuality: null,
        avgDiscipline: null,
        planAdherenceRate: null,
        violationCounts: { REVENGE_TRADING: 4 },
        qualityVsOutcome: {
          highQualityWinners: 0,
          highQualityLosers: 0,
          lowQualityWinners: 0,
          lowQualityLosers: 0,
        },
        recurringPatterns: [{ violation: "REVENGE_TRADING", count: 4, netPnlWhenPresent: -120 }],
        notes: [],
      },
    });
    const insight = insights.find((i) => i.kind === "LARGEST_RECURRING_LOSS");
    expect(insight?.title).toContain("REVENGE_TRADING");
    expect(insight?.detail).toContain("-120.00");
  });

  it("most traded instrument reported with its share", () => {
    const { insights } = generateInsights({
      metrics: computeForexMetrics([trade(1), trade(2), trade(3)]),
      byStrategy: [],
      bySession: [],
      bySymbol: [
        {
          key: "EURUSD",
          label: "EURUSD",
          sampleSize: 2,
          wins: 1,
          losses: 1,
          winRate: 50,
          netPnl: 3,
          avgR: null,
          expectancy: null,
          profitFactor: null,
          avgHoldingMinutes: null,
          lowSample: false,
        },
        {
          key: "GBPUSD",
          label: "GBPUSD",
          sampleSize: 1,
          wins: 0,
          losses: 1,
          winRate: 0,
          netPnl: -2,
          avgR: null,
          expectancy: null,
          profitFactor: null,
          avgHoldingMinutes: null,
          lowSample: false,
        },
      ],
    });
    expect(insights.find((i) => i.kind === "MOST_TRADED_PAIR")?.detail).toContain("2 of 3");
  });
});
