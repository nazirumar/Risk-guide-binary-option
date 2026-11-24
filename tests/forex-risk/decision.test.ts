/**
 * Phase 4 — Decision aggregation tests (§3).
 * Critical property: a warning never silently becomes an approval and a
 * blocked trade is never presented as approved.
 */
import { describe, it, expect } from "vitest";
import {
  aggregateDecision,
  finalizeForexDecision,
  hardBlock,
  type RuleEvaluation,
} from "@/lib/forex-risk";
import type { ForexRemainingRiskBudget } from "@/lib/forex-risk";

const budget: ForexRemainingRiskBudget = {
  currency: "USD",
  dailyLossRemaining: 100,
  perTradeRiskRemaining: 10,
  openRiskRemaining: null,
  drawdownRemainingPercent: null,
  openPositionSlotsRemaining: 3,
  tradesRemainingToday: 5,
  marginUtilizationPercent: 12.5,
};

const args = {
  evaluationId: "eval-1",
  accountId: "acc-1",
  currency: "USD",
  evaluatedAt: "2026-11-24T12:00:00.000Z",
  budget,
};

function evalOf(
  code: RuleEvaluation["code"],
  action: "WARN" | "BLOCK",
  fired = true,
): RuleEvaluation {
  return { code, action, fired, message: `${code} fired`, details: { value: "1" } };
}

describe("decision aggregation", () => {
  it("nothing fired → ALLOW / INFO / OK legacy severity", () => {
    const d = aggregateDecision([evalOf("TRADE_RISK_EXCEEDS_LIMIT", "BLOCK", false)], args);
    expect(d.outcome).toBe("ALLOW");
    expect(d.severity).toBe("INFO");
    expect(d.allowed).toBe(true);
    expect(d.legacySeverity).toBe("OK");
    expect(d.recommendedAction).toBe("PROCEED");
    expect(d.market).toBe("FOREX");
    expect(d.evaluationId).toBe("eval-1");
    expect(d.accountId).toBe("acc-1");
  });

  it("WARN-only → ALLOW_WITH_WARNING (still an approval, visibly warned)", () => {
    const d = aggregateDecision(
      [evalOf("CURRENCY_CONCENTRATION", "WARN"), evalOf("MARGIN_UTILIZATION_WARNING", "WARN")],
      args,
    );
    expect(d.allowed).toBe(true);
    expect(d.outcome).toBe("ALLOW_WITH_WARNING");
    expect(d.legacySeverity).toBe("WARN");
    expect(d.warnings.length).toBe(2);
    expect(d.violatedRules.every((v) => v.action === "WARN")).toBe(true);
  });

  it("BLOCK rule → BLOCK, never presented as approved", () => {
    const d = aggregateDecision(
      [
        evalOf("TRADE_RISK_EXCEEDS_LIMIT", "BLOCK", true),
        evalOf("CURRENCY_CONCENTRATION", "WARN", true),
      ],
      args,
    );
    expect(d.allowed).toBe(false);
    expect(d.outcome).toBe("BLOCK");
    expect(d.legacySeverity).toBe("BLOCK");
    expect(d.severity).toBe("HIGH"); // severity of the BLOCK action
    expect(d.recommendedAction).toBe("REDUCE_SIZE");
    // The WARN does NOT soften the outcome:
    expect(d.warnings.length).toBe(1);
    expect(
      d.violatedRules.some((v) => v.action === "BLOCK" && v.code === "TRADE_RISK_EXCEEDS_LIMIT"),
    ).toBe(true);
  });

  it("worst severity wins across multiple fired rules", () => {
    const d = aggregateDecision(
      [
        { code: "DAILY_LOSS_LIMIT", action: "BLOCK", fired: true, message: "x" },
        { code: "MAX_DRAWDOWN_LIMIT", action: "BLOCK", fired: true, message: "y" },
      ],
      args,
    );
    expect(d.outcome).toBe("BLOCK");
    expect(d.reasonCodes).toEqual(["DAILY_LOSS_LIMIT", "MAX_DRAWDOWN_LIMIT"]);
  });

  it("result validates against the decision schema (evaluatedAt/evaluationId/market)", () => {
    const d = aggregateDecision([evalOf("TRADE_RISK_MISSING_STOP_LOSS", "WARN")], args);
    const parsed = finalizeForexDecision(d);
    expect(parsed.evaluationId).toBe("eval-1");
    expect(parsed.remainingRiskBudget.perTradeRiskRemaining).toBe(10);
    expect(parsed.remainingRiskBudget.marginUtilizationPercent).toBe(12.5);
  });

  it("disabled rules (fired=false) never appear", () => {
    const d = aggregateDecision([evalOf("TRADE_SIZE_LIMIT", "BLOCK", false)], args);
    expect(d.reasonCodes).toEqual([]);
    expect(d.outcome).toBe("ALLOW");
  });

  it("hardBlock produces a CRITICAL BLOCK with the failing value disclosed", () => {
    const d = hardBlock("TRADE_RISK_INVALID", "Invalid entry price", {
      ...args,
      details: { entryPrice: "-1" },
    });
    expect(d.allowed).toBe(false);
    expect(d.severity).toBe("CRITICAL");
    expect(d.violatedRules[0].details?.entryPrice).toBe("-1");
    expect(finalizeForexDecision(d).outcome).toBe("BLOCK");
  });
});
