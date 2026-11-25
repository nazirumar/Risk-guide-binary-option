/**
 * Phase 4 — Forex risk engine integration (DB-dependent, skip cleanly
 * without DATABASE_URL): ownership enforcement, unified dispatch, event
 * persistence with cross-user isolation, equity snapshots, audit trail.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";
import { evaluateTradeRisk } from "@/server/lib/risk/engine";
import {
  evaluateForexTradeRisk,
  getForexRiskOverview,
  saveForexRiskProfile,
} from "@/server/lib/risk/forex-engine";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: { id: string };
let userB: { id: string };
let forexAccount: { id: string };
let binaryAccount: { id: string };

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

d("forex risk engine — integration", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    userA = await makeUser(`fx-risk-a-${stamp}@test.local`);
    userB = await makeUser(`fx-risk-b-${stamp}@test.local`);
    forexAccount = await client.tradingAccount.create({
      data: {
        userId: userA.id,
        name: "FX Risk",
        broker: "Test",
        currency: "USD",
        market: "FOREX",
        currentBalance: 10_000,
        leverage: 100,
      },
    });
    binaryAccount = await client.tradingAccount.create({
      data: {
        userId: userA.id,
        name: "Binary",
        broker: "Test",
        currency: "USD",
        market: "BINARY_OPTIONS",
        currentBalance: 5_000,
      },
    });
  });

  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
    await client.$disconnect();
  });

  it("forex evaluation runs the forex engine and returns a valid Phase 4 decision", async () => {
    const r = await evaluateForexTradeRisk(userA.id, forexAccount.id, {
      symbol: "EURUSD",
      direction: "LONG",
      entryPrice: 1.085,
      stopLossPrice: 1.083,
      volumeLots: 0.1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.decision.market).toBe("FOREX");
    expect(r.decision.accountId).toBe(forexAccount.id);
    expect(r.decision.evaluationId).toBeTruthy();
    // Phase 8 §7: with no calendar data ever synced and news validation
    // mandatory by default, the decision is an HONEST ALLOW_WITH_WARNING —
    // never a silent ALLOW.
    // Phase 8 §7: with no calendar data ever synced and news validation
    // mandatory by default, the decision is an HONEST ALLOW_WITH_WARNING —
    // never a silent ALLOW. (The shared test DB may hold synced events from
    // other suites, so the warning can be either the availability disclosure
    // or a real NEWS_BLACKOUT — both are WARN-action news rules.)
    expect(r.decision.outcome).toBe("ALLOW_WITH_WARNING");
    expect(r.decision.reasonCodes.some((c) => c.startsWith("NEWS_"))).toBe(true);
    expect(r.decision.severity).toBe("MEDIUM"); // WARN action → MEDIUM on the §13 scale
    expect(r.decision.remainingRiskBudget.currency).toBe("USD");
    expect(r.decision.assumptions.join(" ")).toContain("Correlation analysis inactive");
  });

  it("the §5 blocking example blocks and persists a TRADE_RISK_EXCEEDED event", async () => {
    // Per-trade budget: min(1% of 10 000 = 100, fixed 10) = 10.
    // Proposed risk: 50 pips × 10 USD/pip/lot × 0.1 lot = 50 → excess 40.
    await saveForexRiskProfile(userA.id, forexAccount.id, {
      maxRiskPerTradePercent: 1,
      maxFixedCashRisk: 10,
    });
    const r = await evaluateForexTradeRisk(userA.id, forexAccount.id, {
      symbol: "EURUSD",
      direction: "LONG",
      entryPrice: 1.085,
      stopLossPrice: 1.08,
      volumeLots: 0.1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.decision.allowed).toBe(false);
    expect(r.decision.outcome).toBe("BLOCK");
    const violation = r.decision.violatedRules.find((v) => v.code === "TRADE_RISK_EXCEEDS_LIMIT");
    expect(violation?.details?.excessRisk).toBe("40.00"); // 50 − 10
    const event = await client.forexRiskEvent.findFirst({
      where: { tradingAccountId: forexAccount.id, ruleCode: "TRADE_RISK_EXCEEDS_LIMIT" },
      orderBy: { createdAt: "desc" },
    });
    expect(event).not.toBeNull();
    expect(event!.decision).toBe("BLOCK");
    expect(event!.category).toBe("TRADE_RISK_EXCEEDED");
    expect(event!.configVersion).toBeGreaterThan(0);
    expect(event!.userId).toBe(userA.id);
  });

  it("risk events are ownership-scoped: B cannot see or trigger A's account events", async () => {
    const foreign = await evaluateForexTradeRisk(userB.id, forexAccount.id, {
      symbol: "EURUSD",
      direction: "LONG",
      entryPrice: 1.085,
      stopLossPrice: 1.083,
      volumeLots: 0.1,
    });
    expect(foreign.ok).toBe(false);
    if (foreign.ok) return;
    expect(foreign.code).toBe("ACCOUNT_NOT_FOUND");
    const visible = await client.forexRiskEvent.findMany({ where: { userId: userB.id } });
    expect(visible.length).toBe(0);
  });

  it("unified dispatch: FOREX proposal → forex engine; missing detail → structured block", async () => {
    const noDetail = await evaluateTradeRisk({
      userId: userA.id,
      tradingAccountId: forexAccount.id,
      market: "FOREX",
    });
    expect(noDetail.ok).toBe(true);
    if (!noDetail.ok) return;
    expect(noDetail.decision.allowed).toBe(false);
    expect(noDetail.decision.reasonCodes).toEqual(["TRADE_RISK_INVALID"]);
  });

  it("unified dispatch: forex proposal on a BINARY account → MARKET_NOT_ALLOWED (never forex rules)", async () => {
    const r = await evaluateTradeRisk({
      userId: userA.id,
      tradingAccountId: binaryAccount.id,
      market: "FOREX",
      forex: {
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: 1.085,
        stopLossPrice: 1.083,
        volumeLots: 0.1,
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.decision.allowed).toBe(false);
    expect(r.decision.reasonCodes).toEqual(["MARKET_NOT_ALLOWED"]);
    // No forex risk event was written for the rejected binary-account proposal.
    const events = await client.forexRiskEvent.findMany({
      where: { tradingAccountId: binaryAccount.id },
    });
    expect(events.length).toBe(0);
  });

  it("equity snapshots are recorded by evaluations (drawdown series)", async () => {
    await evaluateForexTradeRisk(userA.id, forexAccount.id, {
      symbol: "EURUSD",
      direction: "LONG",
      entryPrice: 1.085,
      stopLossPrice: 1.083,
      volumeLots: 0.1,
    });
    const snaps = await client.accountEquitySnapshot.findMany({
      where: { tradingAccountId: forexAccount.id },
    });
    expect(snaps.length).toBeGreaterThan(0);
    expect(snaps[0].source).toBe("RISK_EVALUATION");
  });

  it("risk overview aggregates the dashboard payload", async () => {
    const o = await getForexRiskOverview(userA.id, forexAccount.id);
    expect(o).not.toBeNull();
    if (!o) return;
    expect(o.currency).toBe("USD");
    expect(o.equity).toBe(10_000);
    expect(o.config.maxRiskPerTradePercent).toBe(1);
    expect(o.assumptions.length).toBeGreaterThan(0);
  });

  it("configuration saves are audited and version-stamped", async () => {
    const r1 = await saveForexRiskProfile(userA.id, forexAccount.id, {
      maxDailyLossPercent: 3,
      maxTradesPerDay: 10,
    });
    expect(r1.ok).toBe(true);
    const audit = await client.auditLog.findFirst({
      where: { userId: userA.id, action: "FOREX_RISK_PROFILE_UPDATE", entityId: forexAccount.id },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).not.toBeNull();
    const r2 = await saveForexRiskProfile(userA.id, forexAccount.id, { maxDailyLossPercent: 4 });
    expect(r2.version).toBe((r1.version ?? 0) + 1);
    const invalid = await saveForexRiskProfile(userA.id, forexAccount.id, {
      maxDailyLossPercent: 500,
    });
    expect(invalid.ok).toBe(false);
    const foreign = await saveForexRiskProfile(userB.id, forexAccount.id, {
      maxDailyLossPercent: 1,
    });
    expect(foreign.ok).toBe(false);
  });
});
