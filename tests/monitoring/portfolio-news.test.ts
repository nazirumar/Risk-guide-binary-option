/**
 * Phase 10 — Portfolio & news monitor unit tests (spec §16).
 * Pure — no DB. Currency conversion uses the explicit rate table (§4C).
 */
import { describe, it, expect } from "vitest";
import { monitorPortfolio, convert } from "@/lib/monitoring/portfolio-monitor";
import { monitorNewsExposure, exposedCurrencies } from "@/lib/monitoring/news-monitor";
import type {
  CalendarEventInput,
  MonitoredPosition,
  PortfolioAccountInput,
} from "@/lib/monitoring/types";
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

const NOW = new Date("2026-12-01T12:00:00.000Z");

function p(overrides: Partial<MonitoredPosition> = {}): MonitoredPosition {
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
    syncedAt: "2026-12-01T12:00:00.000Z",
    ...overrides,
  };
}

const RATES = { USD: { EUR: 0.9 }, EUR: { USD: 1.111111 } };

describe("portfolio monitor (§4C)", () => {
  it("convert() uses direct and inverse rates and NEVER guesses (null otherwise)", () => {
    expect(convert(100, "USD", "USD", {})).toBe(100);
    expect(convert(100, "USD", "EUR", RATES)).toBeCloseTo(90);
    expect(convert(90, "EUR", "USD", { USD: { EUR: 0.9 } })).toBeCloseTo(100);
    expect(convert(100, "GBP", "USD", RATES)).toBeNull();
  });

  it("aggregates multiple accounts with conversion (§16)", () => {
    const accounts: PortfolioAccountInput[] = [
      {
        accountId: "a",
        currency: "USD",
        equity: 10000,
        openRiskAmount: 1000,
        floatingPnl: -100,
        positions: [p(), p({ ticket: "t-2" })],
      },
      {
        accountId: "b",
        currency: "EUR",
        equity: 9000,
        openRiskAmount: 1000,
        floatingPnl: 50,
        positions: [p({ ticket: "t-3", direction: "SELL" })],
      },
    ];
    const res = monitorPortfolio({
      accounts,
      baseCurrency: "USD",
      rates: RATES,
      thresholds: T,
      now: NOW,
    });
    expect(res.totals.equity).toBeCloseTo(20000, 0); // 9000 EUR ≈ 10000 USD @ 1.111111
    expect(res.totals.openRisk).toBeCloseTo(2111.11, 0); // 1000 + 1000 EUR→USD
    expect(res.totals.openRiskPercent).toBeCloseTo(10.56, 1);
    expect(res.totals.positionsCount).toBe(3);
    // 10.56% ≥ 6% limit → portfolio open-risk detection
    expect(res.detections.find((d) => d.dedupeKey === "OPEN_RISK:portfolio")).toBeTruthy();
  });

  it("missing conversion rate EXCLUDES the account and raises DATA_QUALITY (never assumes equivalence)", () => {
    const accounts: PortfolioAccountInput[] = [
      {
        accountId: "a",
        currency: "USD",
        equity: 10000,
        openRiskAmount: 400,
        floatingPnl: 0,
        positions: [p()],
      },
      {
        accountId: "b",
        currency: "GBP",
        equity: 8000,
        openRiskAmount: 500,
        floatingPnl: 0,
        positions: [p({ ticket: "t-9", symbol: "GBPUSD" })],
      },
    ];
    const res = monitorPortfolio({
      accounts,
      baseCurrency: "USD",
      rates: {},
      thresholds: T,
      now: NOW,
    });
    // Totals become null when ANY account cannot be converted — never partial sums.
    expect(res.totals.equity).toBeNull();
    expect(res.unconverted.some((u) => u.accountId === "b")).toBe(true);
    const dq = res.detections.find((d) => d.dedupeKey === "CONNECTION_STALE:portfolio-rates");
    expect(dq).toBeTruthy();
    expect(dq!.description).toMatch(/EXCLUDED|excluded/i);
  });

  it("symbol concentration fires above the threshold (§4C)", () => {
    const accounts: PortfolioAccountInput[] = [
      {
        accountId: "a",
        currency: "USD",
        equity: 10000,
        openRiskAmount: 800,
        floatingPnl: 0,
        positions: [p(), p({ ticket: "t-2", symbol: "EURUSD" })],
      },
      {
        accountId: "b",
        currency: "USD",
        equity: 10000,
        openRiskAmount: 200,
        floatingPnl: 0,
        positions: [p({ ticket: "t-3", symbol: "GBPUSD" })],
      },
    ];
    const res = monitorPortfolio({
      accounts,
      baseCurrency: "USD",
      rates: {},
      thresholds: T,
      now: NOW,
    });
    const eurShare = res.totals.symbolShares.find((s) => s.symbol === "EURUSD");
    expect(eurShare).toBeTruthy(); // ~50% of risk attributed to EURUSD
    const concentration = res.detections.find(
      (d) => d.dedupeKey === "OPEN_RISK:concentration:EURUSD",
    );
    expect(concentration).toBeTruthy();
  });

  it("directional concentration (§4C)", () => {
    const accounts: PortfolioAccountInput[] = [
      {
        accountId: "a",
        currency: "USD",
        equity: 10000,
        openRiskAmount: 800,
        floatingPnl: 0,
        positions: [p(), p({ ticket: "t-2" }), p({ ticket: "t-4", direction: "SELL" })],
      },
    ];
    const res = monitorPortfolio({
      accounts,
      baseCurrency: "USD",
      rates: {},
      thresholds: T,
      now: NOW,
    });
    const long = res.detections.find((d) => d.dedupeKey === "OPEN_RISK:direction:LONG");
    expect(long).toBeTruthy(); // 2/3 long ≥ 60%
    expect(res.totals.longSharePercent).toBeGreaterThan(60);
  });
});

