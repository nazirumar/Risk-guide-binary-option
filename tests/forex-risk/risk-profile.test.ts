/**
 * Phase 4 — Risk profile configuration tests (§4).
 * Boundaries: null = disabled; invalid thresholds rejected; streak
 * adjustment is a REDUCTION only (never escalation).
 */
import { describe, it, expect } from "vitest";
import {
  CONSERVATIVE_STARTER_PROFILE,
  emptyForexRiskProfile,
  effectivePerTradeBudget,
  parseForexRiskProfile,
  resolveRuleAction,
} from "@/lib/forex-risk";

describe("forex risk profile configuration", () => {
  it("empty profile disables every rule (no hidden defaults)", () => {
    const p = emptyForexRiskProfile();
    expect(p.maxRiskPerTradePercent).toBeNull();
    expect(p.maxDailyLossPercent).toBeNull();
    expect(p.maxTotalOpenRiskPercent).toBeNull();
    expect(p.maxDrawdownPercent).toBeNull();
    expect(p.ruleOverrides).toEqual({});
  });

  it("conservative starter profile is complete and clearly example-scoped", () => {
    expect(CONSERVATIVE_STARTER_PROFILE.maxRiskPerTradePercent).toBe(1);
    expect(CONSERVATIVE_STARTER_PROFILE.requireStopLoss).toBe(true);
    expect(CONSERVATIVE_STARTER_PROFILE.maxDailyLossPercent).toBe(3);
    expect(CONSERVATIVE_STARTER_PROFILE.lossStreakRiskReductionPercent).toBe(50);
  });

  it("parses string inputs from forms and normalizes blanks to null", () => {
    const p = parseForexRiskProfile({
      maxRiskPerTradePercent: "1.5",
      maxDailyLossAmount: "",
      maxTradesPerDay: "10",
      requireStopLoss: false,
      ruleOverrides: { DAILY_LOSS_LIMIT: { action: "WARN" } },
    });
    expect(p.maxRiskPerTradePercent).toBe(1.5);
    expect(p.maxDailyLossAmount).toBeNull();
    expect(p.maxTradesPerDay).toBe(10);
    expect(p.requireStopLoss).toBe(false);
    expect(p.ruleOverrides.DAILY_LOSS_LIMIT?.action).toBe("WARN");
  });

  it("rejects out-of-range thresholds (percent > 100, negative money, fractional counts)", () => {
    expect(() => parseForexRiskProfile({ maxRiskPerTradePercent: 101 })).toThrow();
    expect(() => parseForexRiskProfile({ maxDailyLossAmount: -5 })).toThrow();
    expect(() => parseForexRiskProfile({ maxTradesPerDay: 2.5 })).toThrow();
    expect(() => parseForexRiskProfile({ correlationThreshold: 1.5 })).toThrow();
  });

  it("rule overrides change enabled/action per rule", () => {
    const p = parseForexRiskProfile({
      ruleOverrides: {
        MAX_TRADES_PER_DAY: { enabled: false },
        DAILY_LOSS_LIMIT: { action: "WARN" },
      },
    });
    expect(resolveRuleAction(p, "MAX_TRADES_PER_DAY").enabled).toBe(false);
    expect(resolveRuleAction(p, "DAILY_LOSS_LIMIT").action).toBe("WARN");
    expect(resolveRuleAction(p, "TRADE_RISK_EXCEEDS_LIMIT")).toEqual({
      enabled: true,
      action: "BLOCK",
    });
  });
});

describe("effective per-trade budget", () => {
  it("binds to the tighter of percent and fixed cap", () => {
    const p = parseForexRiskProfile({ maxRiskPerTradePercent: 2, maxFixedCashRisk: 50 });
    // 2% of 10000 = 200 vs fixed 50 → 50
    expect(effectivePerTradeBudget(p, 10_000, false).amount).toBe(50);
    // 2% of 2000 = 40 → 40
    expect(effectivePerTradeBudget(p, 2_000, false).amount).toBe(40);
  });

  it("streak reduction lowers the budget — NEVER raises it (no martingale)", () => {
    const p = parseForexRiskProfile({
      maxRiskPerTradePercent: 2,
      lossStreakRiskReductionPercent: 50,
    });
    const normal = effectivePerTradeBudget(p, 10_000, false);
    const reduced = effectivePerTradeBudget(p, 10_000, true);
    expect(normal.amount).toBe(200);
    expect(reduced.amount).toBe(100);
    expect(reduced.amount).toBeLessThan(normal.amount!);
  });

  it("returns null when no per-trade rule is configured", () => {
    const p = emptyForexRiskProfile();
    expect(effectivePerTradeBudget(p, 10_000, false).amount).toBeNull();
  });
});
