/**
 * Phase 7 — Planner integration tests (spec §17: planning, risk, checklist,
 * lifecycle, execution, conversion, security, dashboard).
 *
 * Server actions run with the shared requireUser mock (same pattern as
 * statement-import-integration). The risk BLOCK path is produced by saving a
 * tight max-risk profile via the Phase 4 service.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";
import Decimal from "decimal.js";

vi.mock("@/server/lib/require-user", () => ({
  requireUser: async () => {
    if (!currentTestUserId) throw new Error("test userId not set");
    return { userId: currentTestUserId };
  },
}));

import {
  createTradePlanAction,
  updateTradePlanAction,
  validatePlanAction,
  activatePlanAction,
  confirmExecutionAction,
  markMissedPlanAction,
  cancelPlanAction,
  movePlanToDraftAction,
  reviewPlanAction,
  convertPlanToJournalAction,
  linkMt5PositionAction,
  unlinkMt5PositionAction,
  getPlanDetailAction,
  addChecklistItemAction,
  toggleChecklistItemAction,
  saveChecklistTemplateAction,
} from "@/server/actions/forex-planner";
import {
  expireStalePlans,
  getPlanDashboard,
  getPlannerRiskSummary,
  ensureDefaultChecklistTemplate,
  listPlanMatchCandidates,
} from "@/server/lib/forex-planner";
import { saveForexRiskProfile } from "@/server/lib/risk/forex-engine";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let accountA: string;
let accountB: string;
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

const PLAN_INPUT = {
  tradingAccountId: "", // set in beforeAll
  symbol: "EURUSD",
  direction: "BUY" as const,
  plannedEntry: "1.08500",
  stopLoss: "1.08200",
  targets: [{ level: 1, price: "1.08900", partialPercent: 50 }],
  riskBasis: "EQUITY" as const,
  riskPercentage: 1,
  plannedEntryTime: new Date("2026-11-24T10:00:00.000Z"),
  marketBias: "HTF bearish, drawdown on PDL",
  setupRationale: "London sweep + MSS",
  invalidationCondition: "H1 close above Asia high",
  notes: "integration fixture",
};

function expectOk<T extends { ok: boolean }>(
  res: T,
): asserts res is T & {
  ok: true;
  id: string;
  status: import("@/lib/forex-planner").TradePlanStatus;
} {
  expect(res.ok).toBe(true);
}

d("forex planner — integration", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      makeUser(`planner-a-${stamp}@test.local`),
      makeUser(`planner-b-${stamp}@test.local`),
    ]);
    userA = a.id;
    userB = b.id;
    const accA = await client.tradingAccount.create({
      data: {
        userId: userA,
        name: "Planner FX",
        broker: "Test",
        currency: "USD",
        currentBalance: new Decimal("10000"),
        market: "FOREX",
        leverage: 100,
      },
    });
    const accB = await client.tradingAccount.create({
      data: {
        userId: userB,
        name: "Planner FX B",
        broker: "Test",
        currency: "USD",
        currentBalance: new Decimal("5000"),
        market: "FOREX",
        leverage: 100,
      },
    });
    accountA = accA.id;
    accountB = accB.id;
    PLAN_INPUT.tradingAccountId = accountA;
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  // ── Planning (§17) ────────────────────────────────────────────────────────

  it("creates a draft with a server-computed calculation snapshot", async () => {
    currentTestUserId = userA;
    const res = await createTradePlanAction(PLAN_INPUT);
    expect(res.ok).toBe(true);
    const plan = await client.tradePlan.findFirst({ where: { userId: userA, symbol: "EURUSD" } });
    expect(plan).toBeTruthy();
    expect(plan!.status).toBe("DRAFT");
    expect(Number(plan!.plannedEntry)).toBe(1.085);
    // 1% of 10000 = 100 intended; engine sizes 0.33 lots → 99 actual risk
    expect(plan!.riskAmount!.toFixed(2)).toBe("99.00");
    expect(plan!.stopLossPips!.toFixed(2)).toBe("30.00");
    const targets = await client.tradePlanTarget.findMany({ where: { planId: plan!.id } });
    expect(targets).toHaveLength(1);
    expect(targets[0].partialPercent!.toFixed(0)).toBe("50");
    const history = await client.tradePlanStatusHistory.findMany({ where: { planId: plan!.id } });
    expect(history).toHaveLength(1);
    expect(history[0].toStatus).toBe("DRAFT");
  });

  it("rejects invalid prices, invalid risk and unknown accounts (§17)", async () => {
    currentTestUserId = userA;
    const bad = await createTradePlanAction({ ...PLAN_INPUT, plannedEntry: "0" });
    expect(bad.ok).toBe(false);
    const badRisk = await createTradePlanAction({ ...PLAN_INPUT, riskPercentage: 150 });
    expect(badRisk.ok).toBe(false);
    const foreign = await createTradePlanAction({ ...PLAN_INPUT, tradingAccountId: accountB });
    expect(foreign.ok).toBe(false);
    const missing = await createTradePlanAction({ ...PLAN_INPUT, symbol: "  " });
    expect(missing.ok).toBe(false);
  });

  it("updates a draft (and only a draft) with recalculated numbers", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({ where: { userId: userA } });
    const res = await updateTradePlanAction(plan.id, { ...PLAN_INPUT, plannedEntry: "1.08600" });
    expect(res.ok).toBe(true);
    const updated = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(Number(updated.plannedEntry)).toBe(1.086);
    // SL stays 1.08200 → 40 pips now: 100/(40×10)=0.25 lots → 100.00 risk
    expect(updated.stopLossPips!.toFixed(2)).toBe("40.00");
    expect(updated.riskAmount!.toFixed(2)).toBe("100.00");
  });

  // ── Risk validation (§5/§17) ─────────────────────────────────────────────

  it("validates server-side: ALLOW → READY with a frozen approval snapshot", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({ where: { userId: userA } });
    const res = await validatePlanAction(plan.id);
    expect(res.ok).toBe(true);
    // Phase 8 §7: no calendar synced → ALLOW_WITH_WARNING (news disclosure),
    // which still approves the plan (allowed=true → READY).
    expect(res.riskOutcome).toBe("ALLOW_WITH_WARNING");
    const updated = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(updated.status).toBe("READY");
    expect(updated.riskDecision).toBeTruthy();
    const snapshot = updated.approvedSnapshot as { approvedAt?: string };
    expect(snapshot.approvedAt).toBeTruthy();
    expect(updated.riskEvaluatedAt).toBeTruthy();
  });

  it("BLOCKs a plan that exceeds the per-trade budget and keeps it BLOCKED", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({ where: { userId: userA } });
    // Tighten the profile: max 0.3% per trade → 99 USD risk (0.99%) violates.
    const saved = await saveForexRiskProfile(userA, accountA, {
      maxRiskPerTradePercent: 0.3,
      requireStopLoss: true,
    });
    expect(saved.ok).toBe(true);
    const res = await validatePlanAction(plan.id); // READY → BLOCKED via failing re-validation
    expect(res.ok).toBe(true);
    expect(res.riskOutcome).toBe("BLOCK");
    const blocked = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(blocked.status).toBe("BLOCKED");
    expect(blocked.statusReason).toContain("blocked");
    // Blocked plans refuse edits — they stay blocked until re-evaluation passes.
    const edit = await updateTradePlanAction(plan.id, PLAN_INPUT);
    expect(edit.ok).toBe(false);
    // Activation attempt is refused by the lifecycle (BLOCKED → ACTIVE invalid).
    await expect(activatePlanAction(plan.id)).rejects.toThrow(/BLOCKED to ACTIVE/);
    const decision = blocked.riskDecision as { violatedRules?: { code: string; action: string }[] };
    expect(
      decision.violatedRules?.some(
        (r) => r.code === "TRADE_RISK_EXCEEDS_LIMIT" && r.action === "BLOCK",
      ),
    ).toBe(true);
  });

  it("unblocks only through re-validation once the risk conditions are corrected", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({ where: { userId: userA } });
    await movePlanToDraftAction(plan.id); // BLOCKED → DRAFT
    const asDraft = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(asDraft.status).toBe("DRAFT");
    await saveForexRiskProfile(userA, accountA, {
      maxRiskPerTradePercent: 2,
      requireStopLoss: true,
    });
    const res = await validatePlanAction(plan.id);
    expect(res.riskOutcome).toBe("ALLOW_WITH_WARNING"); // Phase 8 §7 news disclosure; still allowed
    const ready = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(ready.status).toBe("READY");
    // requireStopLoss is on and the plan HAS an SL — no missing-stop rule and
    // NO BLOCK-action risk rule fired; the only violation may be the Phase 8
    // WARN-action news disclosure (§7/§8).
    const decision = ready.riskDecision as { violatedRules?: { code: string; action: string }[] };
    expect((decision.violatedRules ?? []).every((r) => r.action !== "BLOCK")).toBe(true);
    expect((decision.violatedRules ?? []).every((r) => r.code.startsWith("NEWS_"))).toBe(true);
  });

  it("blocks plans without a stop-loss when the profile requires one (§17)", async () => {
    currentTestUserId = userA;
    const res = await createTradePlanAction({ ...PLAN_INPUT, stopLoss: null });
    expect(res.ok).toBe(true);
    const plan = await client.tradePlan.findFirstOrThrow({
      where: { userId: userA, stopLoss: null },
      orderBy: { createdAt: "desc" },
    });
    const v = await validatePlanAction(plan.id);
    expect(v.riskOutcome).toBe("BLOCK");
    const blocked = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    const decision = blocked.riskDecision as { violatedRules?: { code: string }[] };
    expect(decision.violatedRules?.some((r) => r.code === "TRADE_RISK_MISSING_STOP_LOSS")).toBe(
      true,
    );
    await cancelPlanAction(plan.id, "fixture cleanup");
  });

  // ── Lifecycle + execution (§6/§12/§17) ───────────────────────────────────

  it("walks READY → ACTIVE → EXECUTED with slippage computed server-side", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({
      where: { userId: userA, status: "READY" },
    });
    const act = await activatePlanAction(plan.id);
    expectOk(act);
    expect(act.status).toBe("ACTIVE");

    const exec = await confirmExecutionAction(plan.id, {
      executionStatus: "AS_PLANNED",
      actualEntry: "1.08502",
      actualVolume: "0.35",
      executionSpread: 0.4,
    });
    expectOk(exec);
    const done = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(done.status).toBe("EXECUTED");
    expect(done.executionStatus).toBe("AS_PLANNED");
    expect(Number(done.actualEntry)).toBe(1.08502);
    expect(Number(done.actualVolume)).toBe(0.35);
    // BUY: (1.08502 − 1.08600)/0.0001 = −9.8 pips (better fill than planned)
    expect(done.slippagePips!.toNumber()).toBeCloseTo(-9.8, 4);
    const history = await client.tradePlanStatusHistory.findMany({
      where: { planId: plan.id },
      orderBy: { createdAt: "asc" },
    });
    const statuses = history.map((h) => h.toStatus);
    expect(statuses).toEqual(expect.arrayContaining(["ACTIVE", "EXECUTED"]));
  });

  it("records MODIFIED executions and NOT_EXECUTED → MISSED (§12)", async () => {
    currentTestUserId = userA;
    const draft = await createTradePlanAction(PLAN_INPUT);
    expectOk(draft);
    await validatePlanAction(draft.id);
    await activatePlanAction(draft.id); // outcomes are recorded from ACTIVE
    const missed = await confirmExecutionAction(draft.id, {
      executionStatus: "NOT_EXECUTED",
      executionNotes: "entry never confirmed",
    });
    expectOk(missed);
    expect(missed.status).toBe("MISSED");

    const draft2 = await createTradePlanAction(PLAN_INPUT);
    expectOk(draft2);
    await validatePlanAction(draft2.id);
    await activatePlanAction(draft2.id);
    const mod = await confirmExecutionAction(draft2.id, {
      executionStatus: "MODIFIED",
      actualEntry: "1.08510",
      actualVolume: "0.2",
    });
    expectOk(mod);
    const modPlan = await client.tradePlan.findUniqueOrThrow({ where: { id: draft2.id! } });
    expect(modPlan.executionStatus).toBe("MODIFIED");
    expect(modPlan.status).toBe("EXECUTED");
    // EXECUTED → CANCELLED is invalid (terminal direction from EXECUTED is REVIEWED only).
    await expect(cancelPlanAction(draft2.id)).rejects.toThrow(/EXECUTED to CANCELLED/);
    expect((await client.tradePlan.findUniqueOrThrow({ where: { id: draft2.id } })).status).toBe(
      "EXECUTED",
    );
  });

  it("enforces invalid transitions (ACTIVE → EXECUTED only via confirm)", async () => {
    currentTestUserId = userA;
    const draft = await createTradePlanAction(PLAN_INPUT);
    expectOk(draft);
    await expect(activatePlanAction(draft.id)).rejects.toThrow(/DRAFT to ACTIVE/);
    await validatePlanAction(draft.id);
    await expect(markMissedPlanAction(draft.id)).rejects.toThrow(/READY to MISSED/);
    await cancelPlanAction(draft.id, "cleanup");
  });

  it("marks REVIEWED after execution", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({
      where: { userId: userA, status: "EXECUTED", executionStatus: "AS_PLANNED" },
      orderBy: { createdAt: "desc" },
    });
    const res = await reviewPlanAction(plan.id, "good patience on the entry");
    expect(res.ok).toBe(true);
    const reviewed = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(reviewed.status).toBe("REVIEWED");
    expect(reviewed.notes).toContain("good patience");
  });

  // ── Expiry sweep (§6/§17) ────────────────────────────────────────────────

  it("expires stale plans with a history row", async () => {
    currentTestUserId = userA;
    const stale = await createTradePlanAction({
      ...PLAN_INPUT,
      expiresAt: new Date(Date.now() - 3600_000),
    });
    expectOk(stale);
    const count = await expireStalePlans(userA);
    expect(count).toBeGreaterThanOrEqual(1);
    const expired = await client.tradePlan.findUniqueOrThrow({ where: { id: stale.id } });
    expect(expired.status).toBe("EXPIRED");
    const history = await client.tradePlanStatusHistory.findMany({ where: { planId: expired.id } });
    expect(history.some((h) => h.toStatus === "EXPIRED")).toBe(true);
    const again = await expireStalePlans(userA); // idempotent
    const afterAgain = await client.tradePlan.findUniqueOrThrow({ where: { id: expired.id } });
    expect(afterAgain.status).toBe("EXPIRED");
    expect(again).toBe(0);
  });

  // ── Checklist templates (§7/§17) ─────────────────────────────────────────

  it("creates the default checklist with every spec item, and manages custom items", async () => {
    currentTestUserId = userB;
    const tpl = await ensureDefaultChecklistTemplate(userB);
    expect(tpl!.items.length).toBe(22);
    const add = await addChecklistItemAction(tpl!.id, "CUSTOM", "Check broker rollover time");
    expect(add.ok).toBe(true);
    const dup = await addChecklistItemAction(tpl!.id, "CUSTOM", "check broker rollover time");
    expect(dup.ok).toBe(false);
    const item = await client.checklistItem.findFirstOrThrow({
      where: { templateId: tpl!.id, label: "Check broker rollover time" },
    });
    const toggled = await toggleChecklistItemAction(item.id, false);
    expect(toggled.ok).toBe(true);
    const after = await client.checklistItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.enabled).toBe(false);
  });

  it("rejects duplicate-label templates and creates strategy-bound templates", async () => {
    currentTestUserId = userB;
    const dup = await saveChecklistTemplateAction({
      name: "Dup",
      items: [
        { category: "DISCIPLINE", label: "Same" },
        { category: "DISCIPLINE", label: "same" },
      ],
    });
    expect(dup.ok).toBe(false);
    const okTpl = await saveChecklistTemplateAction({
      name: "Sweep playbook",
      items: [{ category: "CUSTOM", label: "Sweep level marked" }],
    });
    expect(okTpl.ok).toBe(true);
  });

  it("snapshots the trader's checklist answers onto the plan (§11)", async () => {
    currentTestUserId = userB;
    const tpl = await ensureDefaultChecklistTemplate(userB);
    const enabled = tpl!.items.filter((i) => i.enabled);
    const res = await createTradePlanAction({
      tradingAccountId: accountB,
      symbol: "GBPUSD",
      direction: "SELL",
      plannedEntry: "1.27000",
      stopLoss: "1.27200",
      riskBasis: "EQUITY",
      riskPercentage: 0.5,
      checklistTemplateId: tpl!.id,
      checkedItemIds: enabled.slice(0, 5).map((i) => i.id),
    });
    expectOk(res);
    const plan = await client.tradePlan.findUniqueOrThrow({ where: { id: res.id } });
    const results = plan.checklistResults as { itemId: string; checked: boolean }[];
    expect(results.length).toBe(enabled.length);
    expect(results.filter((r) => r.checked).length).toBe(5);
  });

  // ── Plan → journal conversion (§13/§17) ──────────────────────────────────

  it("converts an EXECUTED plan idempotently, preserving planned AND actual values", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({
      where: {
        userId: userA,
        status: { in: ["EXECUTED", "REVIEWED"] },
        executionStatus: "AS_PLANNED",
      },
      orderBy: { createdAt: "asc" },
    });
    const res = await convertPlanToJournalAction(plan.id);
    expectOk(res);
    expect(res.journalTradeId).toBeTruthy();
    const trade = await client.trade.findUniqueOrThrow({ where: { id: res.journalTradeId } });
    expect(trade.market).toBe("FOREX");
    expect(trade.asset).toBe("EURUSD");
    expect(trade.tags).toContain("planner");
    const detail = await client.forexTradeDetail.findUniqueOrThrow({
      where: { tradeId: trade.id },
    });
    // Actual values on the trade
    expect(detail.entryPrice.toFixed(5)).toBe("1.08502");
    expect(detail.volumeLots.toFixed(2)).toBe("0.35");
    // Planned values preserved from the plan (risk 0.25 lots × 40 pips × 10 USD)
    expect(detail.plannedRiskAmount!.toFixed(2)).toBe("100.00");
    // Blended R:R from the plan target: TP1 1.08900 = 30 pips / 40 pips risk
    expect(detail.plannedRR!.toFixed(3)).toBe("0.750");
    expect(detail.setupType).toBeNull();
    expect(detail.status).toBe("OPEN");
    // Notes carry the planner context + checklist
    expect(trade.setupNotes).toContain("HTF bearish");
    expect(trade.setupNotes).toContain("Invalidation: H1 close above Asia high");
    // Plan keeps its own record + the link
    const after = await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(after.journalTradeId).toBe(trade.id);
    expect(after.plannedEntry.toFixed(5)).toBe("1.08600"); // plan NOT overwritten
    // Idempotent second call returns the same journal trade
    const again = await convertPlanToJournalAction(plan.id);
    expectOk(again);
    expect(again.journalTradeId).toBe(trade.id);
    const trades = await client.trade.count({
      where: { userId: userA, asset: "EURUSD", market: "FOREX" },
    });
    expect(trades).toBe(1);
  });

  it("refuses conversion for non-executed plans", async () => {
    currentTestUserId = userB;
    const tpl = await ensureDefaultChecklistTemplate(userB);
    const draft = await createTradePlanAction({
      tradingAccountId: accountB,
      symbol: "USDJPY",
      direction: "BUY",
      plannedEntry: "150.000",
      stopLoss: "149.800",
      riskBasis: "EQUITY",
      riskPercentage: 1,
      checklistTemplateId: tpl!.id,
      checkedItemIds: [],
    });
    expect(draft.ok).toBe(true);
    expectOk(draft);
    const res = await convertPlanToJournalAction(draft.id);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.message).toContain("DRAFT");
  });

  // ── MT5 match workflow (§12/§17) ─────────────────────────────────────────

  it("suggests reviewable MT5 matches and links them reversibly", async () => {
    currentTestUserId = userA;
    const connection = await client.mt5Connection.create({
      data: {
        userId: userA,
        name: "Test agent",
        status: "ACTIVE",
        tokenHash: `hash-${Date.now()}`,
        tokenPrefix: "abcd",
      },
    });
    const mt5Account = await client.mt5Account.create({
      data: {
        connectionId: connection.id,
        userId: userA,
        mt5Login: "12345",
        currency: "USD",
        balance: new Decimal("10000"),
        equity: new Decimal("10000"),
      },
    });
    const strong = await client.mt5Position.create({
      data: {
        mt5AccountId: mt5Account.id,
        userId: userA,
        ticket: "T1",
        symbolRaw: "EURUSD.m",
        symbol: "EURUSD",
        direction: "LONG",
        volumeLots: new Decimal("0.35"),
        entryPrice: new Decimal("1.08502"),
        openTime: new Date(Date.now() - 60_000),
        status: "OPEN",
        syncedAt: new Date(),
      },
    });
    const ambiguous = await client.mt5Position.create({
      data: {
        mt5AccountId: mt5Account.id,
        userId: userA,
        ticket: "T2",
        symbolRaw: "EURUSD.m",
        symbol: "EURUSD",
        direction: "SHORT",
        volumeLots: new Decimal("1.0"),
        entryPrice: new Decimal("1.09"),
        openTime: new Date(Date.now() - 7 * 3600_000),
        status: "OPEN",
        syncedAt: new Date(),
      },
    });
    const plan = await client.tradePlan.findFirstOrThrow({
      where: { userId: userA, status: { in: ["EXECUTED", "REVIEWED"] }, symbol: "EURUSD" },
      orderBy: { createdAt: "asc" },
    });
    const candidates = await listPlanMatchCandidates(userA, plan.id);
    expect(candidates.ok).toBe(true);
    const ids = candidates.candidates!.map((c) => c.ticket);
    expect(ids).toContain("T1");
    const strongRow = candidates.candidates!.find((c) => c.ticket === "T1")!;
    expect(strongRow.strength).toBe("STRONG");
    // Link + unlink are reviewable and reversible.
    const linked = await linkMt5PositionAction(plan.id, strong.id);
    expect(linked.ok).toBe(true);
    expect(
      (await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } })).matchedMt5PositionId,
    ).toBe(strong.id);
    const unlinked = await unlinkMt5PositionAction(plan.id);
    expect(unlinked.ok).toBe(true);
    expect(
      (await client.tradePlan.findUniqueOrThrow({ where: { id: plan.id } })).matchedMt5PositionId,
    ).toBeNull();
    // Foreign positions are linkable by owner only.
    currentTestUserId = userB;
    const foreign = await linkMt5PositionAction(plan.id, ambiguous.id);
    expect(foreign.ok).toBe(false);
    currentTestUserId = userA;
  });

  // ── Dashboard (§14/§17) ──────────────────────────────────────────────────

  it("builds the dashboard: counts, risk summary with planned risk, quality flags", async () => {
    currentTestUserId = userA;
    const dash = await getPlanDashboard(userA, accountA);
    expect(
      dash.counts.READY +
        dash.counts.ACTIVE +
        dash.counts.EXECUTED +
        dash.counts.REVIEWED +
        dash.counts.EXPIRED,
    ).toBeGreaterThan(0);
    expect(dash.risk).toBeTruthy();
    expect(dash.risk!.equity).toBe(10000);
    // READY/ACTIVE plans claim planned risk; expired/executed ones don't.
    expect(dash.risk!.plannedOpenRisk).toBeGreaterThanOrEqual(0);
    expect(dash.history.length).toBeGreaterThan(0);
    expect(Array.isArray(dash.planQuality.missingFieldsPlans)).toBe(true);
  });

  it("computes the risk summary from real account numbers only", async () => {
    currentTestUserId = userA;
    const summary = await getPlannerRiskSummary(userA, accountA);
    expect(summary).toBeTruthy();
    expect(summary!.currency).toBe("USD");
    expect(summary!.balance).toBe(10000);
  });

  // ── Security (§16/§17) ───────────────────────────────────────────────────

  it("isolates plans per user: read, validate, edit, detail and candidates", async () => {
    const planA = await client.tradePlan.findFirstOrThrow({ where: { userId: userA } });
    currentTestUserId = userB;
    const detail = await getPlanDetailAction(planA.id);
    expect(detail.ok).toBe(true);
    expect(detail.ok && detail.plan).toBe(null);
    const val = await validatePlanAction(planA.id);
    expect(val.ok).toBe(false);
    const upd = await updateTradePlanAction(planA.id, PLAN_INPUT);
    expect(upd.ok).toBe(false);
    const conv = await convertPlanToJournalAction(planA.id);
    expect(conv.ok).toBe(false);
    const dash = await getPlanDashboard(userB, accountA); // foreign account
    expect(dash.todayPlans).toHaveLength(0);
    currentTestUserId = userA;
  });

  it("rejects plan creation against a BINARY account (market gate)", async () => {
    const binary = await client.tradingAccount.create({
      data: {
        userId: userA,
        name: "Binary",
        broker: "Test",
        currency: "USD",
        currentBalance: new Decimal("1000"),
      },
    });
    currentTestUserId = userA;
    const res = await createTradePlanAction({ ...PLAN_INPUT, tradingAccountId: binary.id });
    expect(res.ok).toBe(false);
    expect(res.message).toContain("FOREX");
    await client.tradingAccount.delete({ where: { id: binary.id } });
  });
});
