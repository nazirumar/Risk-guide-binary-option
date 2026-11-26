/**
 * Phase 10 — Account & position monitor unit tests (spec §16).
 * Pure — no DB. All numbers mirror realistic MT5 account state.
 */
import { describe, it, expect } from "vitest";
import { monitorAccount } from "@/lib/monitoring/account-monitor";
import { monitorPositions, stopProximityPercent } from "@/lib/monitoring/position-monitor";
import type { AccountMonitorInput, MonitoredPosition } from "@/lib/monitoring/types";
import type { MonitoringRuleThresholds } from "@/lib/monitoring/rules";

const T: MonitoringRuleThresholds = {
  DAILY_LOSS: { limitPercent: 5, criticalPercent: 8 },
  DRAWDOWN: { limitPercent: 10, criticalPercent: 15 },
  MARGIN_LEVEL: { limitPercent: 200, criticalPercent: 100 },
  FREE_MARGIN: { limitPercent: 20, criticalPercent: 10 },
  EQUITY_DECLINE: { limitPercent: 2, windowMinutes: 15 },
  FLOATING_LOSS: { limitPercent: 2, criticalPercent: 4 },
  OPEN_RISK: { limitPercent: 6, criticalPercent: 10, symbolConcentrationPercent: 60 },
  MISSING_SL: {},
  STOP_PROXIMITY: { proximityPercent: 20 },
  NEWS_EXPOSURE: { windowMinutes: 30 },
  CONNECTION_STALE: { limitMinutes: 15 },
  POSITION_CHANGE: {},
};

const NOW = "2026-12-01T12:00:00.000Z";

function baseInput(overrides: Partial<AccountMonitorInput> = {}): AccountMonitorInput {
  return {
    accountId: "acct-1",
    currency: "USD",
    balance: 10000,
    equity: 10000,
    marginUsed: 0,
    freeMargin: 10000,
    marginLevelPercent: null,
    openRiskPercent: null,
    dailyBaselineEquity: 10000,
    dailyBaselineDate: "2026-12-01",
    peakEquity: 10000,
    positions: [],
    previous: null,
    dataCapturedAt: NOW,
    freshness: "LIVE",
    ...overrides,
  };
}

function pos(overrides: Partial<MonitoredPosition> = {}): MonitoredPosition {
  return {
    ticket: "t-1",
    symbol: "EURUSD",
    direction: "BUY",
    volumeLots: 0.5,
    entryPrice: 1.085,
    currentPrice: 1.0845,
    stopLoss: 1.082,
    takeProfit: 1.091,
    profit: -25,
    swap: 0,
    commission: null,
    openTime: "2026-12-01T10:00:00.000Z",
    syncedAt: NOW,
    ...overrides,
  };
}

describe("account monitor (§4A)", () => {
  it("healthy account produces NO detections", () => {
    expect(monitorAccount(baseInput(), T)).toHaveLength(0);
  });

  it("daily loss threshold breach fires; crossing the critical limit escalates to CRITICAL", () => {
    const warn = monitorAccount(baseInput({ equity: 9400 }), T); // 6% below baseline
    const daily = warn.find((d) => d.ruleKey === "DAILY_LOSS");
    expect(daily).toBeTruthy();
    expect(daily!.severity).toBe("MEDIUM");

    const crit = monitorAccount(baseInput({ equity: 9100 }), T); // 9% below baseline
    expect(crit.find((d) => d.ruleKey === "DAILY_LOSS")!.severity).toBe("CRITICAL");
  });

  it("drawdown from the running peak fires at the configured percent", () => {
    const dd = monitorAccount(baseInput({ peakEquity: 12000, equity: 10500 }), T); // 12.5%
    const d = dd.find((x) => x.ruleKey === "DRAWDOWN");
    expect(d).toBeTruthy();
    expect(d!.observedValue?.value).toBe("12.5%");
  });

  it("low margin level fires BELOW the floor (margin risk)", () => {
    const d = monitorAccount(
      baseInput({ equity: 5000, marginUsed: 2000, marginLevelPercent: 180, freeMargin: 3000 }),
      T,
    ).find((x) => x.ruleKey === "MARGIN_LEVEL");
    expect(d).toBeTruthy();
    expect(d!.category).toBe("MARGIN_RISK");
  });

  it("free margin below the floor fires when margin is used", () => {
    const d = monitorAccount(
      baseInput({ equity: 10000, marginUsed: 8500, freeMargin: 1500, marginLevelPercent: 117 }),
      T,
    ).find((x) => x.ruleKey === "FREE_MARGIN");
    expect(d).toBeTruthy(); // 15% < 20%
    const none = monitorAccount(baseInput({ marginUsed: 0, freeMargin: 10000 }), T);
    expect(none.find((x) => x.ruleKey === "FREE_MARGIN")).toBeUndefined();
  });

  it("rapid equity decline vs the previous snapshot fires inside the window", () => {
    const d = monitorAccount(
      baseInput({
        equity: 9600,
        previous: { equity: 10000, capturedAt: "2026-12-01T11:50:00.000Z" },
      }),
      T,
    ).find((x) => x.ruleKey === "EQUITY_DECLINE");
    expect(d).toBeTruthy(); // 4% in 10 min ≥ 2%/15min
    // Outside the window → no detection
    const late = monitorAccount(
      baseInput({
        equity: 9600,
        previous: { equity: 10000, capturedAt: "2026-12-01T10:00:00.000Z" },
      }),
      T,
    );
    expect(late.find((x) => x.ruleKey === "EQUITY_DECLINE")).toBeUndefined();
  });

  it("open-risk detections wrap the PHASE 4 engine value (never recomputed)", () => {
    const d = monitorAccount(baseInput({ openRiskPercent: 7 }), T).find(
      (x) => x.ruleKey === "OPEN_RISK",
    );
    expect(d).toBeTruthy();
    const crit = monitorAccount(baseInput({ openRiskPercent: 11 }), T).find(
      (x) => x.ruleKey === "OPEN_RISK",
    );
    expect(crit!.severity).toBe("CRITICAL");
  });

  it("stale data produces an explicit DATA_QUALITY detection (§12)", () => {
    const d = monitorAccount(baseInput({ freshness: "STALE" }), T).find(
      (x) => x.ruleKey === "CONNECTION_STALE",
    );
    expect(d).toBeTruthy();
    expect(d!.category).toBe("DATA_QUALITY");
    expect(d!.description).toMatch(/NOT live/);
  });
});

