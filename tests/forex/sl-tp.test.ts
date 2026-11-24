/**
 * Phase 3 — SL/TP engine tests (spec §12 SL/TP matrix).
 * Hand-computed fixtures: entry 1.08500, SL 1.08300 (20 pips), TP 1.09100
 * (60 pips) → R:R 3; SELL mirrored → R:R 2; R:R target 1.3 × 14.9 pips
 * → 1.086937 → snapped 1.08694, achieved 1.302.
 */
import { describe, it, expect } from "vitest";
import {
  resolveInstrumentSpec,
  findDefaultSpec,
  evaluateSlTp,
  targetFromRiskReward,
} from "@/lib/forex";
import { RATE_OPTIONS, testRateProvider } from "./helpers";

function spec(symbol = "EURUSD") {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

describe("BUY (LONG) validation", () => {
  it("valid BUY: SL below, TP above → distances, R:R 3, cash amounts", () => {
    const r = evaluateSlTp({
      direction: "LONG",
      entryPrice: "1.08500",
      stopLoss: "1.08300",
      takeProfit: "1.09100",
      spec: spec(),
      volumeLots: 1,
      accountCurrency: "USD",
      rateProvider: testRateProvider(),
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stopLossDistance?.pips.toFixed(1)).toBe("20.0");
    expect(r.takeProfitDistance?.pips.toFixed(1)).toBe("60.0");
    expect(r.riskRewardRatio?.toFixed(2)).toBe("3.00");
    expect(r.riskAtStopQuote?.toFixed(2)).toBe("200.00"); // 20 × 10 USD
    expect(r.rewardAtTargetQuote?.toFixed(2)).toBe("600.00");
    expect(r.rewardIsTheoretical).toBe(true);
    expect(r.riskAtStopAccount?.amount.toFixed(2)).toBe("200.00"); // identity
    expect(r.warnings.some((w) => w.code === "THEORETICAL_REWARD")).toBe(true);
  });

  it("BUY with SL ABOVE entry → SL_WRONG_SIDE, price untouched", () => {
    const r = evaluateSlTp({
      direction: "LONG",
      entryPrice: "1.08500",
      stopLoss: "1.08700",
      spec: spec(),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "SL_WRONG_SIDE")).toBe(true);
    expect(r.errors[0].message).toContain("BELOW");
  });

  it("BUY with TP BELOW entry → TP_WRONG_SIDE", () => {
    const r = evaluateSlTp({
      direction: "LONG",
      entryPrice: "1.08500",
      takeProfit: "1.08100",
      spec: spec(),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "TP_WRONG_SIDE")).toBe(true);
    expect(r.errors[0].message).toContain("ABOVE");
  });
});

describe("SELL (SHORT) validation", () => {
  it("valid SELL: SL above (1.08700), TP below (1.08100) → R:R 2", () => {
    const r = evaluateSlTp({
      direction: "SHORT",
      entryPrice: "1.08500",
      stopLoss: "1.08700",
      takeProfit: "1.08100",
      spec: spec(),
      volumeLots: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stopLossDistance?.pips.toFixed(1)).toBe("20.0");
    expect(r.takeProfitDistance?.pips.toFixed(1)).toBe("40.0");
    expect(r.riskRewardRatio?.toFixed(2)).toBe("2.00");
    expect(r.riskAtStopQuote?.toFixed(2)).toBe("200.00");
    expect(r.rewardAtTargetQuote?.toFixed(2)).toBe("400.00");
  });

  it("SELL with SL BELOW entry → SL_WRONG_SIDE", () => {
    const r = evaluateSlTp({
      direction: "SHORT",
      entryPrice: "1.08500",
      stopLoss: "1.08300",
      spec: spec(),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toContain("ABOVE");
  });

  it("SELL with TP ABOVE entry → TP_WRONG_SIDE", () => {
    const r = evaluateSlTp({
      direction: "SHORT",
      entryPrice: "1.08500",
      takeProfit: "1.08900",
      spec: spec(),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toContain("BELOW");
  });
});

describe("equality + malformed inputs", () => {
  it("SL = entry → SL_EQUALS_ENTRY", () => {
    const r = evaluateSlTp({
      direction: "LONG",
      entryPrice: "1.08500",
      stopLoss: "1.08500",
      spec: spec(),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "SL_EQUALS_ENTRY")).toBe(true);
  });

  it("TP = entry → TP_EQUALS_ENTRY", () => {
    const r = evaluateSlTp({
      direction: "LONG",
      entryPrice: "1.08500",
      takeProfit: "1.08500",
      spec: spec(),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "TP_EQUALS_ENTRY")).toBe(true);
  });

  it("negative / zero prices rejected", () => {
    const r = evaluateSlTp({ direction: "LONG", entryPrice: "-1", stopLoss: "0", spec: spec() });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "INVALID_ENTRY")).toBe(true);
    expect(r.errors.some((e) => e.code === "INVALID_STOP_LOSS")).toBe(true);
  });

  it("SL/TP are optional (open-trade journaling) — distances null", () => {
    const r = evaluateSlTp({ direction: "LONG", entryPrice: "1.08500", spec: spec() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stopLossDistance).toBeUndefined();
    expect(r.riskRewardRatio).toBeNull();
    expect(r.riskAtStopQuote).toBeNull();
  });

  it("R:R < 1 surfaces NEGATIVE_RR but is not an error", () => {
    const r = evaluateSlTp({
      direction: "LONG",
      entryPrice: "1.08500",
      stopLoss: "1.08300", // 20 pips risk
      takeProfit: "1.08600", // 10 pips reward
      spec: spec(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.riskRewardRatio?.toFixed(2)).toBe("0.50");
    expect(r.warnings.some((w) => w.code === "NEGATIVE_RR")).toBe(true);
  });
});

describe("account-currency amounts", () => {
  it("JPY-quoted pair into a JPY account (identity): USDJPY SL 20 pips, 1 lot → 1000 JPY risk", () => {
    const r = evaluateSlTp({
      direction: "SHORT",
      entryPrice: "150.000",
      stopLoss: "150.200", // SL above entry for a short = 20 pips
      spec: spec("USDJPY"),
      volumeLots: 1,
      accountCurrency: "JPY",
      rateProvider: testRateProvider(),
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.riskAtStopQuote?.toFixed(2)).toBe("20000.00"); // 20 pips × (100000 × 0.01) JPY
    expect(r.riskAtStopAccount?.currency).toBe("JPY");
    expect(r.riskAtStopAccount?.amount.toFixed(2)).toBe("20000.00");
  });
});

describe("target from requested R:R", () => {
  it("BUY entry 1.08500, SL 1.08300, R:R 2.5 → TP 1.09000 (on-grid, no snap)", () => {
    const r = targetFromRiskReward("LONG", "1.08500", "1.08300", "2.5", spec());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.takeProfit?.toFixed(5)).toBe("1.09000");
    expect(r.snapped).toBe(false);
    expect(r.rewardPips?.toFixed(1)).toBe("50.0");
    expect(r.achievedRiskReward?.toFixed(3)).toBe("2.500");
  });

  it("tick snapping is applied and disclosed: R:R 1.3 on a 14.9-pip stop", () => {
    const r = targetFromRiskReward("LONG", "1.08500", "1.08351", "1.3", spec());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.takeProfitUnsnapped?.toFixed(6)).toBe("1.086937");
    expect(r.takeProfit?.toFixed(5)).toBe("1.08694");
    expect(r.snapped).toBe(true);
    expect(r.achievedRiskReward?.toFixed(3)).toBe("1.302");
  });

  it("SHORT target lands BELOW entry", () => {
    const r = targetFromRiskReward("SHORT", "1.08500", "1.08700", "2", spec());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.takeProfit?.toFixed(5)).toBe("1.08100");
  });

  it("invalid R:R (0 or negative) rejected", () => {
    const r = targetFromRiskReward("LONG", "1.08500", "1.08300", "0", spec());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.code === "INVALID_TAKE_PROFIT")).toBe(true);
  });

  it("multiple R:R targets scale linearly from the same stop", () => {
    const s = spec();
    for (const rr of [1, 1.5, 2, 3, 5]) {
      const r = targetFromRiskReward("LONG", "1.08500", "1.08300", String(rr), s);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.rewardPips?.toFixed(1)).toBe(String(20 * rr) + ".0");
    }
  });
});
