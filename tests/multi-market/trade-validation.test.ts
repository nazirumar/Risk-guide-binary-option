/**
 * Phase 2 — Trade validation tests: forex schema + binary regression guard.
 * Pure unit tests (no DB).
 */
import { describe, it, expect } from "vitest";
import {
  createForexTradeSchema,
  binaryTradeContractSchema,
  createTradeSchema,
} from "@/lib/validation";

const validForexBase = {
  tradingAccountId: "acc_1",
  asset: "EUR/USD",
  direction: "LONG" as const,
  volumeLots: 0.5,
  entryPrice: 1.085,
};

describe("createForexTradeSchema — happy paths", () => {
  it("accepts a LONG with SL below entry and TP above entry", () => {
    const parsed = createForexTradeSchema.safeParse({
      ...validForexBase,
      stopLoss: 1.08,
      takeProfit: 1.09,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.followedPlan).toBe(true); // default applied
      expect(parsed.data.tags).toEqual([]); // default applied
    }
  });

  it("accepts a SHORT with SL above entry and TP below entry", () => {
    const parsed = createForexTradeSchema.safeParse({
      ...validForexBase,
      direction: "SHORT",
      stopLoss: 1.09,
      takeProfit: 1.08,
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts SL/TP omitted and optional money fields omitted", () => {
    const parsed = createForexTradeSchema.safeParse(validForexBase);
    expect(parsed.success).toBe(true);
  });
});

describe("createForexTradeSchema — price sanity (direction-aware)", () => {
  it("rejects LONG stop loss at/above entry", () => {
    const at = createForexTradeSchema.safeParse({ ...validForexBase, stopLoss: 1.085 });
    expect(at.success).toBe(false);
    const above = createForexTradeSchema.safeParse({ ...validForexBase, stopLoss: 1.09 });
    expect(above.success).toBe(false);
  });

  it("rejects LONG take profit at/below entry", () => {
    const at = createForexTradeSchema.safeParse({ ...validForexBase, takeProfit: 1.085 });
    expect(at.success).toBe(false);
    const below = createForexTradeSchema.safeParse({ ...validForexBase, takeProfit: 1.08 });
    expect(below.success).toBe(false);
  });

  it("rejects SHORT stop loss at/below entry", () => {
    const parsed = createForexTradeSchema.safeParse({
      ...validForexBase,
      direction: "SHORT",
      stopLoss: 1.08,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects SHORT take profit at/above entry", () => {
    const parsed = createForexTradeSchema.safeParse({
      ...validForexBase,
      direction: "SHORT",
      takeProfit: 1.09,
    });
    expect(parsed.success).toBe(false);
  });

  it("attaches the price error to the offending field", () => {
    const parsed = createForexTradeSchema.safeParse({ ...validForexBase, stopLoss: 1.09 });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((i) => i.path[0] === "stopLoss")).toBe(true);
    }
  });
});

describe("createForexTradeSchema — bounds", () => {
  it("rejects volume below one micro lot and above 1000 lots", () => {
    expect(createForexTradeSchema.safeParse({ ...validForexBase, volumeLots: 0.001 }).success).toBe(
      false,
    );
    expect(createForexTradeSchema.safeParse({ ...validForexBase, volumeLots: 1001 }).success).toBe(
      false,
    );
  });

  it("rejects non-positive entry prices and non-finite numbers", () => {
    expect(createForexTradeSchema.safeParse({ ...validForexBase, entryPrice: 0 }).success).toBe(
      false,
    );
    expect(
      createForexTradeSchema.safeParse({ ...validForexBase, entryPrice: -1.085 }).success,
    ).toBe(false);
    expect(
      createForexTradeSchema.safeParse({ ...validForexBase, entryPrice: Number.NaN }).success,
    ).toBe(false);
  });

  it("rejects negative commission", () => {
    expect(createForexTradeSchema.safeParse({ ...validForexBase, commission: -1 }).success).toBe(
      false,
    );
  });

  it("allows negative swap (common for short positions) but bounded", () => {
    expect(createForexTradeSchema.safeParse({ ...validForexBase, swap: -3.25 }).success).toBe(true);
    expect(createForexTradeSchema.safeParse({ ...validForexBase, swap: -1_000_000 }).success).toBe(
      false,
    );
  });

  it("rejects more than 20 tags and >50-char tag strings", () => {
    expect(
      createForexTradeSchema.safeParse({ ...validForexBase, tags: Array(21).fill("x") }).success,
    ).toBe(false);
    expect(
      createForexTradeSchema.safeParse({ ...validForexBase, tags: ["x".repeat(51)] }).success,
    ).toBe(false);
  });

  it("rejects an unknown direction", () => {
    expect(createForexTradeSchema.safeParse({ ...validForexBase, direction: "FLAT" }).success).toBe(
      false,
    );
  });
});

describe("Binary trade contract — regression guard (Phase 5 semantics intact)", () => {
  const validBinary = {
    tradingAccountId: "acc_1",
    asset: "EUR/USD (OTC)",
    direction: "CALL" as const,
    stake: 50,
    payoutPercent: 0.85,
    expiryMinutes: 5,
  };

  it("still accepts the classic binary trade shape", () => {
    expect(binaryTradeContractSchema.safeParse(validBinary).success).toBe(true);
    expect(createTradeSchema.safeParse(validBinary).success).toBe(true);
  });

  it("still requires stake, payoutPercent and expiryMinutes", () => {
    const noStake = { ...validBinary } as Record<string, unknown>;
    delete noStake.stake;
    expect(binaryTradeContractSchema.safeParse(noStake).success).toBe(false);

    expect(
      binaryTradeContractSchema.safeParse({ ...validBinary, payoutPercent: 1.5 }).success,
    ).toBe(false);
    expect(binaryTradeContractSchema.safeParse({ ...validBinary, expiryMinutes: 0 }).success).toBe(
      false,
    );
  });

  it("forex-only fields are NOT part of the binary schema (no model mixing)", () => {
    const parsed = createTradeSchema.safeParse({ ...validBinary, volumeLots: 0.5 });
    expect(parsed.success).toBe(true); // zod strips unknown keys
    if (parsed.success) {
      expect((parsed.data as Record<string, unknown>).volumeLots).toBeUndefined();
    }
  });
});
