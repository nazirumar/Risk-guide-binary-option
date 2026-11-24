/**
 * Phase 3 — Calculator service layer integration tests.
 *
 * DB-dependent (skip cleanly when DATABASE_URL is unset, matching the
 * tests/multi-market pattern). Verifies the application-level guarantees
 * the pure engines can't check themselves:
 *   - account lookup is ownership-scoped (rule #3)
 *   - unknown symbols are refused, not invented
 *   - the reference rate provider is the only rate source
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import argon2 from "argon2";
import { db } from "@/lib/db";
import {
  runForexCalculator,
  resolveCalculatorContext,
  buildReferenceRateProvider,
  listBuiltInForexInstruments,
  type ForexCalculatorRequest,
} from "@/server/lib/forex-calculators";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let userId: string;
let accountId: string;
let otherUserId: string;
let otherAccountId: string;

async function makeUser(email: string): Promise<string> {
  const user = await db.user.create({
    data: {
      email,
      name: email,
      passwordHash: await argon2.hash("test-pass"),
      emailVerified: new Date(),
      isOnboarded: true,
      timezone: "UTC",
    },
  });
  return user.id;
}

d("forex calculator service — context resolution", () => {
  beforeAll(async () => {
    // Isolated users per run (emails are unique per timestamp).
    const stamp = Date.now();
    userId = await makeUser(`forex-calc-${stamp}@test.local`);
    otherUserId = await makeUser(`forex-calc-other-${stamp}@test.local`);
    const account = await db.tradingAccount.create({
      data: {
        userId,
        name: "FX Main",
        broker: "TestBroker",
        currency: "USD",
        market: "FOREX",
        currentBalance: 10_000,
      },
    });
    accountId = account.id;
    const other = await db.tradingAccount.create({
      data: {
        userId: otherUserId,
        name: "Not Yours",
        broker: "TestBroker",
        currency: "EUR",
        market: "FOREX",
        currentBalance: 5000,
      },
    });
    otherAccountId = other.id;
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
  });

  it("resolves account currency from the user's OWN account (FOREX-pinned)", async () => {
    const r = await resolveCalculatorContext(userId, "EURUSD", accountId);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ctx.accountCurrency).toBe("USD");
    expect(r.ctx.spec.symbol).toBe("EURUSD");
    expect(r.ctx.market).toBe("FOREX");
  });

  it("REFUSES another user's account id (ownership scope)", async () => {
    const r = await resolveCalculatorContext(userId, "EURUSD", otherAccountId);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].code).toBe("ACCOUNT_NOT_FOUND");
  });

  it("prefers marginCurrency over currency when set", async () => {
    const acc = await db.tradingAccount.create({
      data: {
        userId,
        name: "FX Margin Ccy",
        broker: "TestBroker",
        currency: "USD",
        marginCurrency: "GBP",
        market: "FOREX",
        currentBalance: 1000,
      },
    });
    const r = await resolveCalculatorContext(userId, "EURUSD", acc.id);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.ctx.accountCurrency).toBe("GBP");
    await db.tradingAccount.delete({ where: { id: acc.id } });
  });

  it("unknown symbols are refused — no invented precision", async () => {
    const r = await resolveCalculatorContext(userId, "USDMXN");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].code).toBe("UNKNOWN_SYMBOL");
  });

  it("runForexCalculator dispatches every calculator end-to-end", async () => {
    const sizing: ForexCalculatorRequest = {
      calculator: "position-size",
      symbol: "EURUSD",
      basis: "BALANCE",
      basisValue: 10_000,
      riskPercentage: 1,
      entryPrice: 1.085,
      stopLossPrice: 1.083,
      estimatedCostsPerLot: 7,
      tradingAccountId: accountId,
    };
    const r = await runForexCalculator(userId, sizing);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const result = r.result as { ok: boolean; normalizedLots?: { toFixed: (n: number) => string } };
    expect(result.ok).toBe(true);
    expect(result.normalizedLots?.toFixed(2)).toBe("0.48");
    expect(r.meta.accountCurrency).toBe("USD");
    expect(r.meta.rateNotice).toContain("estimated");
  });

  it("runForexCalculator rejects a foreign account with ok:false", async () => {
    const r = await runForexCalculator(userId, {
      calculator: "pip-value",
      symbol: "EURUSD",
      volumeLots: 1,
      tradingAccountId: otherAccountId,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].code).toBe("ACCOUNT_NOT_FOUND");
  });

  it("pip calculator returns the §5 example distances", async () => {
    const r = await runForexCalculator(userId, {
      calculator: "pip",
      symbol: "USDJPY",
      entryPrice: 150.0,
      exitPrice: 150.1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const result = r.result as { pips: { toFixed: (n: number) => string } };
    expect(result.pips.toFixed(1)).toBe("10.0");
  });
});

describe("reference rate provider (pure, no DB)", () => {
  it("is available without DATABASE_URL and covers the majors", () => {
    const provider = buildReferenceRateProvider();
    expect(provider.getQuote("EUR", "USD")).not.toBeNull();
    expect(provider.getQuote("USD", "JPY")).not.toBeNull();
    expect(provider.getQuote("USD", "BRL")).toBeNull();
  });

  it("all reference rates are flagged estimated (static reference disclosure)", () => {
    const provider = buildReferenceRateProvider();
    const q = provider.getQuote("EUR", "USD");
    expect(q?.estimated).toBe(true);
    expect(q?.source).toBe("STATIC_REFERENCE");
  });
});

describe("built-in instrument list for the UI", () => {
  it("exposes the 8 spec symbols with display metadata", () => {
    const list = listBuiltInForexInstruments();
    expect(list.map((i) => i.symbol)).toContain("XAUUSD");
    expect(list.every((i) => i.contractSize > 0 && i.pipSize > 0)).toBe(true);
  });
});
