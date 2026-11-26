/**
 * Phase 9 — Setup intelligence integration tests (spec §13: risk integration,
 * profiles, snapshots/ownership, data quality through the orchestrator).
 * Server actions run with the shared requireUser mock (Phase 7/8 pattern).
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

import {
  createSetupProfileAction,
  listSetupProfilesAction,
  duplicateSetupProfileAction,
  archiveSetupProfileAction,
  updateSetupProfileAction,
  restoreDefaultProfilesAction,
  getSetupEvaluationHistoryAction,
  getSetupEvaluationDetailAction,
  evaluateSetupAction,
} from "@/server/actions/setup-intel";
import { runSetupEvaluation } from "@/server/lib/setup-intel/evaluate";
import { saveNewsRiskSettings } from "@/server/lib/calendar/service";
import { newsRiskConfigSchema } from "@/lib/calendar/defaults";
import { SETUP_ENGINE_VERSION } from "@/lib/setup-intel/profiles";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let accountA: string;
let currentTestUserId: string | null = null;
const now = () => new Date();

async function makeUser(email: string) {
  return client.user.create({
    data: {
      email,
      name: email,
      passwordHash: await argon2.hash("test-pass"),
      emailVerified: new Date(),
      isOnboarded: true,
      timezone: "UTC",
    },
  });
}

/** Full-confluence LONG evidence (same shape as the unit fixtures). */
const fullEvidence = () => ({
  marketContext: {
    regime: "TREND",
    provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
  },
  htfBias: {
    direction: "BULLISH",
    timeframe: "H4",
    provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
  },
  structure: {
    events: [
      {
        type: "HH",
        direction: "BULLISH",
        occurredAt: new Date().toISOString(),
        provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
      },
      {
        type: "HL",
        direction: "BULLISH",
        occurredAt: new Date().toISOString(),
        provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
      },
      {
        type: "BOS",
        direction: "BULLISH",
        occurredAt: new Date().toISOString(),
        provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
      },
    ],
    alignment: "ALIGNED",
    provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
  },
  liquidity: {
    events: [
      {
        type: "SWEEP_CONFIRMED",
        direction: "BULLISH",
        priceLevel: "1.08100",
        occurredAt: new Date().toISOString(),
        provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
      },
    ],
    provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
  },
  confirmations: [
    {
      type: "FVG",
      direction: "BULLISH",
      note: "M15 FVG",
      provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
    },
    {
      type: "DISCOUNT_ZONE",
      direction: "BULLISH",
      provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
    },
  ],
  session: {
    name: "LONDON",
    provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
  },
  volatility: {
    atrValue: "0.0012",
    atrTimeframe: "M15",
    spreadPips: "1.2",
    provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
  },
  rangeContext: {
    swingHigh: "1.09600",
    swingLow: "1.08000",
    provenance: { source: "USER", capturedAt: new Date().toISOString(), mode: "manual" },
  },
});

const baseRequest = () => ({
  tradingAccountId: accountA,
  symbol: "EURUSD",
  direction: "LONG",
  entryPrice: "1.08500",
  stopLossPrice: "1.08200",
  targetPrices: ["1.09100"],
  volumeLots: "0.35",
  plannedEntryTime: new Date(now().getTime() + 30 * 60_000).toISOString(),
  ...fullEvidence(),
});

