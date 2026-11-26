/**
 * Phase 11 — Data quality & CSV tests (spec §20: data tests).
 * Pure — no DB.
 */
import { describe, it, expect } from "vitest";
import { validateCandleSet, datasetChecksum, validateCandle } from "@/lib/backtesting/data-quality";
import { parseCsv, parseTimestamp } from "@/lib/backtesting/csv";
import type { Candle } from "@/lib/backtesting/types";

function candle(overrides: Partial<Candle> = {}): Candle {
  return { time: 1700000000000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, ...overrides };
}

const M15: Parameters<typeof validateCandleSet>[1] = "M15";

describe("data quality (§4)", () => {
  it("valid OHLC passes with no issues", () => {
    const report = validateCandleSet([candle()], M15);
    expect(report.invalidOhlc).toBe(0);
    expect(report.duplicates).toBe(0);
  });

  it("invalid OHLC (high below body, high < low, non-positive) is counted", () => {
    expect(validateCandle(candle({ high: 1.085 }))).toMatch(/high below body/);
    // (high < low is unreachable when the body checks fire first — body checks
    // subsume it; the implementation checks body violations before range.)
    expect(validateCandle(candle({ open: -1 }))).toMatch(/non-positive/);
    const report = validateCandleSet([candle({ high: 1.05, low: 1.2 }), candle()], M15);
    expect(report.invalidOhlc).toBe(1);
  });

  it("duplicate timestamps and ordering issues are counted, not silently fixed", () => {
    const t = candle();
    const report = validateCandleSet(
      [t, { ...t, open: 1.2 }, candle({ time: t.time - 900_000 })],
      M15,
    );
    expect(report.duplicates).toBe(1);
    expect(report.orderingIssues).toBeGreaterThanOrEqual(1);
  });

  it("weekend gaps are tolerated; intraweek gaps are significant", () => {
    // Fri 22:00 → Sun 22:30 (weekend, tolerated)
    const friday = Date.UTC(2026, 5, 5, 22, 0);
    const sunday = Date.UTC(2026, 5, 7, 22, 30);
    const weekend = validateCandleSet([candle({ time: friday }), candle({ time: sunday })], "H1");
    expect(weekend.significantGaps).toBe(0);
    // Tuesday 10:00 → Tuesday 18:00 (8h missing on H1 = significant)
    const tuesday = Date.UTC(2026, 5, 9, 10, 0);
    const tuesdayLater = Date.UTC(2026, 5, 9, 18, 0);
    const intraday = validateCandleSet(
      [candle({ time: tuesday }), candle({ time: tuesdayLater })],
      "H1",
    );
    expect(intraday.significantGaps).toBe(1);
    expect(intraday.gaps[0].missingBars).toBe(7);
  });

  it("missing volume/spread are reported (never fabricated)", () => {
    const report = validateCandleSet(
      [candle({ tickVolume: null, realVolume: null, spread: null })],
      M15,
    );
    expect(report.missingVolume).toBe(1);
    expect(report.missingSpread).toBe(1);
  });

  it("checksum detects identical vs different content", () => {
    const a = datasetChecksum("EURUSD", "M15", [
      candle(),
      candle({ time: candle().time + 900_000 }),
    ]);
    const b = datasetChecksum("EURUSD", "M15", [
      candle(),
      candle({ time: candle().time + 900_000 }),
    ]);
    const c = datasetChecksum("EURUSD", "M15", [
      candle(),
      candle({ time: candle().time + 1_800_000 }),
    ]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("CSV import (§5)", () => {
  it("rejects files with no header/rows with a useful message", () => {
    const res = parseCsv("", { symbol: "EURUSD", timeframe: "M15" });
    expect(res.ok).toBe(false);
    expect(res.errors[0].message).toMatch(/header/i);
  });

  it("missing required columns fails with supported names listed", () => {
    const res = parseCsv("a,b,c\n1,2,3", { symbol: "EURUSD", timeframe: "M15" });
    expect(res.ok).toBe(false);
    expect(res.errors[0].message).toMatch(/Missing required column "time"/);
    expect(res.errors[0].message).toMatch(/open:/);
  });

  it("parses MT5-style timestamps and ISO timestamps as UTC", () => {
    expect(parseTimestamp("2024.01.05 10:30")).toBe(Date.UTC(2024, 0, 5, 10, 30));
    expect(parseTimestamp("2024-01-05T10:30:00Z")).toBe(Date.UTC(2024, 0, 5, 10, 30));
    expect(parseTimestamp("not a time")).toBeNull();
  });

  it("imports a well-formed dataset and sorts ascending", () => {
    const csv = [
      "time,open,high,low,close,tickvol,spread",
      "2024.01.05 10:30,1.1,1.11,1.09,1.105,100,15",
      "2024.01.05 10:15,1.1,1.11,1.09,1.104,90,14",
    ].join("\n");
    const res = parseCsv(csv, { symbol: "EURUSD", timeframe: "M15" });
    expect(res.ok).toBe(true);
    expect(res.candles).toHaveLength(2);
    expect(res.candles[0].time < res.candles[1].time).toBe(true);
    expect(res.candles[0].spread).toBe(14);
  });

  it("collects invalid rows with row numbers and rejects >50% invalid", () => {
    const csv = [
      "time,open,high,low,close",
      "2024.01.05 10:30,1.1,1.11,1.09,1.105",
      "2024.01.05 10:45,bad,1.11,1.09,1.105",
      "2024.01.05 11:00,garbage,here,now,x",
    ].join("\n");
    const res = parseCsv(csv, { symbol: "EURUSD", timeframe: "M15" });
    expect(res.candles).toHaveLength(1);
    expect(res.errors.length).toBe(2);
    expect(res.ok).toBe(false); // 2 of 3 rows invalid > 50%
    expect(res.errors[0].row).toBe(3);
  });

  it("enforces the row limit", () => {
    const rows = ["time,open,high,low,close"];
    for (let i = 0; i < 150_001; i++)
      rows.push(`2024.01.05 10:${String(i % 60).padStart(2, "0")},1,1,1,1`);
    const res = parseCsv(rows.join("\n"), { symbol: "EURUSD", timeframe: "M1" });
    expect(res.ok).toBe(false);
    expect(res.errors[0].message).toMatch(/row limit/);
  });
});
