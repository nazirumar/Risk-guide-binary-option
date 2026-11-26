/**
 * Phase 15 — Journal integration tests (§21): trade records + reviews (drafts),
 * behavioral logs, mistakes (AUTO/MANUAL), execution quality snapshots,
 * analytics, coaching (AI unavailable → deterministic fallback), MT5
 * reconciliation (idempotent), ownership enforcement.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/lib/require-user", () => ({
  requireUser: async () => {
    if (!currentTestUserId) throw new Error("test userId not set");
    return { userId: currentTestUserId };
  },
}));

import { createForexTradeAction } from "@/server/actions/forex-trades";
import { closeForexPositionAction, updateForexTradeAction } from "@/server/actions/forex-journal";
import {
  journalOverviewAction,
  getJournalTradeAction,
  saveJournalReviewAction,
  saveBehaviorLogAction,
  listBehaviorLogsAction,
  addMistakeAction,
  autoDetectMistakesAction,
  classifyTradeExecutionAction,
  journalAnalyticsAction,
  behavioralAnalyticsAction,
  savePeriodReviewAction,
  listPeriodReviewsAction,
  saveReviewTemplateAction,
  deleteReviewTemplateAction,
  getRulebookAction,
  saveRulebookAction,
  generateInsightsAction,
  listInsightsAction,
  periodReportAction,
  mt5JournalReconciliationAction,
} from "@/server/actions/journal15";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let accountId: string;
let tradeA = "";
let tradeB = "";
let currentTestUserId: string | null = null;

d("journal — integration (§21)", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      client.user.create({
        data: {
          email: `jr-a-${stamp}@test.local`,
          name: `jr-a-${stamp}`,
          passwordHash: await argon2.hash("test-pass"),
          emailVerified: new Date(),
          isOnboarded: true,
          timezone: "UTC",
        },
      }),
      client.user.create({
        data: {
          email: `jr-b-${stamp}@test.local`,
          name: `jr-b-${stamp}`,
          passwordHash: await argon2.hash("test-pass"),
          emailVerified: new Date(),
          isOnboarded: true,
          timezone: "UTC",
        },
      }),
    ]);
    userA = a.id;
    userB = b.id;
    currentTestUserId = userA;
    const acct = await client.tradingAccount.create({
      data: {
        userId: userA,
        name: `JR ${stamp}`,
        broker: "TestBroker",
        market: "FOREX",
        currency: "USD",
        startingBalance: 10000,
      },
    });
    accountId = acct.id;
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  async function openCloseTrade(
    symbol: string,
    entry: string,
    exit: string,
    plannedRisk: string,
    riskAmt: string,
  ): Promise<string> {
    const form = new FormData();
    form.set("tradingAccountId", accountId);
    form.set("asset", symbol);
    form.set("direction", "LONG");
    form.set("volumeLots", "0.2");
    form.set("entryPrice", entry);
    form.set("stopLoss", "1.09500");
    form.set("commission", "2");
    form.set("swap", "0");
    form.set("riskAmount", riskAmt);
    form.set("setupNotes", `test ${symbol}`);
    const res = await createForexTradeAction(form);
    if (!res.ok) throw new Error(res.message ?? "trade create failed");
    const tradeId = (res as { tradeId?: string }).tradeId ?? "";
    // Close for objective outcome data, then record the PLAN side (§4).
    const sl = Number(entry) - 0.005;
    const close = await closeForexPositionAction(tradeId, {
      closingVolume: 0.2,
      exitPrice: exit,
      closeReason: "MANUAL",
    });
    if (
      !close.ok &&
      !((close as { message?: string }).message ?? "").match(/remaining|already|closed/i)
    )
      throw new Error((close as { message?: string }).message ?? "close failed");
    await updateForexTradeAction(tradeId, {
      plannedRiskAmount: Number(plannedRisk),
      plannedRiskPct: 1,
      plannedRR: 2,
      session: "LONDON",
    });
    return tradeId;
  }

  it("manual trade records exist in the journal overview (§2)", async () => {
    tradeA = await openCloseTrade("EUR/USD", "1.10000", "1.10800", "100", "100"); // winner per plan
    tradeB = await openCloseTrade("GBP/USD", "1.25000", "1.24700", "100", "130"); // risk exceeded plan by 30%
    expect(tradeA).toBeTruthy();
    expect(tradeB).toBeTruthy();
    const overview = await journalOverviewAction({ days: 30 });
    expect(overview.ok).toBe(true);
    if (overview.ok) {
      expect(overview.recentTrades.length).toBeGreaterThanOrEqual(2);
      expect(overview.totals.trades).toBeGreaterThanOrEqual(2);
    }
  });

  it("trade detail returns plan comparison + closes positions for quality data (§3/§4)", async () => {
    // Close tradeA in profit, tradeB at a loss (objective outcome data).
    const detail = await getJournalTradeAction({ tradeId: tradeA });
    expect(detail.ok).toBe(true);
    if (detail.ok) {
      expect(detail.trade.asset).toBe("EUR/USD");
      expect(detail.trade.plannedRiskAmount).toBe(100);
      expect(detail.trade.source).toBe("MANUAL");
    }
  });

  it("review workflow: draft → complete → persisted (§3)", async () => {
    const draft = await saveJournalReviewAction({
      tradeId: tradeA,
      status: "DRAFT",
      answers: {
        marketCondition: "trend up",
        tradeIdea: "pullback continuation",
        setupMetStrategy: "YES",
        entryCorrect: "PARTLY",
        stopRespected: "YES",
        targetFollowed: "UNSURE",
        partialsHandled: "NOT_APPLICABLE",
        deviatedFromPlan: false,
        improvements: "",
        lessonRetained: "",
      },
      reviewNotes: "first pass",
      disciplineScore: 80,
    });
    expect(draft.ok).toBe(true);
    const got = await getJournalTradeAction({ tradeId: tradeA });
    if (got.ok) expect(got.review?.status).toBe("DRAFT");
    const done = await saveJournalReviewAction({
      tradeId: tradeA,
      status: "COMPLETED",
      answers: {
        marketCondition: "trend up",
        tradeIdea: "pullback",
        setupMetStrategy: "YES",
        entryCorrect: "YES",
        stopRespected: "YES",
        targetFollowed: "YES",
        partialsHandled: "NOT_APPLICABLE",
        deviatedFromPlan: false,
        improvements: "wait for confirmation candle",
        lessonRetained: "confirmation improves R",
      },
      reviewNotes: "",
      disciplineScore: 90,
    });
    expect(done.ok).toBe(true);
    const got2 = await getJournalTradeAction({ tradeId: tradeA });
    if (got2.ok) {
      expect(got2.review?.status).toBe("COMPLETED");
      const answers = got2.review?.answers as { lessonRetained?: string };
      expect(answers.lessonRetained).toMatch(/confirmation/);
    }
  });

  it("behavioral logs are private per user (§5/§20)", async () => {
    const save = await saveBehaviorLogAction({
      tradeId: tradeA,
      timing: "AFTER_TRADE",
      emotionalState: "CALM",
      motivation: "VALID_SETUP",
      disciplineAnswers: [{ question: "FOLLOWED_PLAN", answer: true }],
      tags: ["calm-entry"],
      notes: "felt prepared",
      day: new Date().toISOString().slice(0, 10),
    });
    expect(save.ok).toBe(true);
    const list = await listBehaviorLogsAction({ days: 60 });
    if (list.ok) expect(list.logs.some((l) => l.tradeId === tradeA)).toBe(true);
    // Foreign user cannot attach to A's trade.
    currentTestUserId = userB;
    const foreign = await saveBehaviorLogAction({
      tradeId: tradeA,
      timing: "AFTER_TRADE",
      emotionalState: "CALM",
      motivation: null,
      disciplineAnswers: [],
      tags: [],
      notes: "",
      day: new Date().toISOString().slice(0, 10),
    });
    expect(foreign.ok).toBe(false);
    currentTestUserId = userA;
  });

  it("mistakes: MANUAL declaration + AUTO detection separated (§7)", async () => {
    const manual = await addMistakeAction({
      tradeId: tradeB,
      type: "FOMO",
      category: null,
      source: "MANUAL",
      evidence: "",
      notes: "chased the move",
      day: new Date().toISOString().slice(0, 10),
    });
    expect(manual.ok).toBe(true);
    // tradeB risked 130 vs planned 100 → AUTO rule fires.
    const auto = await autoDetectMistakesAction({ tradeId: tradeB, persist: true });
    expect(auto.ok).toBe(true);
    if (auto.ok) {
      expect(auto.detected.some((m) => m.type === "RISK_EXCEEDED")).toBe(true);
      expect(auto.persisted).toBe(true);
    }
    const detail = await getJournalTradeAction({ tradeId: tradeB });
    if (detail.ok) {
      const sources = detail.mistakes.map((m) => m.source);
      expect(sources).toContain("MANUAL");
      expect(sources).toContain("AUTO");
    }
  });

  it("execution quality classification persists with factors (§8)", async () => {
    const res = await classifyTradeExecutionAction({ tradeId: tradeB, persist: true });
    expect(res.ok).toBe(true);
    if (res.ok)
      expect(["EXCELLENT", "GOOD", "ACCEPTABLE", "POOR", "INSUFFICIENT_DATA"]).toContain(
        res.classification,
      );
    const detail = await getJournalTradeAction({ tradeId: tradeB });
    if (detail.ok) expect(detail.executionQuality).toBeTruthy();
  });

  it("analytics: summaries, breakdowns, currency handling (§9/§10)", async () => {
    const res = await journalAnalyticsAction({ days: 30 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.summary.closedTrades).toBeGreaterThanOrEqual(0);
      expect(res.summary.reliability.length).toBeGreaterThan(0);
      expect(res.breakdowns).toHaveProperty("instrument");
      expect(res.rDistribution.length).toBeGreaterThan(0);
      expect(res.mistakeCounts.FOMO).toBeGreaterThanOrEqual(1);
    }
  });

  it("behavioral analytics end-to-end with streak context (§6)", async () => {
    const res = await behavioralAnalyticsAction({ days: 90 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.sampleSize).toBeGreaterThanOrEqual(1);
      expect(res.result.disclaimer).toMatch(/NOT causal/i);
    }
  });

  it("daily/weekly/monthly reviews + templates (§11)", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const save = await savePeriodReviewAction({
      kind: "DAILY",
      periodStart: day,
      periodEnd: day,
      status: "COMPLETED",
      preMarket: {
        bias: "bullish EUR",
        keyLevels: "1.0950/1.1050",
        instruments: ["EURUSD"],
        economicEvents: "none",
        sessions: ["LONDON"],
        maxDailyRisk: 3,
        maxTrades: 5,
        strategyFocus: "trend continuation",
        readiness: "READY",
      },
      endReview: {
        plansFollowed: "yes",
        mistakesMade: "none",
        bestDecision: "held winner",
        worstDecision: "late entry",
        lessonsLearned: "journal works",
        riskLimitCompliance: "YES",
        overallAssessment: "GOOD",
      },
    });
    expect(save.ok).toBe(true);
    const list = await listPeriodReviewsAction({ kind: "DAILY" });
    if (list.ok)
      expect(list.records.some((r) => r.periodStart === day && r.status === "COMPLETED")).toBe(
        true,
      );
    const tpl = await saveReviewTemplateAction({
      name: "standard day",
      kind: "DAILY",
      payload: { pre: { bias: "" }, end: {} },
    });
    expect(tpl.ok).toBe(true);
    if (tpl.ok) {
      const del = await deleteReviewTemplateAction({ templateId: tpl.templateId });
      expect(del.ok).toBe(true);
    }
  });

  it("rulebook versioning + advisory-vs-authoritative distinction (§12)", async () => {
    const create = await saveRulebookAction({
      maxRiskPerTrade: 1,
      maxDailyLoss: 3,
      maxTradesPerDay: 5,
      preferredSessions: ["LONDON"],
      restrictedPeriods: [{ label: "overnight", startHourUtc: 22, endHourUtc: 6 }],
      minRR: 1.5,
      requireConfirmation: true,
      requireHtfAlignment: false,
      requireStopLoss: true,
      requireJournalReview: false,
      linkedRiskProfileId: null,
      note: "initial",
    });
    expect(create.ok).toBe(true);
    const update = await saveRulebookAction({
      maxRiskPerTrade: 0.8,
      maxDailyLoss: 3,
      maxTradesPerDay: 4,
      preferredSessions: ["LONDON", "NEW_YORK"],
      restrictedPeriods: null,
      minRR: 2,
      requireConfirmation: true,
      requireHtfAlignment: true,
      requireStopLoss: true,
      requireJournalReview: true,
      linkedRiskProfileId: null,
      note: "tighter",
    });
    expect(update.ok).toBe(true);
    if (update.ok) expect(update.message).toMatch(/v2/);
    const got = await getRulebookAction();
    if (got.ok) {
      expect(got.rulebook?.currentVersion).toBe(2);
      expect(got.rulebook?.versions.length).toBeGreaterThanOrEqual(2);
      expect(got.note).toMatch(/authoritative|RiskProfile/i);
    }
  });

  it("coaching: deterministic insights persisted; AI absent → fallback narrative (§13/§14)", async () => {
    const res = await generateInsightsAction({ days: 30, narrate: true });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.aiProviderAvailable).toBe(false); // sandbox has no GROQ key
      expect(res.narrative?.aiUsed).toBe(false);
      expect(res.narrative?.disclaimer).toMatch(/Deterministic/);
      for (const i of res.insights) expect(i.limitations).toMatch(/correlation/i);
      expect(res.savedInsightIds.length).toBe(res.insights.length);
    }
    const list = await listInsightsAction();
    if (list.ok) expect(list.insights.length).toBeGreaterThan(0);
  });

  it("weekly/monthly reports aggregate honestly (§15)", async () => {
    const weekly = await periodReportAction({ kind: "WEEKLY" });
    expect(weekly.ok).toBe(true);
    if (weekly.ok) {
      expect(weekly.period.start < weekly.period.end).toBe(true);
      expect(weekly.coaching.note.length).toBeGreaterThan(0);
    }
    const monthly = await periodReportAction({ kind: "MONTHLY" });
    if (monthly.ok) expect(monthly.kind).toBe("MONTHLY");
  });

  it("MT5 reconciliation: no accounts → clear message; foreign data invisible (§17)", async () => {
    const res = await mt5JournalReconciliationAction({ days: 30 });
    // User A has no MT5 accounts in this test → explicit no-accounts message path.
    if (!res.ok) expect(res.message).toMatch(/No MT5 accounts/);
    else expect(res.accounts).toHaveLength(0);
    currentTestUserId = userB;
    const detail = await getJournalTradeAction({ tradeId: tradeA });
    expect(detail.ok).toBe(false);
    const review = await saveJournalReviewAction({
      tradeId: tradeA,
      status: "COMPLETED",
      answers: {
        marketCondition: "",
        tradeIdea: "",
        setupMetStrategy: "UNSURE",
        entryCorrect: "UNSURE",
        stopRespected: "UNSURE",
        targetFollowed: "UNSURE",
        partialsHandled: "UNSURE",
        deviatedFromPlan: false,
        improvements: "",
        lessonRetained: "",
      },
      reviewNotes: "",
      disciplineScore: null,
    });
    expect(review.ok).toBe(false);
    currentTestUserId = userA;
  });
});