d("setup intelligence — integration", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      makeUser(`si-a-${stamp}@test.local`),
      makeUser(`si-b-${stamp}@test.local`),
    ]);
    userA = a.id;
    userB = b.id;
    const acc = await client.tradingAccount.create({
      data: {
        userId: userA,
        name: "SI FX",
        broker: "Test",
        currency: "USD",
        currentBalance: "10000",
        market: "FOREX",
        leverage: 100,
      },
    });
    accountA = acc.id;
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  it("runs an end-to-end evaluation: risk engine + news + scoring + snapshot + audit", async () => {
    currentTestUserId = userA;
    const res = await runSetupEvaluation(userA, baseRequest());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.result.outcome).toBeTruthy();
    expect(res.result.engineVersion).toBe(SETUP_ENGINE_VERSION);
    // The authoritative risk decision is attached (engine ran server-side).
    expect(res.result.riskSummary.included).toBe(true);
    expect(res.result.riskSummary.outcome).toBeTruthy();
    expect(res.result.riskSummary.plannedRiskPercent).not.toBeNull();
    // News is honest: the shared test DB may hold calendar events (warning) or
    // nothing (INSUFFICIENT_DATA) — both disclosed, never silent.
    expect(["ALLOW", "ALLOW_WITH_WARNING", "INSUFFICIENT_DATA", "BLOCK"]).toContain(
      res.result.newsSummary.outcome,
    );
    expect(res.result.newsSummary.included).toBe(true);
    // Snapshot persisted with the frozen profile + reproducible fields.
    const row = await client.setupEvaluation.findUniqueOrThrow({ where: { id: res.evaluationId } });
    expect(row.userId).toBe(userA);
    expect(row.symbol).toBe("EURUSD");
    expect(row.engineVersion).toBe(SETUP_ENGINE_VERSION);
    expect((row.profileSnapshot as { name?: string }).name).toBeTruthy();
    expect(row.overallScore.toString()).toBe(res.result.overallScore.toString());
    const audit = await client.auditLog.findFirst({
      where: { userId: userA, action: "SETUP_EVALUATION_RUN", entityId: row.id },
    });
    expect(audit).toBeTruthy();
  });

  it("determinism: two identical evaluations produce identical scores", async () => {
    currentTestUserId = userA;
    const req = { ...baseRequest(), plannedEntryTime: "2026-12-15T09:30:00.000Z" };
    const a = await runSetupEvaluation(userA, req);
    const b = await runSetupEvaluation(userA, req);
    if (!a.ok || !b.ok) throw new Error("runs failed");
    expect(a.result.weightedPercent).toBe(b.result.weightedPercent);
    expect(JSON.stringify(a.result.categories.map((c) => [c.category, c.score]))).toBe(
      JSON.stringify(b.result.categories.map((c) => [c.category, c.score])),
    );
  });

  it("risk integration: degenerate geometry (entry = SL) is rejected BEFORE scoring", async () => {
    currentTestUserId = userA;
    const res = await runSetupEvaluation(userA, { ...baseRequest(), stopLossPrice: "1.08500" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("VALIDATION");
      expect(res.message).toMatch(/Entry and stop-loss must be different/);
    }
    // A target equal to the entry is equally invalid.
    const res2 = await runSetupEvaluation(userA, { ...baseRequest(), targetPrices: ["1.08500"] });
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.message).toMatch(/Targets must differ/);
  });

  it("risk budget: oversized risk is blocked and reported through the same path", async () => {
    currentTestUserId = userA;
    const res = await runSetupEvaluation(userA, { ...baseRequest(), volumeLots: "50" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.result.riskSummary.outcome).toBe("BLOCK");
    expect(res.result.outcome).toBe("NO_TRADE");
  });

  it("news blackout: mandatory BLOCK mode caps a high-scoring setup to NO_TRADE", async () => {
    currentTestUserId = userA;
    // Force a news BLOCK: settings mode BLOCK + a high-impact event within the window.
    await saveNewsRiskSettings(
      userA,
      newsRiskConfigSchema.parse({
        riskEngineMode: "BLOCK",
        blackoutModes: { HIGH: "BLOCK", MEDIUM: "OFF", LOW: "OFF" },
      }),
    );
    await client.economicEvent.create({
      data: {
        provider: "CSV",
        providerEventId: `si-news-${Date.now()}`,
        eventName: "SI Fed Shock",
        country: "United States",
        currency: "USD",
        category: "OTHER",
        scheduledAt: new Date(now().getTime() + 5 * 60_000),
        impact: "HIGH",
        status: "SCHEDULED",
      },
    });
    try {
      const res = await runSetupEvaluation(userA, baseRequest());
      if (!res.ok) throw new Error("evaluation failed");
      expect(res.result.newsSummary.outcome).toBe("BLOCK");
      expect(res.result.outcome).toBe("NO_TRADE");
      // The blackout can arrive as the news summary's own BLOCK or enforced
      // THROUGH the risk engine's NEWS_BLACKOUT rule (engine authoritative).
      expect(["NEWS_BLACKOUT", "RISK_ENGINE_BLOCK"]).toContain(res.result.outcomeReasons[0].code);
    } finally {
      // Restore defaults so later tests are unaffected EVEN IF assertions fail.
      await saveNewsRiskSettings(userA, newsRiskConfigSchema.parse({}));
    }
  });

  it("profile management: create → duplicate → update → archive, with ownership enforced", async () => {
    currentTestUserId = userA;
    const created = await createSetupProfileAction({
      name: `SI ICT ${Date.now()}`,
      strategyType: "ICT",
      weights: {},
      config: { minScorePercent: 65 },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const dup = await duplicateSetupProfileAction(created.id);
    expect(dup.ok).toBe(true);
    if (!dup.ok) return;
    const updated = await updateSetupProfileAction({
      id: dup.id,
      name: "SI Renamed",
      strategyType: "SMC",
      weights: { STRUCTURE: 30 },
      config: { minRewardRisk: 2 },
    });
    expect(updated.ok).toBe(true);
    const listed = await listSetupProfilesAction();
    if (!listed.ok) throw new Error("list failed");
    expect(listed.profiles.some((p) => p.name === "SI Renamed")).toBe(true);
    expect(listed.profiles.filter((p) => p.isTemplate).length).toBeGreaterThanOrEqual(7);
    const archived = await archiveSetupProfileAction(dup.id);
    expect(archived.ok).toBe(true);
    const after = await listSetupProfilesAction();
    if (!after.ok) throw new Error("list failed");
    expect(after.profiles.some((p) => p.name === "SI Renamed")).toBe(false);

    // Ownership: user B cannot see, update or duplicate A's profile.
    currentTestUserId = userB;
    const forbiddenUpdate = await updateSetupProfileAction({
      id: created.id,
      name: "Hijack",
      strategyType: "ICT",
      weights: {},
    });
    expect(forbiddenUpdate.ok).toBe(false);
    const forbiddenDup = await duplicateSetupProfileAction(created.id);
    expect(forbiddenDup.ok).toBe(false);
  });

  it("restore-defaults creates owned template copies without clobbering existing ones", async () => {
    currentTestUserId = userB;
    const res = await restoreDefaultProfilesAction();
    expect(res.ok).toBe(true);
    const again = await restoreDefaultProfilesAction();
    expect(again.ok).toBe(true);
    expect(again.message).toContain("0 default profile(s)");
  });

  it("profile use: a strict custom profile changes the outcome for identical evidence", async () => {
    currentTestUserId = userA;
    const created = await createSetupProfileAction({
      name: `SI Strict ${Date.now()}`,
      strategyType: "CUSTOM",
      weights: {},
      config: { minScorePercent: 99 },
    });
    if (!created.ok) throw new Error("profile create failed");
    const lenient = await runSetupEvaluation(userA, baseRequest());
    const strict = await runSetupEvaluation(userA, { ...baseRequest(), profileId: created.id });
    if (!lenient.ok || !strict.ok) throw new Error("runs failed");
    expect(strict.result.outcome).toBe("NO_TRADE");
    expect(strict.result.outcomeReasons[0].code).toBe("SCORE_BELOW_MINIMUM");
    expect(lenient.result.outcome).not.toBe("NO_TRADE");
    await archiveSetupProfileAction(created.id);
  });

  it("snapshot ownership: user B cannot read A's evaluation history or detail", async () => {
    currentTestUserId = userA;
    const res = await runSetupEvaluation(userA, baseRequest());
    if (!res.ok) throw new Error("evaluation failed");
    const historyA = await getSetupEvaluationHistoryAction({});
    expect(historyA.ok).toBe(true);
    currentTestUserId = userB;
    const historyB = await getSetupEvaluationHistoryAction({});
    if (!historyB.ok) throw new Error("history failed");
    expect(historyB.evaluations.some((e) => e.id === res.evaluationId)).toBe(false);
    const detailB = await getSetupEvaluationDetailAction(res.evaluationId);
    expect(detailB.ok).toBe(false);
    // Cross-user evaluation requests are rejected (account ownership).
    const foreign = await runSetupEvaluation(userB, baseRequest());
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.code).toBe("ACCOUNT_NOT_FOUND");
  });

  it("validation: bad decimals, too many targets and unknown profiles are rejected", async () => {
    currentTestUserId = userA;
    const badDecimal = await runSetupEvaluation(userA, {
      ...baseRequest(),
      entryPrice: "1.08.500",
    });
    expect(badDecimal.ok).toBe(false);
    if (!badDecimal.ok) expect(badDecimal.code).toBe("VALIDATION");
    const tooManyTargets = await runSetupEvaluation(userA, {
      ...baseRequest(),
      targetPrices: ["1.09", "1.10", "1.11", "1.12", "1.13", "1.14"],
    });
    expect(tooManyTargets.ok).toBe(false);
    const badProfile = await runSetupEvaluation(userA, {
      ...baseRequest(),
      profileId: "cj000000000000000000000000",
    });
    expect(badProfile.ok).toBe(false);
    if (!badProfile.ok) expect(badProfile.code).toBe("PROFILE_NOT_FOUND");
  });

  it("stale evidence produces a warning outcome (data quality §8 through the orchestrator)", async () => {
    currentTestUserId = userA;
    const stale = new Date(now().getTime() - 12 * 3_600_000).toISOString();
    const evidence = fullEvidence();
    evidence.htfBias.provenance = { source: "MT5", capturedAt: stale, mode: "cached" };
    const res = await runSetupEvaluation(userA, { ...baseRequest(), ...evidence });
    if (!res.ok) throw new Error("evaluation failed");
    expect(res.result.dataQuality.staleFields).toContain("htfBias");
    // With otherwise clean news (INSUFFICIENT only warns) the stale field
    // keeps the outcome at WITH_WARNINGS at minimum.
    expect(["TRADE_CANDIDATE_WITH_WARNINGS", "NO_TRADE", "INSUFFICIENT_DATA"]).toContain(
      res.result.outcome,
    );
  });

  it("plan linkage: evaluations persist against the owning plan (§9 step 15)", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.create({
      data: {
        userId: userA,
        tradingAccountId: accountA,
        symbol: "EURUSD",
        direction: "BUY",
        plannedEntry: "1.08500",
        stopLoss: "1.08200",
        riskBasis: "EQUITY",
        riskPercentage: "1",
        status: "DRAFT",
        statusReason: "Created as a draft.",
      },
    });
    const res = await runSetupEvaluation(userA, { ...baseRequest(), planId: plan.id });
    if (!res.ok) throw new Error("evaluation failed");
    const row = await client.setupEvaluation.findUniqueOrThrow({ where: { id: res.evaluationId } });
    expect(row.planId).toBe(plan.id);
    const planHistory = await getSetupEvaluationHistoryAction({ planId: plan.id });
    if (!planHistory.ok) throw new Error("history failed");
    expect(planHistory.evaluations).toHaveLength(1);
    // Foreign plan id → rejected.
    currentTestUserId = userB;
    const foreignPlan = await runSetupEvaluation(userB, { ...baseRequest(), planId: plan.id });
    expect(foreignPlan.ok).toBe(false);
  });
});
