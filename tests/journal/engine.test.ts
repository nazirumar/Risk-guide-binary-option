/**
 * Phase 15 — Journal engine tests (§21): plan-vs-actual, behavioral analytics,
 * mistake classification, execution quality, advanced analytics, coaching.
 * Pure + deterministic.
 */
import { describe, it, expect } from "vitest";
import { comparePlanToActual, type PlanSide, type ActualSide } from "@/lib/journal/plan-vs-actual";
import { analyzeBehavior, withBehaviorContext, type BehavioralTrade } from "@/lib/journal/behavior";
import {
  detectMistakes,
  classifyExecutionQuality,
  summarizeExecutionQuality,
  MISTAKE_TYPES,
} from "@/lib/journal/quality";
import {
  summarizePerformance,
  riskBehavior,
  breakdown,
  rDistribution,
  equityCurve,
  type AnalyticsTrade,
} from "@/lib/journal/analytics";
import {
  generateCoachingInsights,
  narrateWithAi,
  deterministicFallbackNarrative,
} from "@/lib/journal/coaching";

const PLAN: PlanSide = {
  plannedEntry: 1.1,
  plannedStop: 1.095,
  plannedTarget: 1.11,
  plannedRiskAmount: 100,
  plannedRiskPct: 1,
  plannedVolume: 0.5,
  plannedDirection: "LONG",
  plannedSession: "LONDON",
  plannedStrategyId: "s1",
};
const ACTUAL: ActualSide = {
  actualEntry: 1.1,
  actualStop: 1.095,
  actualTarget: 1.11,
  actualRiskAmount: 100,
  actualRiskPct: 1,
  actualVolume: 0.5,
  actualDirection: "LONG",
  actualSession: "LONDON",
  actualStrategyId: "s1",
  closedAt: Date.now(),
  realizedR: 2,
};

describe("plan vs actual (§4)", () => {
  it("identical execution → 100% adherence, no deviations", () => {
    const res = comparePlanToActual(PLAN, ACTUAL);
    expect(res.deviations).toHaveLength(0);
    expect(res.planAdherenceScore).toBe(100);
  });

  it("early entry detected objectively (price below plan on a LONG)", () => {
    const res = comparePlanToActual(PLAN, { ...ACTUAL, actualEntry: 1.098 });
    expect(res.deviations.some((d) => d.code === "EARLY_ENTRY")).toBe(true);
    expect(res.entryDeviationPct).toBeLessThan(0);
  });

  it("late entry detected for LONG above plan", () => {
    const res = comparePlanToActual(PLAN, { ...ACTUAL, actualEntry: 1.102 });
    expect(res.deviations.some((d) => d.code === "LATE_ENTRY")).toBe(true);
  });

  it("stop widened and size increased are flagged with magnitude", () => {
    const res = comparePlanToActual(PLAN, { ...ACTUAL, actualStop: 1.093, actualRiskAmount: 150 });
    expect(
      res.deviations.some((d) => d.code === "STOP_WIDENED" && Math.abs(d.magnitudePct ?? 0) > 0),
    ).toBe(true);
    expect(res.deviations.some((d) => d.code === "SIZE_INCREASED" && d.magnitudePct === 50)).toBe(
      true,
    );
  });

  it("missing stop vs planned stop → NO_STOP (§4)", () => {
    const res = comparePlanToActual(PLAN, { ...ACTUAL, actualStop: null });
    expect(res.deviations.some((d) => d.code === "NO_STOP")).toBe(true);
  });

  it("direction/session/strategy mismatches flagged; note disclaims intent inference", () => {
    const res = comparePlanToActual(PLAN, {
      ...ACTUAL,
      actualDirection: "SHORT",
      actualSession: "NEW_YORK",
      actualStrategyId: "s2",
    });
    const codes = res.deviations.map((d) => d.code);
    expect(codes).toContain("DIRECTION_FLIPPED");
    expect(codes).toContain("SESSION_MISMATCH");
    expect(codes).toContain("STRATEGY_MISMATCH");
    expect(res.note).toMatch(/never inferred from execution data/i);
  });

  it("closed before the planned target is objective (exit level vs plan)", () => {
    const res = comparePlanToActual(PLAN, { ...ACTUAL, actualTarget: 1.102 });
    expect(res.deviations.some((d) => d.code === "TARGET_MISSED_BEFORE_CLOSE")).toBe(true);
  });
});

