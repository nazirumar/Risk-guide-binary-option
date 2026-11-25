/**
 * Phase 8 — Mock calendar provider (spec §3/§15).
 *
 * For AUTOMATED TESTS and demo labeling only — NEVER presented as live
 * calendar data (spec: "Never present mock data as live economic calendar
 * data"). The server never wires the mock provider outside tests; the UI
 * labels the calendar source explicitly.
 */
import type {
  CalendarEventRange,
  CalendarFetchResult,
  CalendarProvider,
  CalendarProviderEvent,
} from "./types";

export interface MockProviderBehavior {
  /** Deterministic failure for reliability tests (§15 provider reliability). */
  failure?: "PROVIDER_TIMEOUT" | "PROVIDER_RATE_LIMITED" | "MALFORMED_RESPONSE";
  /** Artificial latency in ms (defaults 0). */
  latencyMs?: number;
}

export function buildMockEvents(fixedNow: Date): CalendarProviderEvent[] {
  const at = (dayOffset: number, hourUtc: number, minute = 0) => {
    const d = new Date(fixedNow);
    d.setUTCDate(d.getUTCDate() + dayOffset);
    d.setUTCHours(hourUtc, minute, 0, 0);
    return d.toISOString();
  };
  return [
    {
      providerEventId: "mock-fed-1",
      eventName: "Fed Interest Rate Decision",
      country: "United States",
      currency: "USD",
      scheduledAt: at(0, 19, 0),
      impact: "HIGH",
      previousValue: "4.50",
      forecastValue: "4.25",
      actualValue: null,
      unit: "%",
      status: "SCHEDULED",
      category: "INTEREST_RATE",
      affectedInstruments: [],
      description: "FOMC federal funds rate decision (MOCK FIXTURE — not live data).",
      sourceUpdatedAt: null,
    },
    {
      providerEventId: "mock-cpi-1",
      eventName: "US CPI y/y",
      country: "United States",
      currency: "USD",
      scheduledAt: at(0, 13, 30),
      impact: "HIGH",
      previousValue: "2.8",
      forecastValue: "2.7",
      actualValue: "2.6",
      unit: "%",
      status: "RELEASED",
      category: "CPI",
      affectedInstruments: [],
      description: "Headline CPI year-over-year (MOCK FIXTURE).",
      sourceUpdatedAt: at(0, 13, 31),
    },
    {
      providerEventId: "mock-nfp-1",
      eventName: "Nonfarm Payrolls",
      country: "United States",
      currency: "USD",
      scheduledAt: at(1, 13, 30),
      impact: "HIGH",
      previousValue: "185",
      forecastValue: "200",
      actualValue: null,
      unit: "K",
      status: "SCHEDULED",
      category: "EMPLOYMENT",
      affectedInstruments: [],
      description: "Monthly employment change (MOCK FIXTURE).",
      sourceUpdatedAt: null,
    },
    {
      providerEventId: "mock-gbp-retail-1",
      eventName: "UK Retail Sales m/m",
      country: "United Kingdom",
      currency: "GBP",
      scheduledAt: at(0, 9, 30),
      impact: "MEDIUM",
      previousValue: "0.1",
      forecastValue: "0.2",
      actualValue: null,
      unit: "%",
      status: "SCHEDULED",
      category: "RETAIL_SALES",
      affectedInstruments: [],
      description: null,
      sourceUpdatedAt: null,
    },
    {
      providerEventId: "mock-ecb-speech-1",
      eventName: "ECB Member Speech",
      country: "Euro Area",
      currency: "EUR",
      scheduledAt: at(0, 12, 0),
      impact: "LOW",
      previousValue: null,
      forecastValue: null,
      actualValue: null,
      unit: null,
      status: "SCHEDULED",
      category: "CENTRAL_BANK_SPEECH",
      affectedInstruments: [],
      description: null,
      sourceUpdatedAt: null,
    },
    {
      providerEventId: "mock-jp-claims-1",
      eventName: "US Initial Jobless Claims",
      country: "United States",
      currency: "USD",
      scheduledAt: at(2, 13, 30),
      impact: "MEDIUM",
      previousValue: "218",
      forecastValue: "220",
      actualValue: null,
      unit: "K",
      status: "DELAYED",
      category: "CLAIMS",
      affectedInstruments: [],
      description: "Marked DELAYED by the source (MOCK FIXTURE).",
      sourceUpdatedAt: null,
    },
  ];
}

/** Mock provider for deterministic tests (spec §15: fixtures, not live claims). */
export function createMockCalendarProvider(
  fixedNow: Date,
  behavior: MockProviderBehavior = {},
): CalendarProvider & { events: CalendarProviderEvent[] } {
  const events = buildMockEvents(fixedNow);
  return {
    name: "MOCK",
    events,
    async fetchEvents(_range: CalendarEventRange): Promise<CalendarFetchResult> {
      if (behavior.latencyMs) await new Promise((r) => setTimeout(r, behavior.latencyMs));
      if (behavior.failure) {
        return {
          ok: false,
          error: {
            code: behavior.failure,
            message: `Mock provider failure for testing: ${behavior.failure}`,
            retryable: behavior.failure !== "MALFORMED_RESPONSE",
          },
        };
      }
      return { ok: true, events, fetchedAt: fixedNow.toISOString() };
    },
  };
}
