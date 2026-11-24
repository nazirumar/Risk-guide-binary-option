/**
 * Phase 5 — Position lifecycle & partial-close math tests (§16).
 * Fixtures: EURUSD, entry 1.0850, pip value 10 USD/lot (identity rates).
 * All expected values computed independently (Decimal arithmetic by hand).
 */
import { describe, it, expect } from "vitest";
import {
  applyCloseExecution,
  deriveStatus,
  LifecycleError,
  weightedAverageExit,
  realizedPnlForExecution,
} from "@/lib/forex-journal";
import { resolveInstrumentSpec, findDefaultSpec } from "@/lib/forex";
import { RATE_OPTIONS, testRateProvider } from "../forex/helpers";

function spec(symbol = "EURUSD") {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

describe("lifecycle status derivation", () => {
  it("OPEN / PARTIALLY_CLOSED / CLOSED by remaining volume", () => {
    expect(deriveStatus("1", "0")).toBe("OPEN");
    expect(deriveStatus("1", "0.4")).toBe("PARTIALLY_CLOSED");
    expect(deriveStatus("1", "1")).toBe("CLOSED");
  });

  it("LifecycleError is a typed error class", () => {
    const e = new LifecycleError("OVER_CLOSE", "x");
    expect(e.code).toBe("OVER_CLOSE");
    expect(e.name).toBe("LifecycleError");
  });
});

describe("applyCloseExecution (§4)", () => {
  it("one partial close: 1.0 → close 0.4 → 0.6 remain, PARTIALLY_CLOSED", () => {
    const r = applyCloseExecution(
      { initialLots: "1", closedLots: "0", realizedPnl: "0" },
      { closingVolume: "0.4", realizedPnl: 200 },
    );
    expect(r.remainingLots).toBeCloseTo(0.6, 9);
    expect(r.closedLots).toBeCloseTo(0.4, 9);
    expect(r.realizedPnl).toBeCloseTo(200, 9);
    expect(r.status).toBe("PARTIALLY_CLOSED");
  });

  it("multiple partial closes accumulate realized P&L correctly", () => {
    const afterFirst = applyCloseExecution(
      { initialLots: "1", closedLots: "0", realizedPnl: "0" },
      { closingVolume: "0.3", realizedPnl: 150 },
    );
    const afterSecond = applyCloseExecution(
      { initialLots: "1", closedLots: afterFirst.closedLots, realizedPnl: afterFirst.realizedPnl },
      { closingVolume: "0.3", realizedPnl: -80 },
    );
    expect(afterSecond.closedLots).toBeCloseTo(0.6, 9);
    expect(afterSecond.realizedPnl).toBeCloseTo(70, 9);
    expect(afterSecond.status).toBe("PARTIALLY_CLOSED");
  });

  it("full close on the final leg → CLOSED with exact remaining 0", () => {
    const r = applyCloseExecution(
      { initialLots: "1", closedLots: "0.75", realizedPnl: "100" },
      { closingVolume: "0.25", realizedPnl: -20 },
    );
    expect(r.remainingLots).toBeCloseTo(0, 9);
    expect(r.status).toBe("CLOSED");
    expect(r.realizedPnl).toBeCloseTo(80, 9);
  });

  it("over-closing throws OVER_CLOSE with the remaining volume disclosed", () => {
    try {
      applyCloseExecution(
        { initialLots: "1", closedLots: "0.6", realizedPnl: "0" },
        { closingVolume: "0.5", realizedPnl: 0 },
      );
      expect.fail("should have thrown");
    } catch (e) {
      const le = e as LifecycleError;
      expect(le.code).toBe("OVER_CLOSE");
      expect(le.message).toContain("0.40"); // remaining volume in the message
    }
  });

  it("closing an already fully closed position throws ALREADY_CLOSED", () => {
    try {
      applyCloseExecution(
        { initialLots: "1", closedLots: "1", realizedPnl: "0" },
        { closingVolume: "0.1", realizedPnl: 0 },
      );
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as LifecycleError).code).toBe("ALREADY_CLOSED");
    }
  });

  it("non-positive volume throws INVALID_EXECUTION", () => {
    try {
      applyCloseExecution({ initialLots: "1" }, { closingVolume: "0", realizedPnl: 0 });
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as LifecycleError).code).toBe("INVALID_EXECUTION");
    }
    try {
      applyCloseExecution({ initialLots: "1" }, { closingVolume: "-0.2", realizedPnl: 0 });
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as LifecycleError).code).toBe("INVALID_EXECUTION");
    }
  });
});

describe("weighted average exit price", () => {
  it("volume-weighted across legs: (0.3×1.0900 + 0.7×1.0950) = 1.09350", () => {
    const w = weightedAverageExit([
      { price: "1.0900", lots: "0.3" },
      { price: "1.0950", lots: "0.7" },
    ]);
    expect(w).toBeCloseTo(1.0935, 6);
  });

  it("null when any leg has a non-positive price (not meaningful)", () => {
    expect(weightedAverageExit([{ price: "0", lots: "0.5" }])).toBeNull();
    expect(weightedAverageExit([])).toBeNull();
  });
});

describe("realizedPnlForExecution (Phase 3 engine integration)", () => {
  const rateProvider = testRateProvider();

  it("partial close: 0.4 lots LONG 1.0850→1.0900, 5 commission → +195 net", () => {
    const r = realizedPnlForExecution({
      direction: "LONG",
      entryPrice: "1.0850",
      exitPrice: "1.0900",
      closingVolume: "0.4",
      spec: spec(),
      commission: 5,
      swap: 0,
      otherFees: 0,
      accountCurrency: "USD",
      rateProvider,
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pnl).toBeCloseTo(195, 4); // 200 gross − 5 commission
    expect(r.pips).toBeCloseTo(20, 6); // 50 pips × 0.4 lots
  });

  it("SHORT direction: 0.5 lots 1.0850→1.0800 → +250 gross", () => {
    const r = realizedPnlForExecution({
      direction: "SHORT",
      entryPrice: "1.0850",
      exitPrice: "1.0800",
      closingVolume: "0.5",
      spec: spec(),
      commission: 0,
      swap: 0,
      otherFees: 0,
      accountCurrency: "USD",
      rateProvider,
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pnl).toBeCloseTo(250, 4);
    expect(r.pips).toBeCloseTo(25, 6);
  });

  it("negative swap reduces net P&L (net = gross − costs + swap)", () => {
    const r = realizedPnlForExecution({
      direction: "LONG",
      entryPrice: "1.0850",
      exitPrice: "1.0850",
      closingVolume: "1",
      spec: spec(),
      commission: 0,
      swap: -3.5,
      otherFees: 0,
      accountCurrency: "USD",
      rateProvider,
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pnl).toBeCloseTo(-3.5, 4);
  });
});