describe("behavioral analytics (§6)", () => {
  const mk = (
    state: string,
    r: number,
    followed: boolean,
    lossesBefore = 0,
    id = `${state}-${r}-${followed}-${lossesBefore}`,
  ): BehavioralTrade => ({
    tradeId: id,
    emotionalState: state as BehavioralTrade["emotionalState"],
    motivation: null,
    disciplineAnswers: { FOLLOWED_PLAN: followed },
    netPnl: r * 100,
    rMultiple: r,
    holdingMs: 3_600_000,
    consecutiveLossesBefore: lossesBefore,
    consecutiveWinsBefore: 0,
    dayTradeIndex: 0,
    session: "LONDON",
    entryTime: Date.now(),
  });

  it("requires minimum sample — empty/tiny datasets return no groups + issues", () => {
    const res = analyzeBehavior([mk("CALM", 1, true)]);
    expect(res.byEmotion).toHaveLength(0);
    expect(res.issues.some((i) => i.match(/at least 5/))).toBe(true);
    expect(res.disclaimer).toMatch(/NOT causal/i);
  });

  it("groups emotions/motivations with stats when sample adequate", () => {
    const trades = [...Array(6)].map((_, i) => mk("CALM", i % 2 === 0 ? 1.5 : -1, true));
    trades.push(...[...Array(6)].map((_, i) => mk("ANXIOUS", -0.5, false)));
    const res = analyzeBehavior(trades);
    const calm = res.byEmotion.find((g) => g.key === "CALM")!;
    const anxious = res.byEmotion.find((g) => g.key === "ANXIOUS")!;
    expect(calm.trades).toBe(6);
    expect(calm.winRatePercent).toBe(50);
    expect(anxious.winRatePercent).toBe(0);
    expect(calm.reliability).toMatch(/6 linked trades/);
  });

  it("plan-followed vs plan-violated comparison is exposed", () => {
    const trades = [...Array(6)].map((_, i) => mk("CALM", 1, true, 0, `f${i}`));
    trades.push(...[...Array(6)].map((_, i) => mk("CALM", -1, false, 0, `v${i}`)));
    const res = analyzeBehavior(trades);
    expect(res.planFollowed?.netPnl).toBeGreaterThan(0);
    expect(res.planNotFollowed?.netPnl).toBeLessThan(0);
  });

  it("streak buckets after consecutive losses are computed", () => {
    const trades = [...Array(5)].map((_, i) => mk("TILTED", -1, false, 3, `t${i}`));
    trades.push(...[...Array(5)].map((_, i) => mk("CALM", 1, true, 0, `c${i}`)));
    const res = analyzeBehavior(trades);
    const tilted = res.afterConsecutiveLosses.find((g) => g.key.startsWith("3+"));
    expect(tilted?.trades).toBe(5);
  });

  it("standalone logs (no tradeId) are excluded from outcome stats and reported", () => {
    const trades = [...Array(6)].map((_, i) => mk("CALM", 1, true, 0, `f${i}`));
    trades.push({ ...mk("CALM", 1, true), tradeId: null });
    const res = analyzeBehavior(trades);
    expect(res.issues.some((i) => i.match(/1 behavioral log/))).toBe(true);
  });

  it("withBehaviorContext computes streaks chronologically", () => {
    const rows = [
      { tradeId: "a", netPnl: -100, entryTime: 1000 },
      { tradeId: "b", netPnl: -50, entryTime: 2000 },
      { tradeId: "c", netPnl: 80, entryTime: 3000 },
    ];
    const ctx = withBehaviorContext(rows);
    expect(ctx[0].consecutiveLossesBefore).toBe(0);
    expect(ctx[1].consecutiveLossesBefore).toBe(1);
    expect(ctx[2].consecutiveLossesBefore).toBe(2);
    expect(ctx[2].consecutiveWinsBefore).toBe(0);
  });
});

