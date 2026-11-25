/**
 * Phase 8 — News-risk engine tests (spec §7/§15).
 * Expected outcomes follow the spec matrix: blackout windows, approach/recent
 * horizons, mandatory-validation, disabled config, category/currency filters.
 */
import { describe, it, expect } from "vitest";
import {
  evaluateNewsRisk,
  type NewsRiskEvaluationInput,
  type NewsRiskEventInput,
} from "@/lib/calendar";
import { DEFAULT_NEWS_RISK_CONFIG, newsRiskConfigSchema } from "@/lib/calendar/defaults";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

function event(over: Partial<NewsRiskEventInput> = {}): NewsRiskEventInput {
  return {
    id: "ev-1",
    eventName: "Fed Interest Rate Decision",
    currency: "USD",
    impact: "HIGH",
    status: "SCHEDULED",
    category: "INTEREST_RATE",
    scheduledAt: NOW_ISO,
    ...over,
  };
}

function input(over: Partial<NewsRiskEvaluationInput> = {}): NewsRiskEvaluationInput {
  return {
    evaluatedAt: NOW_ISO,
    currencies: ["USD", "EUR"],
    events: [],
    config: newsRiskConfigSchema.parse({}),
    calendarStatus: {
      available: true,
      lastSuccessAt: new Date(NOW.getTime() - 3_600_000).toISOString(),
      provider: "CSV",
    },
    ...over,
  };
}

describe("news-risk engine — baseline (§7)", () => {
  it("no relevant events → ALLOW with a disclosure reason", () => {
    const d = evaluateNewsRisk(input());
    expect(d.outcome).toBe("ALLOW");
    expect(d.reasons[0].code).toBe("NEWS_NO_RELEVANT_EVENTS");
    expect(d.blackoutStatus).toBe("NONE");
  });

  it("disabled config → ALLOW and NEVER evaluated as news-validated", () => {
    const d = evaluateNewsRisk(input({ config: newsRiskConfigSchema.parse({ enabled: false }) }));
    expect(d.outcome).toBe("ALLOW");
    expect(d.reasons[0].code).toBe("NEWS_DISABLED");
  });
});

describe("news-risk engine — blackout windows (§7)", () => {
  it("high-impact event 10 min ahead with BLOCK mode → BLOCK", () => {
    const config = newsRiskConfigSchema.parse({
      blackoutModes: { HIGH: "BLOCK", MEDIUM: "OFF", LOW: "OFF" },
    });
    const d = evaluateNewsRisk(
      input({
        config,
        events: [event({ scheduledAt: new Date(NOW.getTime() + 10 * 60_000).toISOString() })],
      }),
    );
    expect(d.outcome).toBe("BLOCK");
    expect(d.reasons[0].code).toBe("NEWS_BLACKOUT_BEFORE");
    expect(d.reasons[0].minutesDelta).toBe(-10);
    expect(d.severity).toBe("HIGH");
    expect(d.blackoutStatus).toBe("ACTIVE");
  });

  it("high-impact event 20 min ahead (outside 15-min window) → warning via approach horizon", () => {
    const d = evaluateNewsRisk(
      input({
        events: [event({ scheduledAt: new Date(NOW.getTime() + 20 * 60_000).toISOString() })],
      }),
    );
    expect(d.outcome).toBe("ALLOW_WITH_WARNING");
    expect(d.reasons[0].code).toBe("NEWS_EVENT_APPROACHING");
    expect(d.blackoutStatus).toBe("APPROACHING");
  });

  it("post-release blackout: 15 min after with WARN mode → ALLOW_WITH_WARNING", () => {
    const config = newsRiskConfigSchema.parse({
      windows: {
        HIGH: { beforeMin: 15, afterMin: 30 },
        MEDIUM: { beforeMin: 10, afterMin: 15 },
        LOW: { beforeMin: 0, afterMin: 0 },
      },
      blackoutModes: { HIGH: "WARN", MEDIUM: "OFF", LOW: "OFF" },
    });
    const d = evaluateNewsRisk(
      input({
        config,
        events: [
          event({
            scheduledAt: new Date(NOW.getTime() - 15 * 60_000).toISOString(),
            status: "RELEASED",
          }),
        ],
      }),
    );
    expect(d.outcome).toBe("ALLOW_WITH_WARNING");
    expect(d.reasons[0].code).toBe("NEWS_BLACKOUT_AFTER");
    expect(d.blackoutStatus).toBe("ACTIVE");
  });

  it("event 3h after release (outside all windows) → ALLOW", () => {
    const d = evaluateNewsRisk(
      input({
        events: [
          event({
            scheduledAt: new Date(NOW.getTime() - 180 * 60_000).toISOString(),
            status: "RELEASED",
          }),
        ],
      }),
    );
    expect(d.outcome).toBe("ALLOW");
  });

  it("medium-impact with mode OFF → ignored even inside its window", () => {
    const d = evaluateNewsRisk(
      input({
        events: [
          event({
            id: "ev-m",
            eventName: "UK Retail Sales",
            currency: "GBP",
            impact: "MEDIUM",
            category: "RETAIL_SALES",
            scheduledAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
          }),
        ],
        currencies: ["GBP"],
      }),
    );
    expect(d.outcome).toBe("ALLOW");
  });

  it("worst outcome wins across multiple events (BLOCK > warning)", () => {
    const config = newsRiskConfigSchema.parse({
      blackoutModes: { HIGH: "BLOCK", MEDIUM: "WARN", LOW: "OFF" },
    });
    const d = evaluateNewsRisk(
      input({
        config,
        currencies: ["USD", "GBP"],
        events: [
          event({
            id: "ev-h",
            impact: "HIGH",
            scheduledAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
          }),
          event({
            id: "ev-m",
            eventName: "UK Retail Sales",
            currency: "GBP",
            impact: "MEDIUM",
            category: "RETAIL_SALES",
            scheduledAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
          }),
        ],
      }),
    );
    expect(d.outcome).toBe("BLOCK");
    expect(d.relevantEvents).toHaveLength(2);
    expect(d.severity).toBe("HIGH");
  });
});

