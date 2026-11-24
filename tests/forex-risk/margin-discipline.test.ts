/**
 * Phase 4 — Margin protection + discipline tests (§11/§12 + §17 matrix).
 * Margin fixtures: EURUSD 1 lot @1.0850 @1:100 → 1085 USD margin.
 */
import { describe, it, expect } from "vitest";
import { resolveInstrumentSpec, findDefaultSpec } from "@/lib/forex";
import {
  evaluateMarginProtection,
  type MarginPositionInput,
} from "@/lib/forex-risk/margin-protection";
import { evaluateDiscipline, type ClosedTradeInput } from "@/lib/forex-risk/discipline";
import { parseForexRiskProfile } from "@/lib/forex-risk/risk-profile";
import { RATE_OPTIONS, testRateProvider } from "../forex/helpers";

function spec(symbol = "EURUSD") {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

const pos = (overrides: Partial<MarginPositionInput> = {}): MarginPositionInput => ({
  tradeId: "p1",
  symbol: "EURUSD",
  spec: spec(),
  direction: "LONG",
  volumeLots: 1,
  price: "1.08500",
  ...overrides,
});

const baseInput = {
  accountLeverage: 100,
  equity: 10_000,
  accountCurrency: "USD",
  rateProvider: testRateProvider(),
  rateOptions: RATE_OPTIONS,
  positions: [pos()] as MarginPositionInput[],
  proposal: null,
  profile: parseForexRiskProfile({ maxMarginUtilizationPercent: 50, minFreeMargin: null }),
};

describe("margin protection", () => {
  it("normal usage: 1 lot → used 1085, utilization 10.85%, free 8915", () => {
    const r = evaluateMarginProtection(baseInput);
    expect(r.usedMargin).toBeCloseTo(1085, 2);
    expect(r.marginUtilizationPercent).toBeCloseTo(10.85, 4);
    expect(r.freeMargin).toBeCloseTo(8915, 2);
    expect(r.evaluations.every((e) => !e.fired)).toBe(true);
    expect(r.assumptions.join(" ")).toContain("APPROXIMATE");
  });

  it("high utilization → MARGIN_INSUFFICIENT fires at/above the limit", () => {
    // 9 lots → 9765 margin → 97.65% utilization ≥ 50%
    const r = evaluateMarginProtection({ ...baseInput, positions: [pos({ volumeLots: 9 })] });
    expect(r.marginUtilizationPercent).toBeCloseTo(97.65, 2);
    expect(r.evaluations.some((e) => e.code === "MARGIN_INSUFFICIENT" && e.fired)).toBe(true);
  });

  it("warning threshold fires within 20% below the limit (approximate label kept)", () => {
    // 4.5 lots → 4882.5 → 48.8% ≥ 80% of 50% limit
    const r = evaluateMarginProtection({ ...baseInput, positions: [pos({ volumeLots: 4.5 })] });
    expect(r.marginUtilizationPercent).toBeCloseTo(48.825, 3);
    expect(r.evaluations.some((e) => e.code === "MARGIN_UTILIZATION_WARNING" && e.fired)).toBe(
      true,
    );
    expect(r.assumptions.join(" ")).toContain("flat-rate");
  });

  it("min free margin rule fires independently", () => {
    const profile = parseForexRiskProfile({
      minFreeMargin: 9500,
      maxMarginUtilizationPercent: null,
    });
    const r = evaluateMarginProtection({
      ...baseInput,
      profile,
      positions: [pos({ volumeLots: 1 })],
    });
    expect(r.freeMargin).toBeCloseTo(8915, 2);
    expect(r.evaluations.some((e) => e.code === "MARGIN_INSUFFICIENT" && e.fired)).toBe(true);
  });

  it("proposal that exhausts free margin is BLOCKED with the math disclosed", () => {
    const r = evaluateMarginProtection({
      ...baseInput,
      positions: [pos({ tradeId: "open1", volumeLots: 8 })], // 8680 used → free 1320
      proposal: {
        symbol: "EURUSD",
        spec: spec(),
        direction: "LONG",
        volumeLots: 2,
        price: "1.08500",
      }, // needs 2170
    });
    expect(r.proposalMargin).toBeCloseTo(2170, 2);
    expect(r.proposalFreeMarginAfter).toBeCloseTo(-850, 2);
    const v = r.evaluations.find(
      (e) =>
        e.code === "MARGIN_INSUFFICIENT" &&
        (e.message ?? "").includes("proves insufficient margin"),
    );
    expect(v?.fired).toBe(true);
    expect(v?.details?.proposalMargin).toBe("2170.00");
  });

  it("missing leverage AND spec rate → MARGIN_DATA_UNAVAILABLE (explicit uncertainty)", () => {
    const s = spec("EURUSD");
    const noRate = { ...s, marginRatePct: null, maxLeverage: null };
    const r = evaluateMarginProtection({
      ...baseInput,
      accountLeverage: null,
      positions: [pos({ tradeId: "u1", spec: noRate })],
    });
    expect(r.usedMargin).toBeNull();
    expect(r.marginUtilizationPercent).toBeNull();
    expect(r.unestimatedTradeIds).toEqual(["u1"]);
    expect(r.uncertainties.join(" ")).toContain("UNDERSTATES");
    expect(r.assumptions.join(" ")).toContain("could not be estimated");
  });

  it("conversion unavailable → native margin preserved, account valuation uncertain", () => {
    const r = evaluateMarginProtection({
      ...baseInput,
      accountCurrency: "BRL",
      positions: [pos({ tradeId: "c1" })],
    });
    expect(r.usedMargin).toBeNull();
    expect(r.unestimatedTradeIds).toEqual(["c1"]);
    expect(r.assumptions.join(" ")).toContain("1085");
  });
});

describe("discipline controls", () => {
  const NOW = new Date("2026-11-24T12:00:00.000Z");
  const trades = (...pnl: number[]): ClosedTradeInput[] =>
    pnl.map((p, i) => ({
      tradeId: `t${i}`,
      profitLoss: p,
      closedAt: new Date(NOW.getTime() - (pnl.length - i) * 3600_000),
      followedPlan: true,
    }));

  it("trailing consecutive-loss streak counts only trailing losses", () => {
    const p = parseForexRiskProfile({ maxConsecutiveLosses: 3 });
    const r1 = evaluateDiscipline({
      closedTrades: trades(-10, -20, 30),
      tradesToday: 0,
      lastViolationAt: null,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(r1.consecutiveLosses).toBe(0); // a win broke the streak
    const r2 = evaluateDiscipline({
      closedTrades: trades(-10, 20, -5, -8, -3),
      tradesToday: 0,
      lastViolationAt: null,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(r2.consecutiveLosses).toBe(3);
    expect(r2.streakActive).toBe(true);
    expect(r2.evaluations.some((e) => e.code === "MAX_CONSECUTIVE_LOSSES" && e.fired)).toBe(true);
  });

  it("a tie (P&L 0) breaks the losing streak (not a loss)", () => {
    const p = parseForexRiskProfile({ maxConsecutiveLosses: 2 });
    const r = evaluateDiscipline({
      closedTrades: trades(-10, 0, -10),
      tradesToday: 0,
      lastViolationAt: null,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(r.consecutiveLosses).toBe(1);
  });

  it("loss-streak reduction is announced as REDUCTION ONLY", () => {
    const p = parseForexRiskProfile({
      maxConsecutiveLosses: 2,
      lossStreakRiskReductionPercent: 50,
    });
    const r = evaluateDiscipline({
      closedTrades: trades(-10, -20),
      tradesToday: 0,
      lastViolationAt: null,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    const ls = r.evaluations.find((e) => e.code === "LOSS_STREAK");
    expect(ls?.fired).toBe(true);
    expect(ls?.message).toContain("reduced by 50%");
    expect(ls?.message).toContain("never increased");
  });

  it("trade frequency fires at the daily cap", () => {
    const p = parseForexRiskProfile({ maxTradesPerDay: 5 });
    const r = evaluateDiscipline({
      closedTrades: [],
      tradesToday: 5,
      lastViolationAt: null,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(r.evaluations.some((e) => e.code === "MAX_TRADES_PER_DAY" && e.fired)).toBe(true);
    const r2 = evaluateDiscipline({
      closedTrades: [],
      tradesToday: 4,
      lastViolationAt: null,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(r2.evaluations.some((e) => e.code === "MAX_TRADES_PER_DAY")).toBe(false);
  });

  it("cooldown blocks inside the window and expires after it", () => {
    const p = parseForexRiskProfile({ cooldownMinutes: 15 });
    const violationAt = new Date(NOW.getTime() - 5 * 60_000); // 5 min ago
    const active = evaluateDiscipline({
      closedTrades: [],
      tradesToday: 0,
      lastViolationAt: violationAt,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(active.evaluations.some((e) => e.code === "COOLDOWN_ACTIVE" && e.fired)).toBe(true);
    expect(active.cooldownUntil?.toISOString()).toBe(
      new Date(violationAt.getTime() + 15 * 60_000).toISOString(),
    );

    const expired = evaluateDiscipline({
      closedTrades: [],
      tradesToday: 0,
      lastViolationAt: new Date(NOW.getTime() - 30 * 60_000),
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(expired.evaluations.some((e) => e.code === "COOLDOWN_ACTIVE")).toBe(false);
  });

  it("lockout blocks until expiry", () => {
    const p = parseForexRiskProfile({});
    const until = new Date(NOW.getTime() + 60 * 60_000);
    const r = evaluateDiscipline({
      closedTrades: [],
      tradesToday: 0,
      lastViolationAt: null,
      lockoutUntil: until,
      now: NOW,
      profile: p,
    });
    expect(r.evaluations.some((e) => e.code === "ACTIVE_LOCKOUT" && e.fired)).toBe(true);
    const expired = evaluateDiscipline({
      closedTrades: [],
      tradesToday: 0,
      lastViolationAt: null,
      lockoutUntil: new Date(NOW.getTime() - 1000),
      now: NOW,
      profile: p,
    });
    expect(expired.evaluations.some((e) => e.code === "ACTIVE_LOCKOUT")).toBe(false);
  });

  it("trade QUALITY tracked separately from OUTCOME", () => {
    const p = parseForexRiskProfile({});
    const mixed: ClosedTradeInput[] = [
      { tradeId: "q1", profitLoss: 100, closedAt: NOW, followedPlan: false }, // profitable but broke the plan
      { tradeId: "q2", profitLoss: -50, closedAt: NOW, followedPlan: true }, // losing but properly executed
    ];
    const r = evaluateDiscipline({
      closedTrades: mixed,
      tradesToday: 2,
      lastViolationAt: null,
      lockoutUntil: null,
      now: NOW,
      profile: p,
    });
    expect(r.assumptions.join(" ")).toContain("QUALITY");
    expect(r.consecutiveLosses).toBe(1); // outcome tracking unaffected
  });
});