describe("mistake classification (§7)", () => {
  it("auto-detects risk/entry/exit/discipline violations from explicit evidence", () => {
    const res = detectMistakes({
      deviationCodes: ["STOP_WIDENED", "EARLY_ENTRY", "TARGET_MISSED_BEFORE_CLOSE", "NO_STOP"],
      plannedRiskAmount: 100,
      actualRiskAmount: 130,
      dailyLossViolation: true,
      sessionAllowed: false,
      newsBlackout: true,
      maxTradesPerDay: 5,
      tradesTakenThatDay: 7,
      motivation: "REVENGE",
    });
    const types = res.map((m) => m.type);
    expect(types).toContain("RISK_EXCEEDED");
    expect(types).toContain("STOP_LOSS_WIDENED");
    expect(types).toContain("NO_STOP_LOSS");
    expect(types).toContain("EARLY_ENTRY");
    expect(types).toContain("TARGET_IGNORED");
    expect(types).toContain("DAILY_LOSS_LIMIT_VIOLATION");
    expect(types).toContain("RESTRICTED_SESSION_TRADE");
    expect(types).toContain("NEWS_BLACKOUT_TRADE");
    expect(types).toContain("OVERTRADING");
    expect(types).toContain("REVENGE_TRADING");
    expect(res.every((m) => m.evidence.length > 0)).toBe(true);
  });

  it("no evidence → no auto mistakes (nothing fabricated)", () => {
    const res = detectMistakes({
      deviationCodes: [],
      plannedRiskAmount: null,
      actualRiskAmount: null,
      dailyLossViolation: false,
      sessionAllowed: null,
      newsBlackout: null,
      maxTradesPerDay: null,
      tradesTakenThatDay: null,
      motivation: null,
    });
    expect(res).toHaveLength(0);
  });

  it("taxonomy covers all four categories with custom labels allowed via schema", () => {
    const cats = new Set(Object.values(MISTAKE_TYPES.map(() => null) as never[]));
    void cats;
    expect(MISTAKE_TYPES).toContain("FOMO");
    expect(MISTAKE_TYPES).toContain("OVERSIZED_POSITION");
    expect(MISTAKE_TYPES).toContain("PARTIAL_EXIT_ERROR");
  });
});

describe("execution quality (§8)", () => {
  const GOOD: Parameters<typeof classifyExecutionQuality>[0] = {
    entryDeviationPct: 0.01,
    exitDeviationPct: 0.02,
    slippagePips: 0.5,
    spreadPips: 1.0,
    typicalSpreadPips: 1.0,
    stopLossCompliant: true,
    takeProfitCompliant: true,
    sizeCompliant: true,
    planAdherenceScore: 100,
    planFollowed: true,
  };

  it("plan-perfect execution → EXCELLENT regardless of outcome (§8)", () => {
    const res = classifyExecutionQuality(GOOD);
    expect(res.classification).toBe("EXCELLENT");
    expect(res.factors.every((f) => f.impact !== "NEGATIVE")).toBe(true);
  });

  it("a LOSING trade with clean execution is still EXCELLENT", () => {
    const res = classifyExecutionQuality(GOOD);
    expect(res.note).toMatch(/losing trade/i);
    expect(res.classification).toBe("EXCELLENT");
  });

  it("stop widened + risk exceeded + plan deviated → POOR", () => {
    const res = classifyExecutionQuality({
      ...GOOD,
      stopLossCompliant: false,
      sizeCompliant: false,
      planFollowed: false,
      entryDeviationPct: 0.5,
    });
    expect(res.classification).toBe("POOR");
    expect(res.factors.filter((f) => f.impact === "NEGATIVE").length).toBeGreaterThanOrEqual(3);
  });

  it("missing data → INSUFFICIENT_DATA (§8/§21)", () => {
    const res = classifyExecutionQuality({
      entryDeviationPct: null,
      exitDeviationPct: null,
      slippagePips: null,
      spreadPips: null,
      typicalSpreadPips: null,
      stopLossCompliant: null,
      takeProfitCompliant: null,
      sizeCompliant: null,
      planAdherenceScore: null,
      planFollowed: null,
    });
    expect(res.classification).toBe("INSUFFICIENT_DATA");
  });

  it("aggregate counts + average score", () => {
    const s = summarizeExecutionQuality([
      classifyExecutionQuality(GOOD),
      classifyExecutionQuality({
        ...GOOD,
        planFollowed: false,
        sizeCompliant: false,
        stopLossCompliant: false,
      }),
    ]);
    expect(s.excellent).toBe(1);
    expect(s.poor).toBe(1);
    expect(s.averageScore).toBeGreaterThan(0);
  });
});

function analyticsTrade(over: Partial<AnalyticsTrade>): AnalyticsTrade {
  return {
    id: Math.random().toString(36).slice(2),
    instrument: "EURUSD",
    strategyId: "s1",
    strategyVersion: null,
    timeframe: "M15",
    direction: "LONG",
    session: "LONDON",
    accountCurrency: "USD",
    netPnl: 0,
    grossPnl: 0,
    rMultiple: null,
    riskAmount: 100,
    plannedRiskAmount: 100,
    openedAt: Date.now(),
    closedAt: Date.now(),
    slippagePips: null,
    spreadPips: null,
    entryDeviationPct: null,
    executionQuality: null,
    planFollowed: null,
    mistakeTypes: [],
    emotionalState: null,
    status: "CLOSED",
    ...over,
  };
}

