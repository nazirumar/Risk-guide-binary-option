/**
 * Phase 2 — Unified Trade Core mapper tests. Pure (plain row fixtures, no DB).
 */
import { describe, it, expect } from "vitest";
import { toUnifiedTrade, type TradeRow } from "@/server/lib/trade-core";
import type { ForexTradeDetail } from "@prisma/client";

const baseBinaryRow: TradeRow = {
  id: "t_bin_1",
  userId: "u1",
  tradingAccountId: "acc1",
  strategyId: null,
  market: "BINARY_OPTIONS",
  asset: "EUR/USD (OTC)",
  direction: "CALL",
  stake: "50.00",
  payoutPercent: "0.85",
  expiryMinutes: 5,
  openedAt: new Date("2026-01-01T10:00:00Z"),
  closedAt: null,
  result: "OPEN",
  profitLoss: "0",
  balanceAfter: null,
  timeframe: "M5",
  setupNotes: null,
  emotion: null,
  followedPlan: true,
  screenshotUrl: null,
  tags: ["breakout"],
  marketRating: null,
  marketScore: null,
  volatilityPercentile: null,
  marketSession: null,
  marketDataMissing: false,
  ignoredAvoidWarning: false,
  source: null,
  externalId: null,
  importBatchId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as TradeRow;

const forexDetail = {
  id: "fxd_1",
  tradeId: "t_fx_1",
  direction: "LONG",
  volumeLots: "0.50",
  entryPrice: "1.08500000",
  exitPrice: null,
  stopLoss: "1.08000000",
  takeProfit: "1.09000000",
  pipsMoved: null,
  commission: "3.50",
  swap: "-1.20",
  rMultiple: null,
  riskAmount: "50.00",
  instrumentId: null,
  closeReason: null,
  exitAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as ForexTradeDetail;

const baseForexRow = {
  ...baseBinaryRow,
  id: "t_fx_1",
  market: "FOREX",
  direction: "CALL", // mirrored placeholder (LONG→CALL)
  stake: "50.00",
  payoutPercent: "0",
  expiryMinutes: 0,
  forexDetail: forexDetail,
} as unknown as TradeRow;

describe("toUnifiedTrade — binary rows", () => {
  it("discriminates as BINARY_OPTIONS with binary details", () => {
    const unified = toUnifiedTrade(baseBinaryRow);
    expect(unified.market).toBe("BINARY_OPTIONS");
    if (unified.market === "BINARY_OPTIONS") {
      expect(unified.forex).toBeNull();
      expect(unified.binary.direction).toBe("CALL");
      expect(unified.binary.stake).toBe("50.00");
      expect(unified.binary.payoutPercent).toBe("0.85");
      expect(unified.binary.expiryMinutes).toBe(5);
      // settlesAt = openedAt + expiry
      expect(unified.binary.settlesAt.toISOString()).toBe("2026-01-01T10:05:00.000Z");
    }
    expect(unified.tags).toEqual(["breakout"]);
  });
});

describe("toUnifiedTrade — forex rows", () => {
  it("discriminates as FOREX with forex details from the side table", () => {
    const unified = toUnifiedTrade(baseForexRow);
    expect(unified.market).toBe("FOREX");
    if (unified.market === "FOREX") {
      expect(unified.binary).toBeNull();
      expect(unified.forex.direction).toBe("LONG");
      expect(unified.forex.volumeLots).toBe("0.50");
      expect(unified.forex.entryPrice).toBe("1.08500000");
      expect(unified.forex.stopLoss).toBe("1.08000000");
      expect(unified.forex.commission).toBe("3.50");
      expect(unified.forex.swap).toBe("-1.20");
      expect(unified.forex.riskAmount).toBe("50.00");
      expect(unified.forex.exitPrice).toBeNull();
    }
  });

  it("throws on a FOREX row missing its detail (data integrity violation)", () => {
    const broken = { ...baseForexRow, forexDetail: null };
    expect(() => toUnifiedTrade(broken)).toThrow(/FOREX but no ForexTradeDetail/);
  });

  it("throws when a BINARY row carries a forex detail (impossible state)", () => {
    const broken = { ...baseBinaryRow, forexDetail: forexDetail };
    expect(() => toUnifiedTrade(broken)).toThrow(/BINARY_OPTIONS but carries a ForexTradeDetail/);
  });
});

describe("toUnifiedTrade — core passthrough", () => {
  it("keeps core journal fields market-blind", () => {
    const unified = toUnifiedTrade({
      ...baseBinaryRow,
      result: "WIN",
      profitLoss: "42.50",
      closedAt: new Date("2026-01-01T10:04:00Z"),
    } as unknown as TradeRow);
    expect(unified.result).toBe("WIN");
    expect(unified.profitLoss).toBe("42.50");
    expect(unified.tradingAccountId).toBe("acc1");
    expect(unified.userId).toBe("u1");
    expect(unified.closedAt?.toISOString()).toBe("2026-01-01T10:04:00.000Z");
  });
});
