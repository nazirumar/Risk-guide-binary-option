/**
 * Phase 4 — Daily loss + drawdown engine tests (§7/§8 + §17 matrix).
 * Timezone fixtures verified against known UTC instants.
 */
import { describe, it, expect } from "vitest";
import {
  evaluateDailyLoss,
  startOfDayUtc,
  startOfWeekUtc,
  startOfMonthUtc,
  tradingDayKey,
  tzOffsetMs,
} from "@/lib/forex-risk/daily-loss";
import { evaluateDrawdown, type EquitySnapshotInput } from "@/lib/forex-risk/drawdown";
import { parseForexRiskProfile } from "@/lib/forex-risk/risk-profile";

// 2026-11-24 12:00Z — a Tuesday.
const NOW = new Date("2026-11-24T12:00:00.000Z");

describe("timezone-aware boundaries", () => {
  it("day key differs by account timezone (not the device clock)", () => {
    expect(tradingDayKey(NOW, "UTC")).toBe("2026-11-24");
    // 12:00Z = 21:00 Tokyo (same day); 05:00 New York (same day)
    expect(tradingDayKey(NOW, "Asia/Tokyo")).toBe("2026-11-24");
    const lateUtc = new Date("2026-11-24T15:30:00.000Z");
    expect(tradingDayKey(lateUtc, "Asia/Tokyo")).toBe("2026-11-25"); // 00:30 next day in Tokyo
    expect(tradingDayKey(lateUtc, "America/New_York")).toBe("2026-11-24"); // 10:30 same day
  });

  it("startOfDayUtc returns local midnight in UTC terms", () => {
    const utcDay = startOfDayUtc(NOW, "UTC");
    expect(utcDay.toISOString()).toBe("2026-11-24T00:00:00.000Z");
    const tokyoDay = startOfDayUtc(NOW, "Asia/Tokyo");
    expect(tokyoDay.toISOString()).toBe("2026-11-23T15:00:00.000Z"); // Tokyo is UTC+9
    const nyDay = startOfDayUtc(NOW, "America/New_York");
    expect(nyDay.toISOString()).toBe("2026-11-24T05:00:00.000Z"); // EST is UTC-5 (Nov: standard time)
  });

  it("week starts Monday; month starts on the 1st (account timezone)", () => {
    // 2026-11-24 is a Tuesday → Monday 2026-11-23T00:00Z for UTC.
    expect(startOfWeekUtc(NOW, "UTC").toISOString()).toBe("2026-11-23T00:00:00.000Z");
    expect(startOfMonthUtc(NOW, "UTC").toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });

  it("offset math sanity: UTC offset is zero, Tokyo +9h", () => {
    expect(tzOffsetMs(NOW, "UTC")).toBe(0);
    expect(tzOffsetMs(NOW, "Asia/Tokyo")).toBe(9 * 3600_000);
  });
});

describe("daily loss engine", () => {
  const limits = { maxDailyLossPercent: 3, maxDailyLossAmount: 500, dailyProfitLockPercent: null };

  it("REALIZED_PLUS_UNREALIZED: realized −300, unrealized −100, costs 20 → loss 420 (4.2%)", () => {
    const r = evaluateDailyLoss({
      dayStartValue: 10_000,
      realizedPnl: -300,
      unrealizedPnl: -100,
      accruedCosts: 20,
      deposits: 0,
      withdrawals: 0,
      now: NOW,
      timeZone: "UTC",
      basis: "REALIZED_PLUS_UNREALIZED",
      limits,
    });
    expect(r.dayPnl).toBe(-420);
    expect(r.dayLoss).toBe(420);
    expect(r.dayLossPercent).toBeCloseTo(4.2, 6);
    expect(r.dailyLossRemaining).toBeCloseTo(0, 6); // pct cap exhausted (420 ≥ 300); amount cap would leave 80 → min(0, 80) = 0
    expect(r.evaluations.some((e) => e.code === "DAILY_LOSS_LIMIT")).toBe(true); // 4.2% ≥ 3%
    expect(r.dayKey).toBe("2026-11-24");
  });

  it("REALIZED_ONLY ignores unrealized and accrued costs", () => {
    const r = evaluateDailyLoss({
      dayStartValue: 10_000,
      realizedPnl: -100,
      unrealizedPnl: -900,
      accruedCosts: 50,
      deposits: 0,
      withdrawals: 0,
      now: NOW,
      timeZone: "UTC",
      basis: "REALIZED_ONLY",
      limits,
    });
    expect(r.dayPnl).toBe(-100);
    expect(r.dayLoss).toBe(100);
    expect(r.assumptions.join(" ")).toContain("REALIZED_ONLY");
  });

  it("deposits adjust the baseline up; withdrawals down (flows are not P&L)", () => {
    const r = evaluateDailyLoss({
      dayStartValue: 10_000,
      realizedPnl: 0,
      unrealizedPnl: 0,
      accruedCosts: 0,
      deposits: 2_000,
      withdrawals: 500,
      now: NOW,
      timeZone: "UTC",
      basis: "REALIZED_PLUS_UNREALIZED",
      limits,
    });
    expect(r.adjustedBaseline).toBe(11_500);
    expect(r.dayPnl).toBe(0);
    expect(r.dayLoss).toBe(0);
    expect(r.assumptions.join(" ")).toContain("not P&L");
  });

  it("a withdrawal larger than day losses does NOT count as a loss", () => {
    const r = evaluateDailyLoss({
      dayStartValue: 10_000,
      realizedPnl: 0,
      unrealizedPnl: 0,
      accruedCosts: 0,
      deposits: 0,
      withdrawals: 3_000,
      now: NOW,
      timeZone: "UTC",
      basis: "REALIZED_PLUS_UNREALIZED",
      limits,
    });
    expect(r.dayLoss).toBe(0);
    expect(r.evaluations.every((e) => !e.fired)).toBe(true);
  });

  it("flat-amount cap fires independently of the percent cap", () => {
    const r = evaluateDailyLoss({
      dayStartValue: 10_000,
      realizedPnl: -600,
      unrealizedPnl: 0,
      accruedCosts: 0,
      deposits: 0,
      withdrawals: 0,
      now: NOW,
      timeZone: "UTC",
      basis: "REALIZED_PLUS_UNREALIZED",
      limits: { maxDailyLossPercent: null, maxDailyLossAmount: 500, dailyProfitLockPercent: null },
    });
    expect(r.dayLoss).toBe(600);
    expect(r.evaluations.some((e) => e.code === "DAILY_LOSS_AMOUNT_LIMIT" && e.fired)).toBe(true);
    expect(r.evaluations.some((e) => e.code === "DAILY_LOSS_LIMIT")).toBe(false); // pct disabled
    expect(r.dailyLossRemaining).toBe(0);
  });

  it("daily profit lock fires on a +3% day", () => {
    const r = evaluateDailyLoss({
      dayStartValue: 10_000,
      realizedPnl: 350,
      unrealizedPnl: 0,
      accruedCosts: 0,
      deposits: 0,
      withdrawals: 0,
      now: NOW,
      timeZone: "UTC",
      basis: "REALIZED_PLUS_UNREALIZED",
      limits: { maxDailyLossPercent: null, maxDailyLossAmount: null, dailyProfitLockPercent: 3 },
    });
    expect(r.evaluations.some((e) => e.code === "DAILY_PROFIT_TARGET_REACHED" && e.fired)).toBe(
      true,
    );
  });

  it("non-positive baseline → percent limits skipped with a disclosed assumption", () => {
    const r = evaluateDailyLoss({
      dayStartValue: 0,
      realizedPnl: -100,
      unrealizedPnl: 0,
      accruedCosts: 0,
      deposits: 0,
      withdrawals: 0,
      now: NOW,
      timeZone: "UTC",
      basis: "REALIZED_PLUS_UNREALIZED",
      limits,
    });
    expect(r.dayLossPercent).toBeNull();
    expect(r.assumptions.join(" ")).toContain("percentage limits are not computable");
    expect(r.evaluations.every((e) => !e.fired)).toBe(true); // 100 < 500 → amount cap not reached either
  });
});

describe("drawdown engine", () => {
  const series: EquitySnapshotInput[] = [
    { at: new Date("2026-11-01T00:00:00.000Z"), value: 10_000 },
    { at: new Date("2026-11-10T00:00:00.000Z"), value: 12_000 }, // all-time peak
    { at: new Date("2026-11-20T00:00:00.000Z"), value: 9_000 }, // trough
    { at: new Date("2026-11-23T00:00:00.000Z"), value: 11_000 }, // within week+day
    { at: new Date("2026-11-24T02:00:00.000Z"), value: 10_500 }, // today
  ];
  const config = parseForexRiskProfile({
    maxDailyDrawdownPercent: 2,
    maxWeeklyDrawdownPercent: 5,
    maxMonthlyDrawdownPercent: 15,
    maxDrawdownPercent: 12,
  });

  it("peak-to-current account drawdown: peak 12 000 → current 10 500 = 12.5%", () => {
    const r = evaluateDrawdown(series, { config, currentValue: 10_500, now: NOW, timeZone: "UTC" });
    expect(r.account.peak).toBe(12_000);
    expect(r.account.drawdownPercent).toBeCloseTo(12.5, 6);
    expect(r.account.peakAt?.toISOString()).toBe("2026-11-10T00:00:00.000Z");
    expect(r.evaluations.some((e) => e.code === "MAX_DRAWDOWN_LIMIT" && e.fired)).toBe(true); // 12.5 ≥ 12
  });

  it("daily drawdown: today's peak 10 500 → current 10 500 = 0%", () => {
    const r = evaluateDrawdown(series, { config, currentValue: 10_500, now: NOW, timeZone: "UTC" });
    expect(r.daily.peak).toBe(10_500);
    expect(r.daily.drawdownPercent).toBeCloseTo(0, 6);
  });

  it("weekly drawdown: week peak 11 000 (Mon) → 10 500 = 4.55%", () => {
    const r = evaluateDrawdown(series, { config, currentValue: 10_500, now: NOW, timeZone: "UTC" });
    expect(r.weekly.peak).toBe(11_000);
    expect(r.weekly.drawdownPercent).toBeCloseTo((500 / 11_000) * 100, 4);
    expect(r.evaluations.some((e) => e.code === "WEEKLY_DRAWDOWN_LIMIT")).toBe(false); // 4.55 < 5
  });

  it("monthly drawdown: month peak 12 000 → 10 500 = 12.5%", () => {
    const r = evaluateDrawdown(series, { config, currentValue: 10_500, now: NOW, timeZone: "UTC" });
    expect(r.monthly.peak).toBe(12_000);
    expect(r.monthly.drawdownPercent).toBeCloseTo(12.5, 6);
    expect(r.evaluations.some((e) => e.code === "MONTHLY_DRAWDOWN_LIMIT" && e.fired)).toBe(false); // 12.5 < 15
  });

  it("max historical drawdown over the series: 12 000 → 9 000 = 25%", () => {
    const r = evaluateDrawdown(series, { config, currentValue: 10_500, now: NOW, timeZone: "UTC" });
    expect(r.maxHistoricalDrawdownPercent).toBeCloseTo(25, 6);
  });

  it("missing history → drawdowns null (not guessed), limits unevaluated", () => {
    const r = evaluateDrawdown([], { config, currentValue: 5_000, now: NOW, timeZone: "UTC" });
    expect(r.account.drawdownPercent).toBeNull();
    expect(r.daily.drawdownPercent).toBeNull();
    expect(r.maxHistoricalDrawdownPercent).toBeNull();
    expect(r.evaluations.every((e) => !e.fired)).toBe(true);
    expect(r.assumptions.join(" ")).toContain("not computable");
  });

  it("zero/negative snapshot values are skipped safely", () => {
    const bad: EquitySnapshotInput[] = [
      { at: new Date("2026-11-01T00:00:00.000Z"), value: 0 },
      { at: new Date("2026-11-02T00:00:00.000Z"), value: -500 },
      { at: new Date("2026-11-03T00:00:00.000Z"), value: 5_000 },
      { at: new Date("2026-11-04T00:00:00.000Z"), value: 4_000 },
    ];
    const r = evaluateDrawdown(bad, { config, currentValue: 3_800, now: NOW, timeZone: "UTC" });
    // Positive values only: peak 5 000 → account dd (5000−3800)/5000 = 24%.
    expect(r.account.peak).toBe(5_000);
    expect(r.account.drawdownPercent).toBeCloseTo(24, 6);
    // Running-peak worst: 5 000 → 4 000 = 20%.
    expect(r.maxHistoricalDrawdownPercent).toBeCloseTo(20, 6);
  });

  it("disabled limits (null) never fire even on deep drawdowns", () => {
    const cfg = parseForexRiskProfile({
      maxDailyDrawdownPercent: null,
      maxWeeklyDrawdownPercent: null,
      maxMonthlyDrawdownPercent: null,
      maxDrawdownPercent: null,
    });
    const r = evaluateDrawdown(series, {
      config: cfg,
      currentValue: 6_000,
      now: NOW,
      timeZone: "UTC",
    });
    expect(r.evaluations.every((e) => !e.fired)).toBe(true);
  });
});
