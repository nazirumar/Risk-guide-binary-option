/**
 * Phase 8 — Currency/instrument relevance mapping tests (spec §6/§15)
 * + CSV import parsing tests (spec §4/§15, incl. DST-safe timestamps).
 */
import { describe, it, expect } from "vitest";
import { relevanceForInstrument, filterEventsByCurrencies } from "@/lib/calendar/impact-mapping";
import { parseEconomicEventsCsv, csvProviderEventId } from "@/lib/calendar/csv";

describe("instrument relevance mapping (§6)", () => {
  it("EURUSD → EUR + USD", () => {
    const r = relevanceForInstrument("EURUSD");
    expect(r.known).toBe(true);
    expect(r.currencies).toEqual(["EUR", "USD"]);
  });

  it("GBPUSD → GBP + USD", () => {
    expect(relevanceForInstrument("GBPUSD").currencies).toEqual(["GBP", "USD"]);
  });

  it("USDJPY → USD + JPY", () => {
    expect(relevanceForInstrument("USDJPY").currencies).toEqual(["USD", "JPY"]);
  });

  it("XAUUSD → USD (disclosed USD-driven approximation)", () => {
    const r = relevanceForInstrument("XAUUSD");
    expect(r.known).toBe(true);
    expect(r.currencies).toEqual(["USD"]);
    expect(r.rationale).toMatch(/approximation/);
  });

  it("unsupported instrument → known=false, no invented relevance", () => {
    const r = relevanceForInstrument("BTCUSD");
    expect(r.known).toBe(false);
    expect(r.currencies).toEqual([]);
    expect(r.rationale).toMatch(/could not be determined/);
  });

  it("6-letter non-FX ticker → known=false (no half-guessing)", () => {
    expect(relevanceForInstrument("ZZZZZZ").known).toBe(false);
  });

  it("user overrides take precedence over the default map", () => {
    const r = relevanceForInstrument("BTCUSD", { BTCUSD: ["USD"] });
    expect(r.known).toBe(true);
    expect(r.currencies).toEqual(["USD"]);
    expect(r.rationale).toMatch(/User-defined/);
  });

  it("broker spelling decorations are normalized before mapping", () => {
    expect(relevanceForInstrument("eurusd").currencies).toEqual(["EUR", "USD"]);
  });

  it("filterEventsByCurrencies matches case-insensitively and rejects empty sets", () => {
    const events = [{ currency: "usd" }, { currency: "EUR" }];
    expect(filterEventsByCurrencies(events, ["USD"])).toHaveLength(1);
    expect(filterEventsByCurrencies(events, [])).toHaveLength(0);
  });
});

describe("economic events CSV import (§4/§15)", () => {
  const HEADER =
    "name,country,currency,scheduledAt,impact,previous,forecast,actual,unit,status,category,description";

  it("parses a valid row into a normalized provider event", () => {
    const csv = [
      HEADER,
      "US CPI y/y,United States,USD,2026-12-10T13:30:00Z,HIGH,2.8,2.7,,%,SCHEDULED,CPI,Headline CPI",
    ].join("\n");
    const res = parseEconomicEventsCsv(csv);
    expect(res.ok).toBe(true);
    expect(res.events).toHaveLength(1);
    const e = res.events[0];
    expect(e.eventName).toBe("US CPI y/y");
    expect(e.currency).toBe("USD");
    expect(e.scheduledAt).toBe("2026-12-10T13:30:00.000Z");
    expect(e.impact).toBe("HIGH");
    expect(e.previousValue).toBe("2.8"); // decimal STRING — no interpretation
    expect(e.category).toBe("CPI");
    expect(e.provider).toBe("CSV");
  });

  it("converts explicit-offset timestamps to UTC (DST-safe via offsets)", () => {
    const csv = [
      HEADER,
      "Summer EDT,United States,USD,2026-07-15T08:00:00-04:00,MEDIUM,,,,,SCHEDULED,OTHER,",
      "Winter EST,United States,USD,2026-12-15T08:00:00-05:00,MEDIUM,,,,,SCHEDULED,OTHER,",
    ].join("\n");
    const res = parseEconomicEventsCsv(csv);
    expect(res.ok).toBe(true);
    expect(res.events[0].scheduledAt).toBe("2026-07-15T12:00:00.000Z"); // EDT = UTC-4
    expect(res.events[1].scheduledAt).toBe("2026-12-15T13:00:00.000Z"); // EST = UTC-5
  });

  it("REJECTS naive timestamps without an explicit offset", () => {
    const csv = [
      HEADER,
      "No offset,United States,USD,2026-12-10T13:30:00,HIGH,,,,,SCHEDULED,OTHER,",
    ].join("\n");
    const res = parseEconomicEventsCsv(csv);
    expect(res.ok).toBe(false);
    expect(res.events).toHaveLength(0);
    expect(res.errors[0].message).toMatch(/explicit UTC offset/);
  });

  it("reports every invalid row and imports NOTHING when any row fails", () => {
    const csv = [
      HEADER,
      "Good event,United States,USD,2026-12-10T13:30:00Z,MEDIUM,,,,,SCHEDULED,OTHER,",
      "Bad impact,United States,USD,2026-12-11T13:30:00Z,EXTREME,,,,,SCHEDULED,OTHER,",
      "Bad currency,United States,USDD,2026-12-12T13:30:00Z,HIGH,,,,,SCHEDULED,OTHER,",
      "Bad status,United States,USD,2026-12-13T13:30:00Z,HIGH,,,,,WHENEVER,OTHER,",
    ].join("\n");
    const res = parseEconomicEventsCsv(csv);
    expect(res.ok).toBe(false);
    expect(res.errors).toHaveLength(3);
    expect(res.events).toHaveLength(1); // parsed, but caller must not import
    expect(res.errors.map((e) => e.line)).toEqual([3, 4, 5]);
  });

  it("rejects non-decimal numeric values with row-level errors", () => {
    const csv = [
      HEADER,
      "Weird numbers,United States,USD,2026-12-10T13:30:00Z,LOW,~3%,n/a,?,%,SCHEDULED,OTHER,",
    ].join("\n");
    const res = parseEconomicEventsCsv(csv);
    expect(res.ok).toBe(false);
    expect(res.errors.filter((e) => e.message.includes("not a plain decimal"))).toHaveLength(3);
  });

  it("generates deterministic dedupe ids (idempotent re-imports)", () => {
    const id1 = csvProviderEventId("US CPI", "USD", "2026-12-10T13:30:00.000Z");
    const id2 = csvProviderEventId("US CPI", "USD", "2026-12-10T13:30:00.000Z");
    const id3 = csvProviderEventId("US CPI", "USD", "2026-12-11T13:30:00.000Z");
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
  });

  it("rejects a header missing required columns and an empty payload", () => {
    expect(parseEconomicEventsCsv("name,country\nFoo,Bar").ok).toBe(false);
    expect(parseEconomicEventsCsv("").ok).toBe(false);
  });

  it("handles quoted fields containing commas", () => {
    const csv = [
      HEADER,
      '"Fed decision, revised wording",United States,USD,2026-12-09T19:00:00Z,HIGH,4.5,4.25,,%,SCHEDULED,INTEREST_RATE,"Statement, presser"',
    ].join("\n");
    const res = parseEconomicEventsCsv(csv);
    expect(res.ok).toBe(true);
    expect(res.events[0].eventName).toBe("Fed decision, revised wording");
    expect(res.events[0].description).toBe("Statement, presser");
  });
});
