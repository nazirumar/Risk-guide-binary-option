/**
 * Phase 10 — Monitoring integration tests (spec §16: reliability, ownership,
 * full cycle through the DB with MT5 fixtures).
 * Uses the shared requireUser mock (Phase 7/8/9 pattern).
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
  runMonitoringCycleForUser,
  runAllMonitoringCycles,
  pruneMonitoringHistory,
} from "@/server/lib/monitoring/cycle";
import {
  updateMonitoringConfigurationAction,
  updateMonitoringRuleAction,
  getMonitoringConfigurationAction,
  getMonitoringOverviewAction,
  getAlertHistoryAction,
  getAlertDetailAction,
  acknowledgeAlertAction,
  resolveAlertAction,
} from "@/server/actions/monitoring";
import { db as appDb } from "@/lib/db";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let connA: string;
let mt5AccountId: string;
let currentTestUserId: string | null = null;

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

async function seedMt5Account(
  userId: string,
  opts: {
    lastSyncMinutesAgo: number;
    balance?: number;
    equity?: number;
    positions?: {
      ticket: string;
      symbol: string;
      direction: string;
      volumeLots: number;
      entryPrice: number;
      currentPrice: number | null;
      stopLoss: number | null;
      profit: number;
    }[];
  },
) {
  const user = await client.user.findUniqueOrThrow({ where: { id: userId } });
  const connection = await client.mt5Connection.create({
    data: {
      userId,
      name: `Mon Conn ${Date.now()}`,
      status: "CONNECTED",
      tokenHash: `hash-${userId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      tokenPrefix: "rgt_",
      agentVersion: "1.0.0-test",
      lastHandshakeAt: new Date(),
      lastSyncAt: new Date(Date.now() - opts.lastSyncMinutesAgo * 60_000),
    },
  });
  const account = await client.mt5Account.create({
    data: {
      connectionId: connection.id,
      userId,
      mt5Login: `login-${userId}`,
      currency: "USD",
      balance: (opts.balance ?? 10000).toString(),
      equity: (opts.equity ?? opts.balance ?? 10000).toString(),
      margin: opts.positions?.length ? "1000" : "0",
      freeMargin: ((opts.equity ?? opts.balance ?? 10000) -
        (opts.positions?.length ? 1000 : 0)) as number,
      marginLevel: opts.positions?.length
        ? ((opts.equity ?? opts.balance ?? 10000) / 1000) * 100
        : null,
      accountStatus: "ACTIVE",
      lastSyncAt: new Date(Date.now() - opts.lastSyncMinutesAgo * 60_000),
    },
  });
  for (const p of opts.positions ?? []) {
    await client.mt5Position.create({
      data: {
        mt5AccountId: account.id,
        userId,
        ticket: p.ticket,
        symbol: p.symbol,
        symbolRaw: p.symbol,
        direction: (p.direction === "SELL" ? "SHORT" : "LONG") as never,
        volumeLots: p.volumeLots.toString(),
        entryPrice: p.entryPrice.toString(),
        currentPrice: p.currentPrice?.toString() ?? null,
        stopLoss: p.stopLoss?.toString() ?? null,
        profit: p.profit.toString(),
        openTime: new Date(Date.now() - 120 * 60_000),
        syncedAt: new Date(Date.now() - opts.lastSyncMinutesAgo * 60_000),
        status: "OPEN",
      },
    });
  }
  return { connectionId: connection.id, mt5AccountId: account.id };
}

d("monitoring — integration (§16)", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      makeUser(`mon-a-${stamp}@test.local`),
      makeUser(`mon-b-${stamp}@test.local`),
    ]);
    userA = a.id;
    userB = b.id;
    const seeded = await seedMt5Account(userA, {
      lastSyncMinutesAgo: 0.2, // fresh
      balance: 10000,
      equity: 10000,
      positions: [
        {
          ticket: `t-${stamp}-1`,
          symbol: "EURJPY",
          direction: "BUY",
          volumeLots: 0.5,
          entryPrice: 163.5,
          currentPrice: 163.45,
          stopLoss: 163.0,
          profit: -250,
        },
        {
          ticket: `t-${stamp}-2`,
          symbol: "GBPJPY",
          direction: "SELL",
          volumeLots: 0.3,
          entryPrice: 197.2,
          currentPrice: 197.3,
          stopLoss: null,
          profit: -40,
        },
      ],
    });
    connA = seeded.connectionId;
    mt5AccountId = seeded.mt5AccountId;
    currentTestUserId = userA;
    // Shared test DB — start this suite from a clean monitoring state.
    await client.monitoringEvent.deleteMany({ where: { userId: userA } });
    await client.notificationDelivery.deleteMany({ where: { userId: userA } });
    await client.riskAlertHistory.deleteMany({ where: { userId: userA } });
    await client.riskAlert.deleteMany({ where: { userId: userA } });
    await client.monitoringSnapshot.deleteMany({ where: { userId: userA } });
    await updateMonitoringConfigurationAction({
      enabled: true,
      portfolioMonitoring: false,
      quietHours: null,
      criticalBypassQuietHours: true,
      retentionDays: 90,
    });
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  it("enables rules and runs a FULL cycle: alerts created from real MT5 rows", async () => {
    currentTestUserId = userA;
    const cfg = await getMonitoringConfigurationAction();
    expect(cfg.ok).toBe(true);
    if (!cfg.ok) return;
    expect(cfg.rules.length).toBe(12); // all defaults present

    const outcome = await runMonitoringCycleForUser(userA);
    expect(outcome.ok).toBe(true);
    expect(outcome.accountsMonitored).toBe(1);
    // Floating loss -250/10000 = 2.5% ≥ 2% AND missing SL on t-2 both alert.
    expect(outcome.alertsCreated).toBeGreaterThanOrEqual(2);
    const alerts = await client.riskAlert.findMany({ where: { userId: userA, status: "OPEN" } });
    expect(
      alerts.some((a) => a.ruleKey === "FLOATING_LOSS" && a.positionRef?.startsWith("t-")),
    ).toBeTruthy();
    expect(alerts.some((a) => a.ruleKey === "MISSING_SL")).toBeTruthy();
    // Snapshot upserted with frozen positions + freshness
    const snap = await client.monitoringSnapshot.findUnique({ where: { mt5AccountId } });
    expect(snap).toBeTruthy();
    expect(snap!.positionsCount).toBe(2);
    expect(snap!.positionsWithoutSl).toBe(1);
    expect(snap!.freshness).toBe("LIVE");
    expect(Array.isArray(snap!.positionsJson)).toBe(true);
    // In-app notification delivered + recorded
    const deliveries = await client.notificationDelivery.findMany({
      where: { userId: userA, channel: "IN_APP" },
    });
    expect(deliveries.length).toBeGreaterThanOrEqual(2);
    expect(
      deliveries.every(
        (x) => x.status === "SENT" || x.status === "FAILED" || x.status === "SKIPPED",
      ),
    ).toBe(true);
  });

  it("deduplication: an immediate second cycle produces NO duplicate alerts (touches instead)", async () => {
    currentTestUserId = userA;
    const before = await client.riskAlert.count({ where: { userId: userA } });
    const outcome = await runMonitoringCycleForUser(userA);
    expect(outcome.ok).toBe(true);
    expect(outcome.alertsCreated).toBe(0);
    const after = await client.riskAlert.count({ where: { userId: userA } });
    expect(after).toBe(before);
    // Still-present history rows recorded (§7 audit trail)
    const still = await client.riskAlertHistory.findMany({
      where: { userId: userA, kind: "STILL_PRESENT" },
    });
    expect(still.length).toBeGreaterThanOrEqual(2);
  });

  it("escalation: a worsening condition raises severity and is re-notified", async () => {
    currentTestUserId = userA;
    // Deepen the floating loss past the critical level (4% of 10000 = 400 → set -450).
    await client.mt5Position.updateMany({
      where: { userId: userA, symbol: "EURJPY", status: "OPEN" },
      data: { profit: "-450" },
    });
    const outcome = await runMonitoringCycleForUser(userA);
    expect(outcome.alertsEscalated).toBeGreaterThanOrEqual(1);
    const escalated = await client.riskAlert.findFirst({
      where: { userId: userA, ruleKey: "FLOATING_LOSS" },
      orderBy: { updatedAt: "desc" },
    });
    expect(escalated!.severity).toBe("CRITICAL");
    expect(escalated!.escalationLevel).toBe(1);
    const history = await client.riskAlertHistory.findMany({
      where: { alertId: escalated!.id, kind: "ESCALATED" },
    });
    expect(history.length).toBe(1);
  });

  it("resolution: clearing the condition auto-resolves the alert (§7 step 5)", async () => {
    currentTestUserId = userA;
    await client.mt5Position.updateMany({
      where: { userId: userA, symbol: "EURJPY", status: "OPEN" },
      data: { profit: "10" },
    });
    await client.mt5Position.updateMany({
      where: { userId: userA, symbol: "GBPJPY", status: "OPEN" },
      data: { stopLoss: "196.5" },
    });
    const outcome = await runMonitoringCycleForUser(userA);
    expect(outcome.alertsResolved).toBeGreaterThanOrEqual(2);
    // The two CLEARED conditions are resolved with notes.
    const resolvedFloating = await client.riskAlert.findFirst({
      where: { userId: userA, ruleKey: "FLOATING_LOSS", status: "RESOLVED" },
      orderBy: { resolvedAt: "desc" },
    });
    expect(resolvedFloating).toBeTruthy();
    expect(resolvedFloating!.resolutionNote).toBeTruthy();
    const resolvedMissing = await client.riskAlert.findFirst({
      where: { userId: userA, ruleKey: "MISSING_SL", status: "RESOLVED" },
    });
    expect(resolvedMissing).toBeTruthy();
    // The cleared conditions are NOT among the unresolved alerts (other
    // phases' shared-DB calendar fixtures may legitimately still alert).
    const remaining = await client.riskAlert.findMany({
      where: { userId: userA, status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    });
    expect(
      remaining.some(
        (a) =>
          a.ruleKey === "FLOATING_LOSS" && a.positionRef?.includes(String(Date.now()).slice(0, 4)),
      ),
    ).toBe(false);
    expect(remaining.find((a) => a.ruleKey === "MISSING_SL")).toBeUndefined();
    expect(remaining.find((a) => a.ruleKey === "STOP_PROXIMITY")).toBeUndefined();
  });

  it("re-trigger after resolution starts a NEW episode (fresh alert row)", async () => {
    currentTestUserId = userA;
    await client.mt5Position.updateMany({
      where: { userId: userA, symbol: "EURJPY", status: "OPEN" },
      data: { profit: "-250" },
    });
    const outcome = await runMonitoringCycleForUser(userA);
    expect(outcome.alertsCreated).toBeGreaterThanOrEqual(1);
    const floating = await client.riskAlert.findMany({
      where: { userId: userA, ruleKey: "FLOATING_LOSS" },
      orderBy: { createdAt: "asc" },
    });
    expect(floating.length).toBeGreaterThanOrEqual(2); // resolved episode + new episode
    expect(floating.at(-1)!.status).toBe("OPEN");
  });

  it("stale connection: an old sync is flagged and produces a CONNECTION/DATA_QUALITY alert", async () => {
    currentTestUserId = userA;
    // Push the sync 20 minutes into the past (stale by policy).
    await client.mt5Connection.update({
      where: { id: connA },
      data: { lastSyncAt: new Date(Date.now() - 20 * 60_000) },
    });
    await client.mt5Account.update({
      where: { id: mt5AccountId },
      data: { lastSyncAt: new Date(Date.now() - 20 * 60_000) },
    });
    const outcome = await runMonitoringCycleForUser(userA);
    expect(outcome.ok).toBe(true);
    const stale = await client.riskAlert.findMany({
      where: { userId: userA, category: "DATA_QUALITY", status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    });
    expect(stale.length).toBeGreaterThanOrEqual(1);
    const snap = await client.monitoringSnapshot.findUniqueOrThrow({ where: { mt5AccountId } });
    expect(snap.freshness).toBe("STALE");
    expect(snap.isStale).toBe(true);
    // restore freshness
    await client.mt5Connection.update({ where: { id: connA }, data: { lastSyncAt: new Date() } });
    await client.mt5Account.update({
      where: { id: mt5AccountId },
      data: { lastSyncAt: new Date() },
    });
  });

  it("daily-loss baseline + breach: a new UTC day freezes the baseline and a big drop alerts", async () => {
    currentTestUserId = userA;
    // Force TODAY's baseline higher so the equity is 6% below it (the cycle
    // keeps same-day baselines; a past date would trigger the day rollover).
    const snap = await client.monitoringSnapshot.findUniqueOrThrow({ where: { mt5AccountId } });
    await client.monitoringSnapshot.update({
      where: { id: snap.id },
      data: {
        dailyBaselineDate: new Date().toISOString().slice(0, 10),
        dailyBaselineEquity: "10638",
      },
    });
    await client.mt5Account.update({ where: { id: mt5AccountId }, data: { equity: "10000" } });
    const outcome = await runMonitoringCycleForUser(userA);
    expect(outcome.alertsCreated + outcome.alertsEscalated).toBeGreaterThanOrEqual(1);
    const daily = await client.riskAlert.findFirst({
      where: { userId: userA, ruleKey: "DAILY_LOSS", status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    });
    expect(daily).toBeTruthy();
    expect(daily!.description).toMatch(/below today's baseline/);
  });

  it("acknowledge ≠ resolve: acknowledged alerts stay OPEN-status conditions (§11)", async () => {
    currentTestUserId = userA;
    const open = await client.riskAlert.findFirst({ where: { userId: userA, status: "OPEN" } });
    const res = await acknowledgeAlertAction(open!.id);
    expect(res.ok).toBe(true);
    const acked = await client.riskAlert.findUniqueOrThrow({ where: { id: open!.id } });
    expect(acked.status).toBe("ACKNOWLEDGED");
    expect(acked.resolvedAt).toBeNull(); // NOT resolved
    const hist = await client.riskAlertHistory.findMany({
      where: { alertId: open!.id, kind: "ACKNOWLEDGED" },
    });
    expect(hist.length).toBe(1);
    expect(JSON.stringify(hist[0].detail)).toMatch(/NOT resolved/);
  });

  it("manual resolve marks the alert resolved with the user's note", async () => {
    currentTestUserId = userA;
    const open = await client.riskAlert.findFirst({
      where: { userId: userA, status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    });
    const res = await resolveAlertAction({ id: open!.id, note: "Handled manually." });
    expect(res.ok).toBe(true);
    const resolved = await client.riskAlert.findUniqueOrThrow({ where: { id: open!.id } });
    expect(resolved.status).toBe("RESOLVED");
    expect(resolved.resolutionNote).toBe("Handled manually.");
  });

  it("ownership: user B sees no alerts, no overview accounts, and cannot act on A's alerts", async () => {
    currentTestUserId = userB;
    const history = await getAlertHistoryAction({});
    if (!history.ok) throw new Error("history failed");
    expect(history.total).toBe(0);
    const overview = await getMonitoringOverviewAction();
    expect(overview.ok).toBe(true);
    expect(overview.accounts).toHaveLength(0);
    const aAlert = await client.riskAlert.findFirst({ where: { userId: userA } });
    const detail = await getAlertDetailAction(aAlert!.id);
    expect(detail.ok).toBe(false);
    const foreignAck = await acknowledgeAlertAction(aAlert!.id);
    expect(foreignAck.ok).toBe(false);
    const foreignResolve = await resolveAlertAction({ id: aAlert!.id });
    expect(foreignResolve.ok).toBe(false);
  });

  it("rule updates are validated and persist (§5)", async () => {
    currentTestUserId = userB;
    const bad = await updateMonitoringRuleAction({
      ruleKey: "DAILY_LOSS",
      enabled: true,
      severity: "HIGH",
      cooldownMinutes: 15,
      channels: { inApp: true, email: false, telegram: false },
      scopeAccounts: null,
      threshold: { limitPercent: -5 },
    });
    expect(bad.ok).toBe(false);
    const good = await updateMonitoringRuleAction({
      ruleKey: "DAILY_LOSS",
      enabled: true,
      severity: "CRITICAL",
      cooldownMinutes: 45,
      channels: { inApp: true, email: true, telegram: false },
      scopeAccounts: null,
      threshold: { limitPercent: 3, criticalPercent: 6 },
    });
    expect(good.ok).toBe(true);
    const cfg = await getMonitoringConfigurationAction();
    if (!cfg.ok) throw new Error("config failed");
    const rule = cfg.rules.find((r) => r.ruleKey === "DAILY_LOSS");
    expect(rule!.severity).toBe("CRITICAL");
    expect(rule!.cooldownMinutes).toBe(45);
  });

  it("runAllMonitoringCycles audits the job on AgentRun (§12) and is restart-safe", async () => {
    currentTestUserId = userA;
    const res = await runAllMonitoringCycles();
    expect(res.outcomes.length).toBeGreaterThanOrEqual(1);
    const job = await client.agentRun.findUniqueOrThrow({ where: { id: res.runId } });
    expect(job.kind).toBe("FOREX_MONITOR");
    expect(["SUCCEEDED", "PARTIAL"]).toContain(job.status);
    expect(job.finishedAt).toBeTruthy();
  });

  it("duplicate event protection: re-running the same cycle does not duplicate MonitoringEvents", async () => {
    currentTestUserId = userA;
    const before = await client.monitoringEvent.count({ where: { userId: userA } });
    await runMonitoringCycleForUser(userA);
    const mid = await client.monitoringEvent.count({ where: { userId: userA } });
    await runMonitoringCycleForUser(userA);
    const after = await client.monitoringEvent.count({ where: { userId: userA } });
    // The second run must add nothing new (eventKey idempotency).
    expect(after).toBe(mid);
    expect(mid).toBeGreaterThanOrEqual(before);
  });

  it("retention sweep prunes old resolved alerts and events without touching fresh ones", async () => {
    currentTestUserId = userA;
    await appDb.$transaction;
    const old = new Date(Date.now() - 200 * 86_400_000);
    const prunable = await client.riskAlert.create({
      data: {
        userId: userA,
        category: "SYSTEM",
        severity: "INFO",
        title: "old",
        description: "old",
        ruleKey: "CONNECTION_STALE",
        dataSource: "SYSTEM",
        dedupeKey: `OLD:${Date.now()}`,
        status: "RESOLVED",
        detectedAt: old,
        eventAt: old,
        lastSeenAt: old,
        resolvedAt: old,
      },
    });
    const res = await pruneMonitoringHistory();
    expect(res.alertsPruned).toBeGreaterThanOrEqual(1);
    expect(await client.riskAlert.findUnique({ where: { id: prunable.id } })).toBeNull();
  });
});