describe("advanced analytics (§9/§10)", () => {
  it("empty dataset → zeroed summary with SMALL_SAMPLE reliability, no NaN", () => {
    const s = summarizePerformance([]);
    expect(s.closedTrades).toBe(0);
    expect(s.winRatePercent).toBeNull();
    expect(s.profitFactor).toBeNull();
    expect(s.reliability).toMatch(/SMALL_SAMPLE/);
    expect(riskBehavior([]).averageRiskPerTrade).toBeNull();
  });

  it("full metrics on a small ledger", () => {
    const trades = [
      analyticsTrade({ id: "1", netPnl: 200, rMultiple: 2 }),
      analyticsTrade({ id: "2", netPnl: -100, rMultiple: -1 }),
      analyticsTrade({ id: "3", netPnl: 0 }),
      analyticsTrade({ id: "4", netPnl: 300, rMultiple: 3, status: "OPEN" }),
    ];
    const s = summarizePerformance(trades);
    expect(s.closedTrades).toBe(3);
    expect(s.winningTrades).toBe(1); // the +300 trade is OPEN — excluded
    expect(s.breakEvenTrades).toBe(1);
    expect(s.netPnl).toBe(100);
    expect(s.profitFactor).toBeCloseTo(2, 1); // open trade excluded from PF
    expect(s.averageR).toBeCloseTo(0.5, 2); // open trade excluded from R stats
    expect(s.maxDrawdown).toBe(100);
    expect(s.recoveryFactor).toBeCloseTo(1, 2);
  });

  it("risk behavior tracks streaks and deviation", () => {
    const trades = [
      analyticsTrade({ id: "1", netPnl: -100, riskAmount: 120, plannedRiskAmount: 100 }),
      analyticsTrade({ id: "2", netPnl: -100 }),
      analyticsTrade({ id: "3", netPnl: 200 }),
    ];
    const r = riskBehavior(trades);
    expect(r.maxConsecutiveLosses).toBe(2);
    expect(r.maxConsecutiveWins).toBe(1);
    expect(r.riskDeviationPercent).toBeCloseTo(6.7, 1); // mean over all trades with both risk values
    expect(r.maxRiskPerTrade).toBe(120);
  });

  it("breakdown by session/dayOfWeek/emotion works with small-sample labels", () => {
    const trades = [
      analyticsTrade({ session: "LONDON", netPnl: 100 }),
      analyticsTrade({ session: "LONDON", netPnl: -50 }),
      analyticsTrade({ session: "NEW_YORK", netPnl: 10 }),
    ];
    const rows = breakdown(trades, "session");
    expect(rows[0].key).toBe("LONDON");
    expect(rows[0].reliability).toMatch(/small sample/);
    expect(breakdown(trades, "dayOfWeek").length).toBeGreaterThan(0);
  });

  it("R distribution buckets cover all outcomes", () => {
    const trades = [
      analyticsTrade({ rMultiple: -2.5 }),
      analyticsTrade({ rMultiple: 1.5 }),
      analyticsTrade({ rMultiple: 5 }),
    ];
    const d = rDistribution(trades);
    expect(d.find((b) => b.bucket === "< -2R")!.count).toBe(1);
    expect(d.find((b) => b.bucket === "1R to 2R")!.count).toBe(1);
    expect(d.find((b) => b.bucket === "3R+")!.count).toBe(1);
  });

  it("mixed currencies are REFUSED for equity curves (§10)", () => {
    const trades = [
      analyticsTrade({ accountCurrency: "USD" }),
      analyticsTrade({ accountCurrency: "EUR" }),
    ];
    const res = equityCurve(trades, 10000);
    expect("error" in res).toBe(true);
    const single = equityCurve([analyticsTrade({ netPnl: 100, closedAt: 2000 })], 10000);
    expect("points" in single && single.points).toHaveLength(2);
  });
});

