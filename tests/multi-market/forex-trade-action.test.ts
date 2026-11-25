/**
 * Phase 2 — Multi-market integration tests (DB-backed).
 *
 * Covers: forex trade creation through the real server action (with mocked
 * session), market compatibility gating, cross-user isolation, spine
 * placeholder contract, balance recompute, audit logging, binary regression
 * (createTradeAction unaffected), and unified trade loading.
 *
 * All DB-dependent suites are skipped when DATABASE_URL is unset so CI
 * (which has no database) still reports these as skipped, not failed.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

const holder = vi.hoisted(() => ({ userId: "" }));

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

import Decimal from "decimal.js";
import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";
import { createForexTradeAction } from "@/server/actions/forex-trades";
import { createTradeAction } from "@/server/actions/trades";
import { getUnifiedTrade, toUnifiedTrade } from "@/server/lib/trade-core";
import { evaluateTradeRisk } from "@/server/lib/risk/engine";
import { createTradingAccountAction } from "@/server/actions/accounts";
import { resolveAccountMarket } from "@/lib/markets/registry";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: { id: string };
let userB: { id: string };
let forexAccountA: { id: string };
let legacyAccountA: { id: string };

async function makeUser(email: string) {
  return client.user.create({
    data: {
      email,
      name: email,
      passwordHash: await argon2.hash("test-pass"),
      emailVerified: new Date(),
      isOnboarded: true,
      timezone: "UTC",
      preTradeConfirmSkipDemo: true, // DEMO binary trades skip confirmation in tests
    },
  });
}

d("Multi-market integration — accounts + trades + isolation", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    await client.user.deleteMany({});
    userA = await makeUser("mm-a@test.local");
    userB = await makeUser("mm-b@test.local");
    holder.userId = userA.id;
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  it("creates an account with a dedicated FOREX market via the action", async () => {
    const form = new FormData();
    form.set("name", "FX Live");
    form.set("broker", "IC Markets");
    form.set("currency", "USD");
    form.set("type", "DEMO");
    form.set("startingBalance", "5000");
    form.set("market", "FOREX");
    const res = await createTradingAccountAction(form);
    expect(res.ok).toBe(true);
    expect(res.accountId).toBeTruthy();
    const row = await client.tradingAccount.findUniqueOrThrow({
      where: { id: res.accountId! },
    });
    expect(row.market).toBe("FOREX");
    forexAccountA = { id: row.id };
  });

  it("creates a legacy account (no market field sent) with market=null", async () => {
    const form = new FormData();
    form.set("name", "Binary Legacy");
    form.set("broker", "Deriv");
    form.set("currency", "USD");
    form.set("type", "DEMO");
    form.set("startingBalance", "1000");
    const res = await createTradingAccountAction(form);
    expect(res.ok).toBe(true);
    const row = await client.tradingAccount.findUniqueOrThrow({
      where: { id: res.accountId! },
    });
    expect(row.market).toBeNull();
    expect(resolveAccountMarket(row)).toBe("BINARY_OPTIONS");
    legacyAccountA = { id: row.id };
  });

  it("rejects an invalid market key at validation", async () => {
    const form = new FormData();
    form.set("name", "Bad");
    form.set("broker", "X");
    form.set("currency", "USD");
    form.set("type", "DEMO");
    form.set("startingBalance", "100");
    form.set("market", "CRYPTO");
    const res = await createTradingAccountAction(form);
    expect(res.ok).toBe(false);
    expect(res.fieldErrors?.market).toBeTruthy();
  });

  it("opens a forex position through the action: spine + detail + balance + audit", async () => {
    const form = new FormData();
    form.set("tradingAccountId", forexAccountA.id);
    form.set("asset", "EUR/USD");
    form.set("direction", "LONG");
    form.set("volumeLots", "0.5");
    form.set("entryPrice", "1.08500");
    form.set("stopLoss", "1.08000");
    form.set("takeProfit", "1.09000");
    form.set("commission", "3.5");
    form.set("swap", "-1.2");
    form.set("riskAmount", "50");
    form.set("entryReason", "London open breakout");
    const res = await createForexTradeAction(form);
    expect(res.ok).toBe(true);
    expect(res.tradeId).toBeTruthy();

    const row = await client.trade.findUniqueOrThrow({
      where: { id: res.tradeId! },
      include: { forexDetail: true },
    });
    // Market + spine placeholder contract
    expect(row.market).toBe("FOREX");
    expect(row.direction).toBe("CALL"); // mirrored LONG
    expect(row.payoutPercent.toString()).toBe("0");
    expect(row.expiryMinutes).toBe(0);
    expect(row.stake.toString()).toBe("50"); // risk-amount snapshot
    expect(row.result).toBe("OPEN");
    expect(row.profitLoss.toString()).toBe("0");
    // Detail row carries the forex specifics
    expect(row.forexDetail).not.toBeNull();
    expect(row.forexDetail!.direction).toBe("LONG");
    expect(row.forexDetail!.volumeLots.toString()).toBe("0.5");
    expect(row.forexDetail!.entryPrice.toString()).toBe("1.085");
    expect(row.forexDetail!.stopLoss!.toString()).toBe("1.08");
    expect(row.forexDetail!.takeProfit!.toString()).toBe("1.09");
    expect(row.forexDetail!.commission.toString()).toBe("3.5");
    expect(row.forexDetail!.swap.toString()).toBe("-1.2");
    expect(row.forexDetail!.riskAmount!.toString()).toBe("50");

    // Balance recompute ran (OPEN P/L = 0 → balance unchanged)
    const account = await client.tradingAccount.findUniqueOrThrow({
      where: { id: forexAccountA.id },
    });
    expect(new Decimal(account.currentBalance.toString()).toNumber()).toBe(5000);

    // Audit row
    const audit = await client.auditLog.findFirstOrThrow({
      where: { action: "FOREX_TRADE_OPENED", entityId: row.id },
    });
    expect(audit.userId).toBe(userA.id);
  });

  it("rejects forex trades on legacy (unrestricted) accounts", async () => {
    const form = new FormData();
    form.set("tradingAccountId", legacyAccountA.id);
    form.set("asset", "GBP/USD");
    form.set("direction", "SHORT");
    form.set("volumeLots", "0.1");
    form.set("entryPrice", "1.2650");
    const res = await createForexTradeAction(form);
    expect(res.ok).toBe(false);
    expect(res.riskDecision?.reasonCodes).toContain("MARKET_NOT_ALLOWED");
  });

  it("rejects price-invalid forex trades (SL above entry for LONG) at validation", async () => {
    const form = new FormData();
    form.set("tradingAccountId", forexAccountA.id);
    form.set("asset", "EUR/USD");
    form.set("direction", "LONG");
    form.set("volumeLots", "0.1");
    form.set("entryPrice", "1.08500");
    form.set("stopLoss", "1.09000"); // above entry — invalid for LONG
    const res = await createForexTradeAction(form);
    expect(res.ok).toBe(false);
    expect(res.fieldErrors?.stopLoss).toBeTruthy();
  });

  it("isolates users: user A cannot open a forex trade on user B's account", async () => {
    holder.userId = userA.id;
    const bAccount = await client.tradingAccount.create({
      data: {
        userId: userB.id,
        name: "B FX",
        broker: "X",
        currency: "USD",
        type: "DEMO",
        startingBalance: "100",
        currentBalance: "100",
        market: "FOREX",
      },
    });
    const form = new FormData();
    form.set("tradingAccountId", bAccount.id);
    form.set("asset", "EUR/USD");
    form.set("direction", "LONG");
    form.set("volumeLots", "0.1");
    form.set("entryPrice", "1.08500");
    const res = await createForexTradeAction(form);
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/Account not found/i);
  });

  it("getUnifiedTrade: owner loads the forex trade; another user gets null", async () => {
    const trade = await client.trade.findFirstOrThrow({
      where: { userId: userA.id, market: "FOREX" },
    });
    holder.userId = userA.id;
    const own = await getUnifiedTrade(userA.id, trade.id);
    expect(own).not.toBeNull();
    expect(own!.market).toBe("FOREX");
    expect(own!.forex?.direction).toBe("LONG");

    holder.userId = userB.id;
    const foreign = await getUnifiedTrade(userB.id, trade.id);
    expect(foreign).toBeNull();
    holder.userId = userA.id;
  });

  it("binary regression: createTradeAction still works on legacy accounts and marks BINARY_OPTIONS", async () => {
    const form = new FormData();
    form.set("tradingAccountId", legacyAccountA.id);
    form.set("asset", "EUR/USD (OTC)");
    form.set("direction", "PUT");
    form.set("stake", "25");
    form.set("payoutPercent", "0.85");
    form.set("expiryMinutes", "5");
    const res = await createTradeAction(form);
    expect(res.ok).toBe(true);
    const row = await client.trade.findUniqueOrThrow({ where: { id: res.tradeId! } });
    expect(row.market).toBe("BINARY_OPTIONS");
    expect(row.stake.toString()).toBe("25");
    expect(row.payoutPercent.toString()).toBe("0.85");
    expect(row.expiryMinutes).toBe(5);
    expect(row.direction).toBe("PUT");
    const detail = await client.forexTradeDetail.findFirst({
      where: { tradeId: row.id },
    });
    expect(detail).toBeNull(); // binary trades never carry forex details
  });

  it("risk engine V2: shared rules run for forex proposals (budget + contract)", async () => {
    // Seed a per-account profile so the budget is computable.
    const profile = await client.riskProfile.upsert({
      where: { userId_tradingAccountId: { userId: userA.id, tradingAccountId: forexAccountA.id } },
      create: {
        userId: userA.id,
        tradingAccountId: forexAccountA.id,
        riskPerTradePercent: "2",
        maxDailyLossPercent: "6",
        maxTradesPerDay: 8,
        maxConsecutiveLosses: 3,
        cooldownMinutes: 15,
        maxOpenTrades: 3,
      },
      update: { maxTradesPerDay: 8, maxOpenTrades: 3 },
    });
    expect(profile).toBeTruthy();
    // Phase 4: the forex account also gets a forex risk profile — the forex
    // engine (dispatched for FOREX proposals) reads ITS thresholds.
    await client.forexRiskProfile.upsert({
      where: { tradingAccountId: forexAccountA.id },
      // Only the frequency cap is set — the open position left by the
      // earlier test (0.5 lots, 50-pip stop) must not trip a per-trade cap.
      create: { userId: userA.id, tradingAccountId: forexAccountA.id, maxTradesPerDay: 8 },
      update: { maxTradesPerDay: 8, maxRiskPerTradePercent: null, maxFixedCashRisk: null },
    });
    const decision = await evaluateTradeRisk({
      userId: userA.id,
      tradingAccountId: forexAccountA.id,
      market: "FOREX",
      forex: {
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: 1.085,
        stopLossPrice: 1.08,
        volumeLots: 0.1,
      },
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.decision.allowed).toBe(true);
    // Phase 8 §7: a news-related disclosure is always present (calendar
    // unavailable OR a real event warning) — WARN severity, never a block.
    expect(decision.decision.severity).toBe("WARN");
    expect(decision.decision.reasonCodes.some((c) => c.startsWith("NEWS_"))).toBe(true);
    expect(decision.decision.recommendedAction).toBe("POSTPONE_ENTRY"); // §8 ACTION_BY_CODE
    expect(decision.decision.remainingRiskBudget.currency).toBe("USD");
    // Budget is computed from the forex profile: maxTradesPerDay − trades
    // OPENED today (frequency limiting counts open positions too — Phase 4).
    const tradesToday = await client.trade.count({
      where: {
        userId: userA.id,
        tradingAccountId: forexAccountA.id,
        openedAt: { gte: new Date(new Date().toISOString().slice(0, 10)) },
      },
    });
    expect(tradesToday).toBeGreaterThan(0);
    expect(decision.decision.remainingRiskBudget.tradesRemaining).toBe(8 - tradesToday);
    expect(typeof decision.decision.evaluatedAt).toBe("string");
  });

  it("risk engine V2: market mismatch blocks without calling legacy rules", async () => {
    const decision = await evaluateTradeRisk({
      userId: userA.id,
      tradingAccountId: legacyAccountA.id,
      market: "FOREX",
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.decision.allowed).toBe(false);
    expect(decision.decision.reasonCodes).toEqual(["MARKET_NOT_ALLOWED"]);
    expect(decision.decision.recommendedAction).toBe("REVIEW_ACCOUNT");
  });

  it("risk engine V2: account ownership enforced (B's account is invisible to A)", async () => {
    const bAccount = await client.tradingAccount.findFirstOrThrow({
      where: { userId: userB.id },
    });
    const decision = await evaluateTradeRisk({
      userId: userA.id,
      tradingAccountId: bAccount.id,
      market: "FOREX",
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.decision.allowed).toBe(false);
    expect(decision.decision.reasonCodes).toEqual(["ACCOUNT_NOT_FOUND"]);
  });

  it("mapper integrity: a FOREX trade without its detail row throws", async () => {
    const row = await client.trade.findFirstOrThrow({
      where: { userId: userA.id, market: "FOREX" },
    });
    expect(() => toUnifiedTrade(row)).toThrow(/FOREX but no ForexTradeDetail/);
  });
});