describe("news monitor (§4D)", () => {
  const evt = (overrides: Partial<CalendarEventInput> = {}): CalendarEventInput => ({
    providerEventId: "evt-1",
    eventName: "Fed Interest Rate Decision",
    currency: "USD",
    impact: "HIGH",
    scheduledAt: "2026-12-01T12:20:00.000Z", // 20 min ahead
    ...overrides,
  });

  it("maps symbols to their exposed currencies deterministically", () => {
    expect(exposedCurrencies("EURUSD")).toEqual(["EUR", "USD"]);
    expect(exposedCurrencies("eurusd.m")).toEqual(["EUR", "USD"]);
    expect(exposedCurrencies("XAU")).toEqual([]);
  });

  it("open USD position + HIGH event inside the window → exposure detection (no direction claim)", () => {
    const res = monitorNewsExposure({
      positions: [p()],
      events: [evt()],
      accountId: "acct-1",
      thresholds: T,
      now: NOW,
    });
    const d = res.detections.find((x) => x.ruleKey === "NEWS_EXPOSURE");
    expect(d).toBeTruthy();
    expect(d!.dedupeKey).toBe("NEWS_EXPOSURE:acct-1:evt-1");
    expect(res.exposures[0].tickets).toEqual(["t-1"]);
    expect(d!.description).toMatch(/does NOT imply the market will move in any direction/);
  });

  it("positions in unrelated currencies are NOT exposed", () => {
    const res = monitorNewsExposure({
      positions: [p({ symbol: "EURJPY" })],
      events: [evt()],
      accountId: "acct-1",
      thresholds: T,
      now: NOW,
    });
    expect(res.detections.find((x) => x.ruleKey === "NEWS_EXPOSURE")).toBeUndefined();
    expect(res.exposures).toHaveLength(0);
  });

  it("events outside the window or LOW impact do not alert", () => {
    const far = monitorNewsExposure({
      positions: [p()],
      events: [evt({ scheduledAt: "2026-12-01T14:00:00.000Z" })],
      accountId: "a",
      thresholds: T,
      now: NOW,
    });
    expect(far.detections).toHaveLength(0);
    const low = monitorNewsExposure({
      positions: [p()],
      events: [evt({ impact: "LOW" })],
      accountId: "a",
      thresholds: T,
      now: NOW,
    });
    expect(low.detections).toHaveLength(0);
  });

  it("recently completed events are informational completions (no alert)", () => {
    const res = monitorNewsExposure({
      positions: [p()],
      events: [evt({ scheduledAt: "2026-12-01T11:52:00.000Z" })],
      accountId: "a",
      thresholds: T,
      now: NOW,
    });
    expect(res.detections).toHaveLength(0);
    expect(res.completions).toHaveLength(1);
    expect(res.completions[0].eventName).toBe("Fed Interest Rate Decision");
  });
});