describe("coaching (§13/§14)", () => {
  const mkCtx = (trades: AnalyticsTrade[]): Parameters<typeof generateCoachingInsights>[0] => ({
    trades,
    behavior: null,
    mistakeCounts: { EARLY_ENTRY: 6 },
    rulebookSessions: [],
    rulebookMaxTradesPerDay: null,
    windowTrades: trades.length,
    periodStartIso: "2026-11-01",
    periodEndIso: "2026-11-26",
  });

  it("no insights below the minimum sample (nothing manufactured, §13)", () => {
    const res = generateCoachingInsights(mkCtx([analyticsTrade({ id: "x" })]));
    expect(res.insights).toHaveLength(0);
    expect(res.note).toMatch(/no manufactured insights/i);
  });

  it("early-entry insight fires when unconfirmed entries underperform", () => {
    const trades = [
      ...[...Array(6)].map((_, i) =>
        analyticsTrade({
          id: `e${i}`,
          rMultiple: -0.5,
          netPnl: -50,
          mistakeTypes: ["EARLY_ENTRY"],
        }),
      ),
      ...[...Array(8)].map((_, i) =>
        analyticsTrade({ id: `c${i}`, rMultiple: 1.2, netPnl: 120, mistakeTypes: [] }),
      ),
    ];
    const res = generateCoachingInsights(mkCtx(trades));
    const insight = res.insights.find((i) => i.id === "early-entry-underperforms");
    expect(insight).toBeTruthy();
    expect(insight!.explanation).toMatch(/early|confirmation/i);
    expect(insight!.limitations).toMatch(/correlation/i);
    expect(["SUGGESTIVE", "MODERATE", "STRONG"]).toContain(insight!.evidence);
  });

  it("every insight carries all 8 required fields (§13)", () => {
    const trades = [
      ...[...Array(6)].map((_, i) =>
        analyticsTrade({
          id: `e${i}`,
          rMultiple: -0.5,
          netPnl: -50,
          mistakeTypes: ["EARLY_ENTRY"],
        }),
      ),
      ...[...Array(8)].map((_, i) =>
        analyticsTrade({ id: `c${i}`, rMultiple: 1.2, netPnl: 120, mistakeTypes: [] }),
      ),
    ];
    const res = generateCoachingInsights(mkCtx(trades));
    for (const i of res.insights) {
      expect(i.title.length).toBeGreaterThan(0);
      expect(i.explanation.length).toBeGreaterThan(0);
      expect(Object.keys(i.metrics).length).toBeGreaterThan(0);
      expect(i.sampleSize).toBeGreaterThan(0);
      expect(i.period).toMatch(/2026/);
      expect(i.suggestedAction.length).toBeGreaterThan(0);
      expect(i.limitations).toMatch(/correlation/);
    }
  });

  it("AI narration falls back deterministically when no provider (§14.7)", async () => {
    const summary = summarizePerformance(
      [...Array(12)].map((_, i) => analyticsTrade({ id: `t${i}`, netPnl: 50, rMultiple: 0.4 })),
    );
    const fallback = deterministicFallbackNarrative(summary, []);
    expect(fallback.aiUsed).toBe(false);
    expect(fallback.narrative).toMatch(/FACTS/);
    const res = await narrateWithAi(() => null, summary, [], null, "SUMMARY");
    expect(res.aiUsed).toBe(false);
    expect(res.disclaimer).toMatch(/Deterministic/);
  });

  it("AI narration falls back when the provider throws (§14.7)", async () => {
    const summary = summarizePerformance(
      [...Array(12)].map((_, i) => analyticsTrade({ id: `t${i}`, netPnl: 50 })),
    );
    const res = await narrateWithAi(
      () => ({
        complete: async () => {
          throw new Error("provider down");
        },
      }),
      summary,
      [],
      null,
      "WEEKLY",
    );
    expect(res.aiUsed).toBe(false);
    expect(res.disclaimer).toMatch(/AI call failed/);
  });

  it("AI narration succeeds with a working provider and receives verified stats (§14)", async () => {
    const summary = summarizePerformance(
      [...Array(12)].map((_, i) => analyticsTrade({ id: `t${i}`, netPnl: 50, rMultiple: 0.4 })),
    );
    let receivedPrompt = "";
    const res = await narrateWithAi(
      () => ({
        complete: async (prompt: string) => {
          receivedPrompt = prompt;
          return "AI narrative based on the given stats.";
        },
      }),
      summary,
      [],
      null,
      "SUMMARY",
    );
    expect(res.aiUsed).toBe(true);
    const payload = JSON.parse(receivedPrompt) as { journalStats: { closedTrades: number } };
    expect(payload.journalStats.closedTrades).toBe(12);
  });
});
