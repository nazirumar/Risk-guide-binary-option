/**
 * Phase 7 — Planner workspace calculator tests (spec §4/§9/§17).
 *
 * Expected values computed INDEPENDENTLY (hand-checked against the Phase 3
 * engine formulas): EURUSD contract 100000, pip 0.0001 → pip value 10 USD/lot
 * when account = USD (quote currency, direct path).
 */
import { describe, it, expect } from "vitest";
import { calculatePlannerBundle, riskDistancePips } from "@/lib/forex-planner";
import { resolveInstrumentSpec } from "@/lib/forex";
import { testRateProvider, RATE_OPTIONS, TEST_NOW } from "./helpers";

const rateProvider = testRateProvider();

function spec(symbol = "EURUSD") {
  const resolved = resolveInstrumentSpec({ symbol });
  if (!resolved.ok) throw new Error("spec resolution failed");
  return resolved.spec;
}

const BASE = {
  spec: spec(),
  direction: "BUY" as const,
  entryPrice: "1.08500",
  stopLossPrice: "1.08200", // 30 pips
  riskBasis: "EQUITY" as const,
  basisValue: "10000",
  riskPercentage: "1",
  accountCurrency: "USD",
  rateProvider,
  rateOptions: RATE_OPTIONS,
  leverage: 100,
};

describe("planner calc bundle — sizing (§4)", () => {
  it("computes SL distance, pip value, normalized lots and actual risk", () => {
    const r = calculatePlannerBundle(BASE);
    expect(r.ok).toBe(true);
    expect(r.forexDirection).toBe("LONG");
    expect(r.stopLossDistancePips!.toFixed(2)).toBe("30.00");
    expect(r.pipValuePerLot!.toFixed(4)).toBe("10.0000");
    expect(r.riskMode).toBe("PERCENT");
    expect(r.intendedRisk!.toFixed(2)).toBe("100.00");
    // 100 / (30 × 10) = 0.3333… → floor to the 0.01 grid
    expect(r.normalizedLots!.toFixed(2)).toBe("0.33");
    expect(r.estimatedActualRisk!.toFixed(2)).toBe("99.00");
    expect(r.estimatedActualRiskPercent!.toFixed(3)).toBe("0.990");
    expect(r.remainingRiskBudget!.toFixed(2)).toBe("1.00");
  });

  it("maps SELL to SHORT", () => {
    const r = calculatePlannerBundle({
      ...BASE,
      direction: "SELL",
      entryPrice: "1.08500",
      stopLossPrice: "1.08800",
    });
    expect(r.forexDirection).toBe("SHORT");
    expect(r.stopLossDistancePips!.toFixed(2)).toBe("30.00");
  });

  it("explicit volume floors onto the broker grid and prices the real risk", () => {
    const r = calculatePlannerBundle({ ...BASE, volumeLots: "0.52", riskPercentage: null });
    expect(r.ok).toBe(true);
    expect(r.plannedVolumeUsed!.toFixed(2)).toBe("0.52");
    // 0.52 × 30 pips × 10 USD = 156
    expect(r.estimatedActualRisk!.toFixed(2)).toBe("156.00");
    expect(r.estimatedActualRiskPercent!.toFixed(3)).toBe("1.560");
  });

  it("fixed cash risk mode sizes from the cash budget", () => {
    const r = calculatePlannerBundle({ ...BASE, riskPercentage: null, fixedCashRisk: "60" });
    expect(r.riskMode).toBe("FIXED");
    expect(r.intendedRisk!.toFixed(2)).toBe("60.00");
    // 60 / 300 = 0.2 → 0.20 lots → risk 60
    expect(r.normalizedLots!.toFixed(2)).toBe("0.20");
    expect(r.estimatedActualRisk!.toFixed(2)).toBe("60.00");
  });

  it("rejects ambiguous risk modes and invalid prices with errors, not throws", () => {
    const r1 = calculatePlannerBundle({ ...BASE, riskPercentage: "1", fixedCashRisk: "50" });
    expect(r1.ok).toBe(false);
    expect(r1.errors.some((e) => e.code === "AMBIGUOUS_RISK_MODE")).toBe(true);
    const r2 = calculatePlannerBundle({ ...BASE, entryPrice: "0" });
    expect(r2.errors.some((e) => e.code === "INVALID_ENTRY")).toBe(true);
    const r3 = calculatePlannerBundle({ ...BASE, stopLossPrice: "1.08500" });
    expect(r3.errors.length).toBeGreaterThan(0); // SL equals entry
  });

  it("surfaces conversion provenance in the assumptions (§4 disclosure)", () => {
    const r = calculatePlannerBundle(BASE);
    expect(r.conversionPath.length).toBeGreaterThan(0);
    expect(r.assumptions.join(" ")).toContain("Pip value via path");
  });
});