describe("news-risk engine — filters (§7)", () => {
  it("disabled categories are excluded from relevance", () => {
    const config = newsRiskConfigSchema.parse({ disabledCategories: ["CENTRAL_BANK_SPEECH"] });
    const d = evaluateNewsRisk(
      input({
        config,
        events: [
          event({
            id: "ev-speech",
            eventName: "ECB Speech",
            currency: "EUR",
            impact: "HIGH",
            category: "CENTRAL_BANK_SPEECH",
            scheduledAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
          }),
        ],
      }),
    );
    expect(d.outcome).toBe("ALLOW");
    expect(d.reasons[0].code).toBe("NEWS_NO_RELEVANT_EVENTS");
  });

  it("watchCurrencies narrows the currency relevance", () => {
    const config = newsRiskConfigSchema.parse({
      watchCurrencies: ["EUR"],
      blackoutModes: { HIGH: "BLOCK", MEDIUM: "OFF", LOW: "OFF" },
    });
    const d = evaluateNewsRisk(
      input({
        config,
        currencies: ["USD", "EUR"],
        events: [
          event({
            currency: "USD",
            scheduledAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
          }),
          event({
            id: "ev-eur",
            eventName: "ECB Rate Decision",
            currency: "EUR",
            scheduledAt: new Date(NOW.getTime() + 8 * 60_000).toISOString(),
          }),
        ],
      }),
    );
    // Only the EUR event is watched → still BLOCK, but from the EUR event.
    expect(d.outcome).toBe("BLOCK");
    expect(d.reasons[0].currency).toBe("EUR");
  });

  it("CANCELLED events carry no release risk", () => {
    const config = newsRiskConfigSchema.parse({
      blackoutModes: { HIGH: "BLOCK", MEDIUM: "OFF", LOW: "OFF" },
    });
    const d = evaluateNewsRisk(
      input({
        config,
        events: [
          event({
            status: "CANCELLED",
            scheduledAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
          }),
        ],
      }),
    );
    expect(d.outcome).toBe("ALLOW");
  });
});

describe("news-risk engine — mandatory validation (§7: never a silent ALLOW)", () => {
  it("missing calendar + requireCalendarData → INSUFFICIENT_DATA", () => {
    const d = evaluateNewsRisk(
      input({
        events: [event({ scheduledAt: new Date(NOW.getTime() + 5 * 60_000).toISOString() })],
        calendarStatus: { available: false, lastSuccessAt: null, provider: null },
      }),
    );
    expect(d.outcome).toBe("INSUFFICIENT_DATA");
    expect(d.reasons[0].code).toBe("NEWS_CALENDAR_UNAVAILABLE");
    expect(d.recommendedAction).toMatch(/NOT an ALLOW/);
  });

  it("stale calendar (beyond dataMaxAgeHours) + requireCalendarData → INSUFFICIENT_DATA", () => {
    const d = evaluateNewsRisk(
      input({
        calendarStatus: {
          available: true,
          lastSuccessAt: new Date(NOW.getTime() - 72 * 3_600_000).toISOString(),
          provider: "CSV",
        },
      }),
    );
    expect(d.outcome).toBe("INSUFFICIENT_DATA");
    expect(d.dataFreshness.stale).toBe(true);
  });

  it("fresh calendar within the age limit → evaluated normally", () => {
    const d = evaluateNewsRisk(
      input({
        calendarStatus: {
          available: true,
          lastSuccessAt: new Date(NOW.getTime() - 2 * 3_600_000).toISOString(),
          provider: "CSV",
        },
      }),
    );
    expect(d.outcome).toBe("ALLOW");
    expect(d.dataFreshness.stale).toBe(false);
  });

  it("missing calendar with requireCalendarData=false → ALLOW but the reason is disclosed", () => {
    const config = newsRiskConfigSchema.parse({ requireCalendarData: false });
    const d = evaluateNewsRisk(
      input({
        config,
        calendarStatus: { available: false, lastSuccessAt: null, provider: null },
      }),
    );
    expect(d.outcome).toBe("ALLOW");
    expect(d.reasons.some((r) => r.code === "NEWS_CALENDAR_UNAVAILABLE")).toBe(true);
  });
});

describe("news-risk engine — disclosure contract", () => {
  it("every decision carries evaluation timestamp, freshness and config snapshot", () => {
    const d = evaluateNewsRisk(input());
    expect(d.evaluatedAt).toBe(NOW_ISO);
    expect(d.dataFreshness.lastSuccessAt).toBeTruthy();
    expect(d.configSnapshot.windows.HIGH.beforeMin).toBe(
      DEFAULT_NEWS_RISK_CONFIG.windows.HIGH.beforeMin,
    );
    expect(d.configSnapshot.blackoutModes.HIGH).toBe(DEFAULT_NEWS_RISK_CONFIG.blackoutModes.HIGH);
  });
});
