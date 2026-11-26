/**
 * Phase 11 — Historical data quality validation (spec §4).
 *
 * Pure + deterministic. Reports problems; NEVER fabricates candles. Weekend
 * gaps are EXPECTED for FX majors (closures Fri 22:00 UTC → Sun 22:00 UTC) and
 * configurable. The report is stored with the dataset (provenance) and shown
 * BEFORE a backtest runs.
 */
import type { Candle, Timeframe } from "./types";
import { TIMEFRAME_MINUTES } from "./types";

export interface DataQualityReport {
  candleCount: number;
  fromDate: string | null;
  toDate: string | null;
  invalidOhlc: number;
  duplicates: number;
  orderingIssues: number;
  gaps: { from: string; to: string; missingBars: number }[];
  /** Gaps OUTSIDE weekend tolerance (real missing data). */
  significantGaps: number;
  missingVolume: number;
  missingSpread: number;
  completenessPercent: number | null;
  timezoneNote: string;
}

const WEEKEND_TOLERANCE_BARS: Record<Timeframe, number> = {
  M1: 120,
  M5: 30,
  M15: 10,
  M30: 5,
  H1: 3,
  H4: 1,
  D1: 2,
  W1: 0,
};

function isWeekendGap(from: number, to: number): boolean {
  // FX majors close Fri 21:00-22:00 UTC and reopen Sun 21:00-22:00 UTC.
  const fd = new Date(from);
  const td = new Date(to);
  return fd.getUTCDay() === 5 && td.getUTCDay() === 0 && td.getTime() - from < 62 * 3600_000;
}

/** Single-candle validation: OHLC sanity + numeric finiteness. */
export function validateCandle(c: Candle): string | null {
  const nums = [c.open, c.high, c.low, c.close];
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) return "non-finite or non-positive price";
  if (c.high < Math.max(c.open, c.close) - 1e-12) return "high below body";
  if (c.low > Math.min(c.open, c.close) + 1e-12) return "low above body";
  if (c.high < c.low - 1e-12) return "high < low";
  if (!Number.isFinite(c.time) || c.time < 0) return "invalid timestamp";
  return null;
}

/**
 * Full dataset validation. Candles MUST be sorted ascending (ordering issues
 * are counted, not silently fixed — the caller may sort and re-validate).
 */
export function validateCandleSet(candles: Candle[], timeframe: Timeframe): DataQualityReport {
  const report: DataQualityReport = {
    candleCount: candles.length,
    fromDate: candles.length ? new Date(candles[0].time).toISOString() : null,
    toDate: candles.length ? new Date(candles[candles.length - 1].time).toISOString() : null,
    invalidOhlc: 0,
    duplicates: 0,
    orderingIssues: 0,
    gaps: [],
    significantGaps: 0,
    missingVolume: 0,
    missingSpread: 0,
    completenessPercent: null,
    timezoneNote: "All timestamps are interpreted as UTC epoch milliseconds.",
  };

  let prevTime: number | null = null;
  const seen = new Set<number>();
  const expectedMs = TIMEFRAME_MINUTES[timeframe] * 60_000;
  const weekendTolerance = WEEKEND_TOLERANCE_BARS[timeframe];

  for (const c of candles) {
    if (validateCandle(c) !== null) report.invalidOhlc++;
    if (seen.has(c.time)) report.duplicates++;
    seen.add(c.time);
    if (c.tickVolume == null && c.realVolume == null) report.missingVolume++;
    if (c.spread == null) report.missingSpread++;
    if (prevTime != null && c.time <= prevTime) report.orderingIssues++;
    if (prevTime != null && c.time - prevTime > expectedMs * 1.5) {
      const missingBars = Math.round((c.time - prevTime) / expectedMs) - 1;
      report.gaps.push({
        from: new Date(prevTime).toISOString(),
        to: new Date(c.time).toISOString(),
        missingBars,
      });
      if (!isWeekendGap(prevTime, c.time) && missingBars > weekendTolerance) {
        report.significantGaps++;
      }
    }
    prevTime = c.time;
  }

  if (candles.length > 0 && timeframe !== "W1") {
    const spanMs = candles[candles.length - 1].time - candles[0].time;
    const expectedBars = Math.floor(spanMs / expectedMs) + 1;
    report.completenessPercent = Math.round((candles.length / expectedBars) * 1000) / 10;
  }

  return report;
}

/** Stable content checksum for dataset dedupe (§18 idempotency). */
export function datasetChecksum(symbol: string, timeframe: string, candles: Candle[]): string {
  // Cheap rolling checksum over first/last/count + sampled prices — enough to
  // detect identical re-uploads without hashing every byte.
  const first = candles[0];
  const last = candles[candles.length - 1];
  const parts = [
    symbol.toUpperCase(),
    timeframe,
    candles.length,
    first ? `${first.time}:${first.open}:${first.close}` : "empty",
    last ? `${last.time}:${last.open}:${last.close}` : "",
    candles.length > 2 ? `${candles[Math.floor(candles.length / 2)].time}` : "",
  ];
  let h = 0;
  const s = parts.join("|");
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return `${(h >>> 0).toString(16)}-${candles.length}`;
}
