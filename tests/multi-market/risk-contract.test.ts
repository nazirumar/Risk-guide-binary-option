/**
 * Phase 2 — Risk engine contract tests.
 * Pure part: legacy→V2 mapping + code/action tables + schema validation.
 * DB part (skipped without DATABASE_URL): the engine wrapping the legacy
 * evaluateRisk() — proves the V2 layer cannot bypass existing risk checks.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import {
  reasonCodeForReason,
  recommendedActionForCodes,
  tradeRiskDecisionSchema,
  type TradeRiskDecision,
} from "@/server/lib/risk/contract";
import { toTradeRiskDecision } from "@/server/lib/risk/engine";
import type { RiskCheckResult } from "@/server/lib/risk-check";
import type { RiskProfile } from "@prisma/client";

// ─── Legacy reason texts (verbatim from risk-check.ts) ───────────────────────

const LEGACY_REASONS = {
  lockout: "Active lockout: DAILY_LOSS (expires 2026-01-02T00:00:00.000Z).",
  dailyLossPct: "Daily loss limit reached: 60.00 of 60.00 (6.00% of balance).",
  dailyLossAmt: "Daily loss amount limit reached: 120.00 of 120.00 cap.",
  weeklyLoss: "Weekly loss limit reached: 120.00 of 240.00 (5.00% of balance).",
  profitTarget:
    "Daily profit target reached: 50.00 profit ≥ target 50.00 (5.00% of balance). Stop-when-ahead.",
  consec: "Max consecutive losses reached: 3 in a row (limit 3). Cooldown 15min applies.",
  maxTrades: "Max trades per day reached: 10 of 10.",
  openTrades: "Too many open trades: 3 of 3 max.",
  stakeWarn: "Stake 50.00 exceeds risk-per-trade limit 20.00 (2.00% of balance).",
  notFound: "Account not found.",
};

const profileFixture = {
  maxDailyLossPercent: "6",
  maxDailyLossAmount: "120",
  maxTradesPerDay: 10,
  maxOpenTrades: 3,
  maxConsecutiveLosses: 3,
} as unknown as RiskProfile | null;

const legacyFixture = (overrides: Partial<RiskCheckResult> = {}): RiskCheckResult => ({
  allowed: false,
  severity: "BLOCK",
  reasons: [LEGACY_REASONS.dailyLossPct],
  context: {
    dailyPL: "-60.00",
    weeklyPL: "-120.00",
    tradesToday: 4,
    openTrades: 1,
    currentLossStreak: 1,
    balance: "1000.00",
    riskPerTradeLimit: "20.00",
  },
  ...overrides,
});

describe("reasonCodeForReason — stable legacy-text mapping", () => {
  it("maps every legacy reason text to its machine code", () => {
    expect(reasonCodeForReason(LEGACY_REASONS.lockout)).toBe("ACTIVE_LOCKOUT");
    expect(reasonCodeForReason(LEGACY_REASONS.dailyLossPct)).toBe("DAILY_LOSS_LIMIT");
    expect(reasonCodeForReason(LEGACY_REASONS.dailyLossAmt)).toBe("DAILY_LOSS_AMOUNT_LIMIT");
    expect(reasonCodeForReason(LEGACY_REASONS.weeklyLoss)).toBe("WEEKLY_LOSS_LIMIT");
    expect(reasonCodeForReason(LEGACY_REASONS.profitTarget)).toBe("DAILY_PROFIT_TARGET_REACHED");
    expect(reasonCodeForReason(LEGACY_REASONS.consec)).toBe("MAX_CONSECUTIVE_LOSSES");
    expect(reasonCodeForReason(LEGACY_REASONS.maxTrades)).toBe("MAX_TRADES_PER_DAY");
    expect(reasonCodeForReason(LEGACY_REASONS.openTrades)).toBe("MAX_OPEN_TRADES");
    expect(reasonCodeForReason(LEGACY_REASONS.stakeWarn)).toBe("RISK_PER_TRADE_EXCEEDED");
    expect(reasonCodeForReason(LEGACY_REASONS.notFound)).toBe("ACCOUNT_NOT_FOUND");
  });

  it("falls back to UNCLASSIFIED_RULE for unknown texts", () => {
    expect(reasonCodeForReason("Something unexpected happened.")).toBe("UNCLASSIFIED_RULE");
  });

  it("DAILY_LOSS_AMOUNT_LIMIT is checked before DAILY_LOSS_LIMIT (prefix order)", () => {
    // "Daily loss amount limit reached…" also starts with "Daily loss " but
    // must NOT map to DAILY_LOSS_LIMIT.
    expect(reasonCodeForReason("Daily loss amount limit reached: x")).not.toBe("DAILY_LOSS_LIMIT");
  });
});

describe("recommendedActionForCodes — first BLOCK rule wins", () => {
  it("no codes → PROCEED", () => {
    expect(recommendedActionForCodes([])).toBe("PROCEED");
  });

  it("maps each code to its action", () => {
    expect(recommendedActionForCodes(["ACTIVE_LOCKOUT"])).toBe("WAIT_OVERRIDE_EXPIRY");
    expect(recommendedActionForCodes(["DAILY_LOSS_LIMIT"])).toBe("STOP_TRADING_TODAY");
    expect(recommendedActionForCodes(["WEEKLY_LOSS_LIMIT"])).toBe("STOP_TRADING_TODAY");
    expect(recommendedActionForCodes(["DAILY_PROFIT_TARGET_REACHED"])).toBe("STOP_TRADING_TODAY");
    expect(recommendedActionForCodes(["MAX_CONSECUTIVE_LOSSES"])).toBe("STOP_TRADING_TODAY");
    expect(recommendedActionForCodes(["MAX_TRADES_PER_DAY"])).toBe("STOP_TRADING_TODAY");
    expect(recommendedActionForCodes(["MAX_OPEN_TRADES"])).toBe("CLOSE_POSITIONS");
    expect(recommendedActionForCodes(["MARKET_NOT_ALLOWED"])).toBe("REVIEW_ACCOUNT");
  });

  it("WARN-only code → REDUCE_SIZE", () => {
    expect(recommendedActionForCodes(["RISK_PER_TRADE_EXCEEDED"])).toBe("REDUCE_SIZE");
  });

  it("BLOCK beats WARN regardless of array position", () => {
    expect(recommendedActionForCodes(["RISK_PER_TRADE_EXCEEDED", "MAX_OPEN_TRADES"])).toBe(
      "CLOSE_POSITIONS",
    );
    expect(recommendedActionForCodes(["MAX_OPEN_TRADES", "RISK_PER_TRADE_EXCEEDED"])).toBe(
      "CLOSE_POSITIONS",
    );
  });
});

describe("toTradeRiskDecision — legacy → V2 mapping", () => {
  it("BLOCK legacy result maps to a contract-valid BLOCK decision", () => {
    const decision = toTradeRiskDecision(legacyFixture(), {
      currency: "USD",
      profile: profileFixture,
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.severity).toBe("BLOCK");
    expect(decision.reasonCodes).toEqual(["DAILY_LOSS_LIMIT"]);
    expect(decision.violatedRules[0].message).toBe(LEGACY_REASONS.dailyLossPct);
    expect(decision.warnings).toEqual([]);
    expect(decision.recommendedAction).toBe("STOP_TRADING_TODAY");
    expect(decision.evaluatedAt).toBe("2026-01-01T00:00:00.000Z");
    // Schema validation runs inside the mapper — explicit re-check:
    expect(() => tradeRiskDecisionSchema.parse(decision)).not.toThrow();
  });

  it("WARN legacy result lands in warnings with REDUCE_SIZE", () => {
    const warn: RiskCheckResult = {
      allowed: true,
      severity: "WARN",
      reasons: [LEGACY_REASONS.stakeWarn],
      context: {
        dailyPL: "0",
        weeklyPL: "0",
        tradesToday: 1,
        openTrades: 0,
        currentLossStreak: 0,
        balance: "1000.00",
        riskPerTradeLimit: "20.00",
      },
    };
    const decision = toTradeRiskDecision(warn, {
      currency: "USD",
      profile: profileFixture,
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(decision.allowed).toBe(true);
    expect(decision.severity).toBe("WARN");
    expect(decision.reasonCodes).toEqual(["RISK_PER_TRADE_EXCEEDED"]);
    expect(decision.violatedRules[0].severity).toBe("WARN");
    expect(decision.warnings).toHaveLength(1);
    expect(decision.recommendedAction).toBe("REDUCE_SIZE");
  });

  it("clean legacy result → OK decision with PROCEED", () => {
    const clean: RiskCheckResult = {
      allowed: true,
      severity: "OK",
      reasons: [],
      context: {
        dailyPL: "0",
        weeklyPL: "0",
        tradesToday: 0,
        openTrades: 0,
        currentLossStreak: 0,
        balance: "1000.00",
        riskPerTradeLimit: "20.00",
      },
    };
    const decision = toTradeRiskDecision(clean, {
      currency: "USD",
      profile: profileFixture,
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(decision.reasonCodes).toEqual([]);
    expect(decision.recommendedAction).toBe("PROCEED");
  });

  it("computes remaining risk budget from the profile (binding = smaller cap)", () => {
    // dailyPL -60; pct cap = 1000×6% = 60 → remaining 0; amt cap 120 → remaining 60.
    // Binding = MIN = 0.
    const decision = toTradeRiskDecision(legacyFixture(), {
      currency: "USD",
      profile: profileFixture,
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(decision.remainingRiskBudget).toEqual({
      currency: "USD",
      dailyLossRemaining: "0.00",
      tradesRemaining: 6, // 10 − 4
      openSlotsRemaining: 2, // 3 − 1
      lossStreakRemaining: 2, // 3 − 1
      riskPerTradeLimit: "20.00",
    });
  });

  it("multiple legacy reasons → multiple codes in rule priority order", () => {
    const multi = legacyFixture({
      reasons: [LEGACY_REASONS.lockout, LEGACY_REASONS.dailyLossPct, LEGACY_REASONS.stakeWarn],
    });
    const decision = toTradeRiskDecision(multi, {
      currency: "USD",
      profile: profileFixture,
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(decision.reasonCodes).toEqual([
      "ACTIVE_LOCKOUT",
      "DAILY_LOSS_LIMIT",
      "RISK_PER_TRADE_EXCEEDED",
    ]);
    // First BLOCK rule (lockout) drives the recommendation.
    expect(decision.recommendedAction).toBe("WAIT_OVERRIDE_EXPIRY");
  });
});

describe("tradeRiskDecisionSchema — validated responses", () => {
  it("rejects unknown reason codes", () => {
    const bad = {
      allowed: false,
      severity: "BLOCK",
      reasonCodes: ["NOT_A_REAL_CODE"],
      warnings: [],
      violatedRules: [],
      recommendedAction: "PROCEED",
      remainingRiskBudget: {
        currency: null,
        dailyLossRemaining: null,
        tradesRemaining: null,
        openSlotsRemaining: null,
        lossStreakRemaining: null,
        riskPerTradeLimit: null,
      },
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(tradeRiskDecisionSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an unknown recommended action", () => {
    const base: TradeRiskDecision = toTradeRiskDecision(legacyFixture(), {
      currency: "USD",
      profile: profileFixture,
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(tradeRiskDecisionSchema.safeParse({ ...base, recommendedAction: "YOLO" }).success).toBe(
      false,
    );
  });
});

// ─── DB-backed engine test (skipped without DATABASE_URL, e.g. in CI) ────────

const needsDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!needsDb)("evaluateTradeRisk — wraps legacy evaluateRisk (DB)", () => {
  vi.mock("next-auth", () => ({
    getServerSession: vi.fn(async () => ({ user: { id: holder.userId } })),
  }));
  vi.mock("next/navigation", () => ({
    redirect: (url: string) => {
      throw new Error(`NEXT_REDIRECT:${url}`);
    },
  }));

  const holder: { userId: string } = { userId: "" };
  let client: import("@prisma/client").PrismaClient;
  let engine: typeof import("@/server/lib/risk/engine");
  let legacy: typeof import("@/server/lib/risk-check");

  beforeAll(async () => {
    const { PrismaClient } = await import("@prisma/client");
    client = new PrismaClient();
    engine = await import("@/server/lib/risk/engine");
    legacy = await import("@/server/lib/risk-check");
    // Isolate: wipe + seed one user/account/profile.
    await client.user.deleteMany({});
    const user = await client.user.create({
      data: {
        email: "risk-v2@test.local",
        name: "risk-v2",
        passwordHash: "x",
        emailVerified: new Date(),
        isOnboarded: true,
      },
    });
    holder.userId = user.id;
    await client.tradingAccount.create({
      data: {
        userId: user.id,
        name: "BinaryAcc",
        broker: "Test",
        currency: "USD",
        type: "DEMO",
        startingBalance: "1000",
        currentBalance: "1000",
        market: null,
      },
    });
  });

  it("matches the legacy engine exactly: clean state → PROCEED, oversized stake → REDUCE_SIZE", async () => {
    const account = await client.tradingAccount.findFirstOrThrow({
      where: { userId: holder.userId },
    });
    // Clean: stake 10 ≤ limit (2% of 1000 = 20) → OK/PROCEED.
    const clean = await engine.evaluateTradeRisk({
      userId: holder.userId,
      tradingAccountId: account.id,
      market: "BINARY_OPTIONS" as const,
      stake: 10,
      direction: "CALL" as const,
    });
    const v1clean = await legacy.evaluateRisk({
      userId: holder.userId,
      tradingAccountId: account.id,
      stake: 10,
      direction: "CALL",
    });
    if (!clean.ok) throw new Error("engine returned ok:false");
    expect(clean.decision.allowed).toBe(v1clean.allowed);
    expect(clean.decision.severity).toBe(v1clean.severity);
    expect(clean.decision.severity).toBe("OK");
    expect(clean.decision.recommendedAction).toBe("PROCEED");
    expect(clean.decision.evaluatedAt).toBeTruthy();

    // Oversized: stake 50 > limit 20 → legacy WARN, V2 maps to REDUCE_SIZE.
    const warn = await engine.evaluateTradeRisk({
      userId: holder.userId,
      tradingAccountId: account.id,
      market: "BINARY_OPTIONS" as const,
      stake: 50,
      direction: "CALL" as const,
    });
    const v1warn = await legacy.evaluateRisk({
      userId: holder.userId,
      tradingAccountId: account.id,
      stake: 50,
      direction: "CALL",
    });
    if (!warn.ok) throw new Error("engine returned ok:false");
    expect(warn.decision.allowed).toBe(v1warn.allowed);
    expect(warn.decision.allowed).toBe(true);
    expect(warn.decision.severity).toBe("WARN");
    expect(warn.decision.reasonCodes).toEqual(["RISK_PER_TRADE_EXCEEDED"]);
    expect(warn.decision.recommendedAction).toBe("REDUCE_SIZE");
  });
});
