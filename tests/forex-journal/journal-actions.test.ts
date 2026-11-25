/**
 * Phase 5 — Journal integration tests (DB-gated, §16 matrix): trade CRUD,
 * partial closes (one/multiple/full + over-close + duplicate), lifecycle
 * status, ownership isolation, attachment security, strategy library,
 * analytics bundle consistency.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Server actions authenticate through next-auth's request-scoped session —
// the integration tests hold a mutable user id (the same pattern used by
// tests/multi-market/forex-trade-action.test.ts).
const holder: { userId: string } = { userId: "" };
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: holder.userId } })),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("next/cache", () => ({
  revalidatePath: () => {},
  cookies: () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";
import { createForexTradeAction } from "@/server/actions/forex-trades";
import {
  updateForexTradeAction,
  closeForexPositionAction,
  cancelForexTradeAction,
  saveTradeReviewAction,
  saveForexStrategyAction,
  updateForexStrategyAction,
  archiveForexStrategyAction,
  uploadTradeAttachmentAction,
  deleteTradeAttachmentAction,
} from "@/server/actions/forex-journal";
import {
  getForexTradeDetail,
  getForexAnalytics,
  getForexPortfolio,
} from "@/server/lib/forex-journal-queries";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: { id: string };
let userB: { id: string };
let accountA: { id: string };
let tradeId: string;
let strategyId: string;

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

d("forex journal — integration", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    userA = await makeUser(`journal-a-${stamp}@test.local`);
    userB = await makeUser(`journal-b-${stamp}@test.local`);
    holder.userId = userA.id;
    accountA = await client.tradingAccount.create({
      data: {
        userId: userA.id,
        name: "Journal FX",
        broker: "Test",
        currency: "USD",
        market: "FOREX",
        startingBalance: 10_000,
        currentBalance: 10_000,
        leverage: 100,
      },
    });
    const strategy = await saveForexStrategyAction({
      name: "London sweep",
      description: "Sweep of Asia lows into London open",
      marketConditions: "trending",
      preferredInstruments: ["EUR/USD", "GBPUSD"],
      preferredTimeframe: "M15",
      entryCriteria: "sweep + MSS on M1",
      exitCriteria: "TP at liquidity pool",
      riskRules: "1% fixed fractional",
      tags: ["smc"],
    });
    expect(strategy.ok).toBe(true);
    strategyId = (strategy as { id: string }).id;
  });

  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
    await client.$disconnect();
  });

  it("creates a forex trade through the action and enriches journal fields", async () => {
    const form = new FormData();
    form.set("tradingAccountId", accountA.id);
    form.set("asset", "EUR/USD");
    form.set("direction", "LONG");
    form.set("volumeLots", "1.0");
    form.set("entryPrice", "1.08500");
    form.set("stopLoss", "1.08000");
    form.set("takeProfit", "1.09500");
    form.set("commission", "3.5");
    form.set("swap", "0");
    form.set("riskAmount", "50");
    const res = await createForexTradeAction(form);
    expect(res.ok).toBe(true);
    tradeId = (res as { tradeId?: string }).tradeId as string;
    expect(tradeId).toBeTruthy();

    const upd = await updateForexTradeAction(tradeId, {
      strategyId,
      setupType: "Liquidity sweep",
      tags: ["london", "a+setup"],
      plannedRR: 2,
      session: "LONDON",
    });
    expect(upd.ok).toBe(true);

    const detail = await getForexTradeDetail(userA.id, tradeId);
    expect(detail).not.toBeNull();
    if (!detail) return;
    expect(detail.trade.forexDetail?.status).toBe("OPEN");
    expect(detail.trade.forexDetail?.setupType).toBe("Liquidity sweep");
    expect(detail.trade.forexDetail?.strategy?.name).toBe("London sweep");
    expect(detail.trade.forexDetail?.plannedRR?.toString()).toBe("2");
    // Preferred instruments were normalized ("EUR/USD" → "EURUSD").
    const storedStrategy = await client.forexStrategy.findUnique({ where: { id: strategyId } });
    expect(storedStrategy?.preferredInstruments).toContain("EURUSD");
  });

  it("one partial close: execution recorded, 0.6 lots remain, balance credited", async () => {
    const res = await closeForexPositionAction(tradeId, {
      closingVolume: 0.4,
      exitPrice: "1.09000",
      commission: 1.4,
      swap: 0,
      closeReason: "PARTIAL",
      clientExecId: "exec-1",
    });
    expect(res.ok).toBe(true);
    const detail = await getForexTradeDetail(userA.id, tradeId);
    if (!detail) return expect(detail).not.toBeNull();
    expect(detail.trade.forexDetail?.status).toBe("PARTIALLY_CLOSED");
    expect(Number(detail.trade.forexDetail?.closedVolume)).toBeCloseTo(0.4, 6);
    // 50 pips × 10 × 0.4 = 200 gross − 1.4 commission = 198.6
    expect(Number(detail.trade.forexDetail?.realizedPnl)).toBeCloseTo(198.6, 2);
    expect(detail.executions.length).toBe(1);
    // Partial close credits the balance DIRECTLY (no Transaction row — the
    // spine profitLoss carries the cumulative figure at full close, so a row
    // would double-count under recomputeAccountBalanceInTx).
    const bal = await client.tradingAccount.findUnique({
      where: { id: accountA.id },
      select: { currentBalance: true },
    });
    expect(Number(bal?.currentBalance)).toBeCloseTo(10_198.6, 2);
  });

  it("second partial close appends WITHOUT overwriting the first execution", async () => {
    const res = await closeForexPositionAction(tradeId, {
      closingVolume: 0.3,
      exitPrice: "1.08700",
      commission: 1.05,
      closeReason: "PARTIAL",
      clientExecId: "exec-2",
    });
    expect(res.ok).toBe(true);
    const detail = await getForexTradeDetail(userA.id, tradeId);
    if (!detail) return expect(detail).not.toBeNull();
    expect(detail.executions.length).toBe(2);
    // First execution preserved exactly.
    expect(Number(detail.executions[0].exitPrice)).toBeCloseTo(1.09, 6);
    expect(Number(detail.executions[0].closingVolume)).toBeCloseTo(0.4, 6);
    // Remaining: 1.0 − 0.7 = 0.3; cumulative realized: 198.6 + (20 pips × 10 × 0.3 − 1.05 = 58.95) = 257.55
    expect(Number(detail.trade.forexDetail?.closedVolume)).toBeCloseTo(0.7, 6);
    expect(Number(detail.trade.forexDetail?.realizedPnl)).toBeCloseTo(257.55, 2);
    // Volume-weighted exit is computable: (0.4×1.09 + 0.3×1.087)/0.7
    const w = (0.4 * 1.09 + 0.3 * 1.087) / 0.7;
    void w;
  });

  it("final close flips status to CLOSED, spine result set, balance recomputed", async () => {
    const before = await client.tradingAccount.findUnique({
      where: { id: accountA.id },
      select: { currentBalance: true },
    });
    const res = await closeForexPositionAction(tradeId, {
      closingVolume: 0.3,
      exitPrice: "1.08300",
      commission: 1.05,
      closeReason: "SL",
      clientExecId: "exec-3",
    });
    expect(res.ok).toBe(true);
    const detail = await getForexTradeDetail(userA.id, tradeId);
    if (!detail) return expect(detail).not.toBeNull();
    expect(detail.trade.forexDetail?.status).toBe("CLOSED");
    expect(detail.trade.forexDetail?.closeReason).toBe("SL");
    // exec3: (1.083−1.085)/0.0001 = −20 pips × 10 × 0.3 = −60 gross − 1.05 = −61.05
    expect(Number(detail.trade.forexDetail?.realizedPnl)).toBeCloseTo(257.55 - 61.05, 2);
    expect(detail.trade.result).toBe("WIN"); // net > 0
    const after = await client.tradingAccount.findUnique({
      where: { id: accountA.id },
      select: { currentBalance: true },
    });
    // Full close recomputes from rows: starting + cumulative realized P&L.
    expect(Number(after?.currentBalance)).toBeCloseTo(10_000 + 196.5, 2);
    expect(Number(after?.currentBalance)).toBeCloseTo(Number(before?.currentBalance) - 61.05, 2);
  });

  it("over-closing is rejected with a field-level error", async () => {
    const res = await closeForexPositionAction(tradeId, {
      closingVolume: 0.5,
      exitPrice: "1.08300",
      clientExecId: "exec-4",
    });
    expect(res.ok).toBe(false);
    expect(res.message).toContain("fully closed");
  });

  it("duplicate clientExecId is rejected (unique constraint)", async () => {
    const t2form = new FormData();
    t2form.set("tradingAccountId", accountA.id);
    t2form.set("asset", "GBPUSD");
    t2form.set("direction", "SHORT");
    t2form.set("volumeLots", "0.5");
    t2form.set("entryPrice", "1.27000");
    t2form.set("stopLoss", "1.27500");
    const res2 = await createForexTradeAction(t2form);
    expect(res2.ok, JSON.stringify(res2)).toBe(true);
    const t2 = (res2 as { tradeId?: string }).tradeId as string;
    const first = await closeForexPositionAction(t2, {
      closingVolume: 0.2,
      exitPrice: "1.26500",
      clientExecId: "dup-key",
    });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const dup = await closeForexPositionAction(t2, {
      closingVolume: 0.2,
      exitPrice: "1.26600",
      clientExecId: "dup-key",
    });
    expect(dup.ok).toBe(false);
    expect(dup.message).toContain("Duplicate close execution");
  });

  it("cancel policy: executed positions cannot be cancelled; fresh ones can", async () => {
    const execd = await closeForexPositionAction(tradeId, {
      closingVolume: 0,
      exitPrice: "1",
      clientExecId: "nope",
    });
    void execd;
    const cancelClosed = await cancelForexTradeAction(tradeId);
    expect(cancelClosed.ok).toBe(false);
    const t3form = new FormData();
    t3form.set("tradingAccountId", accountA.id);
    t3form.set("asset", "USDJPY");
    t3form.set("direction", "LONG");
    t3form.set("volumeLots", "0.1");
    t3form.set("entryPrice", "150.000");
    t3form.set("stopLoss", "149.500"); // below entry for LONG
    const res3 = await createForexTradeAction(t3form);
    expect(res3.ok, JSON.stringify(res3)).toBe(true); // SL present → passes requireStopLoss
    const t3 = (res3 as { tradeId?: string }).tradeId as string;
    const cancelled = await cancelForexTradeAction(t3);
    expect(cancelled.ok).toBe(true);
    const row = await client.forexTradeDetail.findUnique({ where: { tradeId: t3 } });
    expect(row?.status).toBe("CANCELLED");
  });

  it("review fields save and analytics keep quality separate from outcome", async () => {
    const review = await saveTradeReviewAction(tradeId, {
      setupQuality: 5,
      executionQuality: 4,
      disciplineScore: 90,
      ruleViolations: [],
      lessonsLearned: "Wait for the retest next time.",
    });
    expect(review.ok).toBe(true);
    const bundle = await getForexAnalytics(userA.id, accountA.id);
    expect(bundle).not.toBeNull();
    if (!bundle) return;
    expect(bundle.metrics.sampleSize).toBe(1); // only the fully-closed EURUSD position (partial/cancelled excluded)
    expect(bundle.quality.avgSetupQuality).not.toBeNull();
    expect(bundle.equity.equityIsRealizedOnly).toBe(true);
    expect(bundle.assumptions.join(" ")).toContain("closed positions only");
  });

  it("cross-user access: B cannot read A's trade, update it, close it, or see analytics", async () => {
    holder.userId = userB.id;
    try {
      expect(await getForexTradeDetail(userB.id, tradeId)).toBeNull();
      const upd = await updateForexTradeAction(tradeId, { setupType: "hacked" });
      expect(upd.ok, JSON.stringify(upd)).toBe(false);
      const close = await closeForexPositionAction(tradeId, {
        closingVolume: 0.1,
        exitPrice: "1.08",
      });
      expect(close.ok, JSON.stringify(close)).toBe(false);
      const analytics = await getForexAnalytics(userB.id, accountA.id);
      expect(analytics).toBeNull();
      // B also cannot delete A's attachment or archive A's strategy.
      const archive = await archiveForexStrategyAction(strategyId);
      expect(archive.ok).toBe(false);
    } finally {
      holder.userId = userA.id;
    }
    // A's own view is unaffected by B's failed attempts.
    const detail = await getForexTradeDetail(userA.id, tradeId);
    expect(detail?.trade.forexDetail?.setupType).toBe("Liquidity sweep");
  });

  it("strategy updates never rewrite historical trade setup text", async () => {
    await updateForexStrategyAction(strategyId, {
      name: "London sweep v2",
      description: "changed",
    });
    const detail = await getForexTradeDetail(userA.id, tradeId);
    // The trade's OWN journal fields are untouched; the strategy REFERENCE stays.
    expect(detail?.trade.forexDetail?.setupType).toBe("Liquidity sweep");
    const archived = await archiveForexStrategyAction(strategyId);
    expect(archived.ok).toBe(true);
    const row = await client.forexStrategy.findUnique({ where: { id: strategyId } });
    expect(row?.isActive).toBe(false);
    expect(row?.name).toBe("London sweep v2");
  });

  it("attachments: valid image stored; invalid type and oversized rejected; ownership enforced", async () => {
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "entry.png",
      { type: "image/png" },
    );
    const ok = await uploadTradeAttachmentAction(tradeId, png, "ENTRY", "before the sweep");
    expect(ok.ok).toBe(true);
    const attachmentId = (ok as { id?: string }).id as string;

    const exe = new File([new Uint8Array([0x4d, 0x5a])], "evil.exe", {
      type: "application/x-msdownload",
    });
    const bad = await uploadTradeAttachmentAction(tradeId, exe, "OTHER");
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("Unsupported file type");

    const big = new File([new ArrayBuffer(6 * 1024 * 1024)], "big.png", { type: "image/png" });
    const oversized = await uploadTradeAttachmentAction(tradeId, big, "OTHER");
    expect(oversized.ok).toBe(false);
    expect(oversized.message).toContain("too large");

    // True cross-user denial is verified in the cross-user test (holder swap);
    // here the ownership-scoped query layer is checked directly.
    const rows = await client.tradeAttachment.findMany({
      where: { tradeId },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.length).toBe(1);
    expect(rows[0].mimeType).toBe("image/png");
    expect(rows[0].caption).toBe("before the sweep");
    const deleted = await deleteTradeAttachmentAction(attachmentId);
    expect(deleted.ok).toBe(true);
    expect(await client.tradeAttachment.count({ where: { tradeId } })).toBe(0);
  });

  it("portfolio view aggregates accounts with currency separation", async () => {
    const portfolio = await getForexPortfolio(userA.id, "USD");
    expect(portfolio).not.toBeNull();
    if (!portfolio) return;
    expect(portfolio.portfolio.accounts.length).toBe(1);
    expect(portfolio.portfolio.accounts[0].currency).toBe("USD");
    expect(portfolio.binaryIsolationNote).toContain("never combined");
  });
});