describe("planner calc bundle — margin + notional (§4)", () => {
  it("estimates margin at the account leverage and reports quote notional", () => {
    const r = calculatePlannerBundle(BASE);
    // notional = 0.33 × 100000 × 1.085 = 35805 USD (quote = account)
    expect(r.notionalExposureQuote!.toFixed(2)).toBe("35805.00");
    expect(r.marginEstimate!.toFixed(2)).toBe("358.05");
    expect(r.marginApproximate).toBe(true);
  });

  it("discloses when no leverage is available", () => {
    const r = calculatePlannerBundle({ ...BASE, leverage: null });
    expect(r.marginEstimate).toBeNull();
    expect(r.assumptions.join(" ")).toMatch(/Margin unavailable/);
  });
});

describe("planner calc bundle — targets + blended R:R (§9)", () => {
  it("computes per-target distance, R:R and theoretical reward", () => {
    const r = calculatePlannerBundle({
      ...BASE,
      targets: [{ level: 1, price: "1.08900", partialPercent: "50" }],
    });
    const t1 = r.targets[0];
    expect(t1.valid).toBe(true);
    expect(t1.distancePips!.toFixed(1)).toBe("40.0");
    expect(t1.rrRatio!.toFixed(3)).toBe("1.333");
    expect(t1.rewardAccount!.toFixed(2)).toBe("132.00"); // 40 pips × 10 × 0.33
    expect(r.blendBasis).toBe("SINGLE_TARGET");
    expect(r.blendedRR!.toFixed(3)).toBe("1.333");
  });

  it("blends multiple targets with planned shares (§9 — one position, partial exits)", () => {
    const r = calculatePlannerBundle({
      ...BASE,
      targets: [
        { level: 1, price: "1.08900", partialPercent: "25" }, // RR 1.3333
        { level: 2, price: "1.09300", partialPercent: "50" }, // RR 2.6667
      ],
    });
    expect(r.blendBasis).toBe("PLANNED_SHARES");
    // (0.25×1.3333 + 0.5×2.6667) / 0.75 = 2.2222
    expect(r.blendedRR!.toFixed(3)).toBe("2.222");
    // Remaining 25% share disclosed
    expect(r.assumptions.join(" ")).toMatch(/sum to 75\.0%/);
  });

  it("assumes an EQUAL split when shares are missing (disclosed)", () => {
    const r = calculatePlannerBundle({
      ...BASE,
      targets: [
        { level: 1, price: "1.08900" },
        { level: 2, price: "1.09300" },
      ],
    });
    expect(r.blendBasis).toBe("EQUAL_SPLIT");
    expect(r.blendedRR!.toFixed(3)).toBe("2.000");
    expect(r.assumptions.join(" ")).toMatch(/EQUAL split/);
  });

  it("rejects take-profits on the wrong side of entry (direction-aware)", () => {
    const r = calculatePlannerBundle({
      ...BASE,
      targets: [{ level: 1, price: "1.08000" }], // BELOW entry on a BUY
    });
    expect(r.targets[0].valid).toBe(false);
    expect(r.targets[0].error).toBeTruthy();
  });
});

describe("riskDistancePips helper", () => {
  it("returns the pip distance for valid prices and null otherwise", () => {
    expect(riskDistancePips("1.08500", "1.08200", spec())!.toFixed(2)).toBe("30.00");
    expect(riskDistancePips("abc", "1.08200", spec())).toBeNull();
  });
});
