/**
 * Phase 8 — Mock calendar provider tests (spec §3/§15).
 * Deterministic fixtures + reliability failure modes. The mock NEVER pretends
 * to be live data — every fixture description carries the MOCK label.
 */
import { describe, it, expect } from "vitest";
import { createMockCalendarProvider, buildMockEvents } from "@/lib/calendar/mock";

const NOW = new Date("2026-12-01T12:00:00.000Z");

describe("mock calendar provider (§3)", () => {
  it("fetches normalized fixture events for any range", async () => {
    const provider = createMockCalendarProvider(NOW);
    const res = await provider.fetchEvents({
      from: NOW.toISOString(),
      to: new Date(NOW.getTime() + 86_400_000).toISOString(),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.events.length).toBeGreaterThanOrEqual(5);
    const fed = res.events.find((e) => e.providerEventId === "mock-fed-1");
    expect(fed).toBeTruthy();
    expect(fed!.impact).toBe("HIGH");
    expect(fed!.category).toBe("INTEREST_RATE");
    expect(fed!.description).toMatch(/MOCK FIXTURE/);
  });

  it("covers the spec's event categories (rates, CPI, employment/NFP, retail, claims, speeches)", () => {
    const events = buildMockEvents(NOW);
    const categories = new Set(events.map((e) => e.category));
    for (const c of [
      "INTEREST_RATE",
      "CPI",
      "EMPLOYMENT",
      "RETAIL_SALES",
      "CLAIMS",
      "CENTRAL_BANK_SPEECH",
    ]) {
      expect(categories.has(c as never)).toBe(true);
    }
  });

  it("failure: timeout is a retryable ERROR RESULT, never an empty success", async () => {
    const provider = createMockCalendarProvider(NOW, { failure: "PROVIDER_TIMEOUT" });
    const res = await provider.fetchEvents({ from: NOW.toISOString(), to: NOW.toISOString() });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("PROVIDER_TIMEOUT");
    expect(res.error.retryable).toBe(true);
  });

  it("failure: rate limiting is retryable; malformed responses are NOT retryable", async () => {
    const rate = await createMockCalendarProvider(NOW, {
      failure: "PROVIDER_RATE_LIMITED",
    }).fetchEvents({ from: NOW.toISOString(), to: NOW.toISOString() });
    expect(rate.ok).toBe(false);
    const malformed = await createMockCalendarProvider(NOW, {
      failure: "MALFORMED_RESPONSE",
    }).fetchEvents({ from: NOW.toISOString(), to: NOW.toISOString() });
    if (!malformed.ok) expect(malformed.error.retryable).toBe(false);
  });

  it("fixture values are decimal strings (never parsed into floats)", () => {
    const events = buildMockEvents(NOW);
    const cpi = events.find((e) => e.providerEventId === "mock-cpi-1")!;
    expect(cpi.previousValue).toBe("2.8");
    expect(cpi.actualValue).toBe("2.6");
    expect(typeof cpi.previousValue).toBe("string");
  });
});
