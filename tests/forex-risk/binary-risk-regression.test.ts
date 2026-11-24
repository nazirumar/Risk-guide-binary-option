/**
 * Phase 4 — Binary Options risk regression guard (§17).
 * The shared contract extension must be purely additive: every legacy code,
 * mapping and recommended action is intact, and legacy binary reason strings
 * can NEVER produce a forex-only code.
 */
import { describe, it, expect } from "vitest";
import {
  RISK_REASON_CODES,
  reasonCodeForReason,
  recommendedActionForCodes,
  type RiskReasonCode,
} from "@/server/lib/risk/contract";

const LEGACY_CODES: RiskReasonCode[] = [
  "ACCOUNT_NOT_FOUND",
  "ACTIVE_LOCKOUT",
  "DAILY_LOSS_LIMIT",
  "DAILY_LOSS_AMOUNT_LIMIT",
  "WEEKLY_LOSS_LIMIT",
  "DAILY_PROFIT_TARGET_REACHED",
  "MAX_CONSECUTIVE_LOSSES",
  "MAX_TRADES_PER_DAY",
  "MAX_OPEN_TRADES",
  "RISK_PER_TRADE_EXCEEDED",
  "MARKET_NOT_ALLOWED",
  "UNCLASSIFIED_RULE",
];

const LEGACY_REASONS: [string, RiskReasonCode][] = [
  ["Active lockout: until 2026-11-24T15:00Z", "ACTIVE_LOCKOUT"],
  ["Daily loss amount limit reached (150.00 of 100.00).", "DAILY_LOSS_AMOUNT_LIMIT"],
  ["Daily loss limit reached (7.5% of 6%).", "DAILY_LOSS_LIMIT"],
  ["Weekly loss limit reached.", "WEEKLY_LOSS_LIMIT"],
  ["Daily profit target reached.", "DAILY_PROFIT_TARGET_REACHED"],
  ["Max consecutive losses reached (4).", "MAX_CONSECUTIVE_LOSSES"],
  ["Max trades per day reached (11 of 10).", "MAX_TRADES_PER_DAY"],
  ["Too many open trades: 4 of 3.", "MAX_OPEN_TRADES"],
  ["Stake 25.00 exceeds 2% risk cap (20.00).", "RISK_PER_TRADE_EXCEEDED"],
  ["Account not found.", "ACCOUNT_NOT_FOUND"],
  ["Some brand new legacy reason", "UNCLASSIFIED_RULE"],
];

describe("binary risk contract — unchanged legacy behavior", () => {
  it("every legacy code is still present in the reason-code enum", () => {
    for (const code of LEGACY_CODES) expect(RISK_REASON_CODES).toContain(code);
  });

  it("legacy reason strings map to exactly the same codes as before", () => {
    for (const [reason, expected] of LEGACY_REASONS) {
      expect(reasonCodeForReason(reason)).toBe(expected);
    }
  });

  it("legacy reasons NEVER map to a forex-only code", () => {
    const FOREX_ONLY = new Set<RiskReasonCode>([
      "TRADE_RISK_EXCEEDS_LIMIT",
      "TRADE_RISK_MISSING_STOP_LOSS",
      "TRADE_RISK_INVALID",
      "TRADE_SIZE_LIMIT",
      "MIN_STOP_LOSS_DISTANCE",
      "OPEN_RISK_LIMIT_EXCEEDED",
      "MAX_OPEN_POSITIONS_EXCEEDED",
      "AGGREGATE_EXPOSURE_EXCEEDED",
      "MARGIN_UTILIZATION_WARNING",
      "MARGIN_INSUFFICIENT",
      "MARGIN_DATA_UNAVAILABLE",
      "DAILY_DRAWDOWN_LIMIT",
      "WEEKLY_DRAWDOWN_LIMIT",
      "MONTHLY_DRAWDOWN_LIMIT",
      "MAX_DRAWDOWN_LIMIT",
      "CURRENCY_CONCENTRATION",
      "CORRELATION_CONCENTRATION",
      "LOSS_STREAK",
      "COOLDOWN_ACTIVE",
      "ACCOUNT_DISABLED",
    ]);
    for (const [reason] of LEGACY_REASONS) {
      expect(FOREX_ONLY.has(reasonCodeForReason(reason))).toBe(false);
    }
  });

  it("recommended actions for legacy codes unchanged", () => {
    expect(recommendedActionForCodes(["RISK_PER_TRADE_EXCEEDED"])).toBe("REDUCE_SIZE"); // WARN-only
    expect(recommendedActionForCodes(["DAILY_LOSS_LIMIT"])).toBe("STOP_TRADING_TODAY");
    expect(recommendedActionForCodes(["MAX_OPEN_TRADES"])).toBe("CLOSE_POSITIONS");
    expect(recommendedActionForCodes([])).toBe("PROCEED");
  });
});