describe("position monitor (§4B)", () => {
  it("position opened / closed events (info)", () => {
    const opened = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos()],
      previous: [],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(opened.detections.find((d) => d.dedupeKey.startsWith("POSITION_OPENED"))).toBeTruthy();

    const closed = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [],
      previous: [pos()],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(closed.detections.find((d) => d.dedupeKey.startsWith("POSITION_CLOSED"))).toBeTruthy();
    expect(closed.closedTickets).toEqual(["t-1"]);
  });

  it("partial close vs volume increase are distinguished", () => {
    const prev = pos();
    const partial = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos({ volumeLots: 0.25 })],
      previous: [prev],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(partial.detections.find((d) => d.dedupeKey.startsWith("PARTIAL_CLOSE"))).toBeTruthy();

    const increased = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos({ volumeLots: 1 })],
      previous: [prev],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(increased.detections.find((d) => d.dedupeKey.startsWith("VOLUME_CHANGED"))).toBeTruthy();
    expect(
      increased.detections.find((d) => d.dedupeKey.startsWith("VOLUME_CHANGED"))!.description,
    ).toMatch(/ADDS exposure/);
  });

  it("stop-loss and take-profit modifications are reported", () => {
    const prev = pos();
    const res = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos({ stopLoss: 1.084, takeProfit: 1.093 })],
      previous: [prev],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(res.detections.find((d) => d.dedupeKey.startsWith("SL_CHANGED"))).toBeTruthy();
    expect(res.detections.find((d) => d.dedupeKey.startsWith("TP_CHANGED"))).toBeTruthy();
  });

  it("missing stop-loss is flagged and explicitly NOT treated as zero risk", () => {
    const res = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos({ stopLoss: null })],
      previous: [],
      thresholds: T,
      freshness: "LIVE",
    });
    const d = res.detections.find((x) => x.ruleKey === "MISSING_SL");
    expect(d).toBeTruthy();
    expect(d!.description).toMatch(/NOT assumed to be zero/);
  });

  it("price approaching the stop fires at the configured proximity", () => {
    // entry 1.085, SL 1.082 → stop distance 0.003; current 1.08275 = 75% consumed
    const p = pos({ currentPrice: 1.08275 });
    expect(stopProximityPercent(p)).toBe(75);
    const res = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [p],
      previous: [],
      thresholds: T,
      freshness: "LIVE",
    });
    const d = res.detections.find((x) => x.ruleKey === "STOP_PROXIMITY");
    expect(d).toBeTruthy();
    expect(d!.severity).toBe("HIGH");
    // Far from the stop → no detection
    const far = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos({ currentPrice: 1.0845 })],
      previous: [],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(far.detections.find((x) => x.ruleKey === "STOP_PROXIMITY")).toBeUndefined();
  });

  it("floating loss threshold fires per position and escalates past the critical level", () => {
    // -250 of 10000 = 2.5% ≥ 2% → MEDIUM; -450 = 4.5% ≥ 4% → CRITICAL
    const warn = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos({ profit: -250 })],
      previous: [],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(warn.detections.find((x) => x.ruleKey === "FLOATING_LOSS")!.severity).toBe("MEDIUM");
    const crit = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos({ profit: -450 })],
      previous: [],
      thresholds: T,
      freshness: "LIVE",
    });
    expect(crit.detections.find((x) => x.ruleKey === "FLOATING_LOSS")!.severity).toBe("CRITICAL");
  });

  it("stale position data produces an explicit DATA_QUALITY detection", () => {
    const res = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current: [pos()],
      previous: [pos()],
      thresholds: T,
      freshness: "STALE",
    });
    expect(res.detections.find((x) => x.ruleKey === "CONNECTION_STALE")).toBeTruthy();
  });

  it("idempotent: identical consecutive cycles produce NO new change events", () => {
    const current = [pos({ profit: -250 })]; // at the floating-loss threshold (2.5%)
    const a = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current,
      previous: [],
      thresholds: T,
      freshness: "LIVE",
    });
    const b = monitorPositions({
      accountId: "acct-1",
      currency: "USD",
      equity: 10000,
      current,
      previous: current,
      thresholds: T,
      freshness: "LIVE",
    });
    expect(a.detections.filter((d) => d.ruleKey === "POSITION_CHANGE")).toHaveLength(1); // opened
    expect(b.detections.filter((d) => d.ruleKey === "POSITION_CHANGE")).toHaveLength(0); // nothing changed
    // The persistent FLOATING_LOSS condition is still detected both times —
    // dedupe/cooldown is the ALERT ENGINE's job (§7), not the diff's.
    expect(b.detections.find((x) => x.ruleKey === "FLOATING_LOSS")).toBeTruthy();
  });
});
