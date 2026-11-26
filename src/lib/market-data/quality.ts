/**
 * Phase 16 — Data quality engine (spec §11) & freshness engine (spec §12).
 * Pure + deterministic. Every rejection/correction carries a reason; genuine
 * market-closure gaps are NEVER auto-discarded as errors (§11).
 */
import type { Candle } from "./timeframes";
import { timeframeMinutes, type Timeframe } from "./timeframes";

// ─── §11 Quality validation ──────────────────────────────────────────────────

export type QualityStatus =
  "VALID" | "VALID_WITH_WARNINGS" | "INVALID" | "INCOMPLETE" | "STALE" | "INSUFFICIENT_DATA";

export interface QualityIssue {
  candleIndex: number | null;
  field: string;
  severity: "ERROR" | "WARNING";
  reason: string;
}

export interface QualityReport {
  status: QualityStatus;
  issues: QualityIssue[];
  duplicates: number;
  outOfOrder: number;
  missingIntervals: number;
  abnormalJumps: number;
  zeroVolume: number;
  note: string;
}

const MAX_JUMP_PERCENT = 15; // single-candle move beyond this is suspicious (statistical, not fatal)
const MAX_GAP_MULTIPLIER = 6; // gap > 6 × timeframe = abnormal (weekends handled by caller context)

function finitePositive(v: number): boolean {
  return Number.isFinite(v) && v > 0;
}

/**
 * Validate a candle series (chronological, ascending). OHLC integrity,
 * timestamps, duplicates, gaps, statistical anomalies (§11). Returns status
 * + full issue list with reasons; a series with only warnings is
 * VALID_WITH_WARNINGS; errors → INVALID.
 */
export function validateCandles(
  candles: Candle[],
  tf: Timeframe,
  opts: { closureGapMinutes?: number[] } = {},
): QualityReport {
  const issues: QualityIssue[] = [];
  let duplicates = 0;
  let outOfOrder = 0;
  let missingIntervals = 0;
  let abnormalJumps = 0;
  let zeroVolume = 0;
  const note =
    "Genuine market-closure gaps (weekend/holiday) are NOT counted as errors when declared via closureGapMinutes (§11).";

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const idx = i;
    // Price integrity (§11).
    for (const [field, v] of [
      ["open", c.open],
      ["high", c.high],
      ["low", c.low],
      ["close", c.close],
    ] as const) {
      if (!Number.isFinite(v))
        issues.push({
          candleIndex: idx,
          field,
          severity: "ERROR",
          reason: `${field} is not a finite number (NaN/Inf)`,
        });
      else if (v <= 0)
        issues.push({
          candleIndex: idx,
          field,
          severity: "ERROR",
          reason: `${field} must be positive (${v})`,
        });
    }
    if (finitePositive(c.high) && finitePositive(c.low)) {
      if (c.high < c.low)
        issues.push({
          candleIndex: idx,
          field: "high/low",
          severity: "ERROR",
          reason: `high ${c.high} < low ${c.low}`,
        });
    }
    if (Number.isFinite(c.high) && Number.isFinite(c.open) && c.high < c.open)
      issues.push({
        candleIndex: idx,
        field: "high/open",
        severity: "ERROR",
        reason: `high ${c.high} < open ${c.open}`,
      });
    if (Number.isFinite(c.high) && Number.isFinite(c.close) && c.high < c.close)
      issues.push({
        candleIndex: idx,
        field: "high/close",
        severity: "ERROR",
        reason: `high ${c.high} < close ${c.close}`,
      });
    if (Number.isFinite(c.low) && Number.isFinite(c.open) && c.low > c.open)
      issues.push({
        candleIndex: idx,
        field: "low/open",
        severity: "ERROR",
        reason: `low ${c.low} > open ${c.open}`,
      });
    if (Number.isFinite(c.low) && Number.isFinite(c.close) && c.low > c.close)
      issues.push({
        candleIndex: idx,
        field: "low/close",
        severity: "ERROR",
        reason: `low ${c.low} > close ${c.close}`,
      });
    if (c.volume != null && Number.isFinite(c.volume) && c.volume === 0) {
      zeroVolume++;
      issues.push({
        candleIndex: idx,
        field: "volume",
        severity: "WARNING",
        reason: "zero volume (provider may omit volume)",
      });
    }
    // Timestamp integrity (§11).
    if (!(c.time instanceof Date) || Number.isNaN(c.time.getTime())) {
      issues.push({
        candleIndex: idx,
        field: "time",
        severity: "ERROR",
        reason: "invalid timestamp",
      });
      continue;
    }
    if (i > 0) {
      const prev = candles[i - 1];
      const dtMin = (c.time.getTime() - prev.time.getTime()) / 60_000;
      if (dtMin < 0) {
        outOfOrder++;
        issues.push({
          candleIndex: idx,
          field: "time",
          severity: "ERROR",
          reason: `out of order (−${Math.abs(dtMin)}min vs previous)`,
        });
      } else if (dtMin === 0) {
        duplicates++;
        issues.push({
          candleIndex: idx,
          field: "time",
          severity: "ERROR",
          reason: `duplicate timestamp ${c.time.toISOString()}`,
        });
      } else {
        const expected = timeframeMinutes(tf);
        const declaredClosures = opts.closureGapMinutes ?? [];
        const isClosureGap = declaredClosures.some(
          (gap) => Math.abs(dtMin - gap) <= Math.max(60, expected * 0.5),
        );
        if (dtMin > expected * 1.5 && dtMin > expected * MAX_GAP_MULTIPLIER && !isClosureGap) {
          missingIntervals++;
          issues.push({
            candleIndex: idx,
            field: "time",
            severity: "WARNING",
            reason: `gap ${Math.round(dtMin)}min (> ${MAX_GAP_MULTIPLIER}× ${tf}; possible missing candles or provider outage)`,
          });
        }
      }
    }
    // Statistical anomaly: abnormal price jump vs the previous close (§11).
    if (
      i > 0 &&
      Number.isFinite(c.close) &&
      Number.isFinite(candles[i - 1].close) &&
      candles[i - 1].close > 0
    ) {
      const move = (Math.abs(c.close - candles[i - 1].close) / candles[i - 1].close) * 100;
      if (move > MAX_JUMP_PERCENT) {
        abnormalJumps++;
        issues.push({
          candleIndex: idx,
          field: "close",
          severity: "WARNING",
          reason: `abnormal ${move.toFixed(1)}% move vs previous close — verify provider data`,
        });
      }
    }
  }
  const errors = issues.filter((i) => i.severity === "ERROR").length;
  const warnings = issues.length - errors;
  let status: QualityStatus;
  if (candles.length === 0) status = "INSUFFICIENT_DATA";
  else if (errors > 0) status = "INVALID";
  else if (candles.length < 5) status = "INSUFFICIENT_DATA";
  else if (warnings > 0) status = "VALID_WITH_WARNINGS";
  else status = "VALID";
  return {
    status,
    issues,
    duplicates,
    outOfOrder,
    missingIntervals,
    abnormalJumps,
    zeroVolume,
    note,
  };
}

/** INCOMPLETE / STALE classification for a single current candle/quote (§11/§12). */
export function classifyCurrent(
  lastCandleCloseMs: number | null,
  tf: Timeframe,
  nowMs: number = Date.now(),
): { status: QualityStatus; complete: boolean; stale: boolean } {
  if (lastCandleCloseMs == null)
    return { status: "INSUFFICIENT_DATA", complete: false, stale: true };
  const intervalMs = timeframeMinutes(tf) * 60_000;
  const complete = lastCandleCloseMs + intervalMs <= nowMs; // bucket boundary passed
  const stale = nowMs - lastCandleCloseMs > intervalMs * 4;
  return { status: stale ? "STALE" : complete ? "VALID" : "INCOMPLETE", complete, stale };
}

// ─── §12 Freshness engine ────────────────────────────────────────────────────

export type FreshnessClass = "LIVE" | "FRESH" | "DELAYED" | "STALE" | "DISCONNECTED" | "UNKNOWN";

export interface FreshnessInput {
  lastSuccessMs: number | null;
  nowMs: number;
  /** Timeframe-aware expectation: quotes ~realtime; candles ≤ tf interval. */
  expectedIntervalMs: number;
  connected: boolean;
}

export interface FreshnessThresholds {
  liveMs: number; // ≤ → LIVE
  freshMs: number; // ≤ → FRESH
  delayedMs: number; // ≤ → DELAYED
  staleMs: number; // ≤ → STALE (beyond → STALE)
}

/** Timeframe-aware default thresholds (§12 configurable). */
export function defaultThresholds(expectedIntervalMs: number): FreshnessThresholds {
  const base = Math.max(15_000, Math.min(expectedIntervalMs, 5 * 60_000));
  return { liveMs: base, freshMs: base * 4, delayedMs: base * 12, staleMs: base * 60 };
}

export function classifyFreshness(
  input: FreshnessInput,
  thresholds?: FreshnessThresholds,
): { freshness: FreshnessClass; ageMs: number | null; thresholds: FreshnessThresholds } {
  const th = thresholds ?? defaultThresholds(input.expectedIntervalMs);
  if (!input.connected)
    return {
      freshness: "DISCONNECTED",
      ageMs: input.lastSuccessMs != null ? input.nowMs - input.lastSuccessMs : null,
      thresholds: th,
    };
  if (input.lastSuccessMs == null) return { freshness: "UNKNOWN", ageMs: null, thresholds: th };
  const age = input.nowMs - input.lastSuccessMs;
  const freshness: FreshnessClass =
    age <= th.liveMs
      ? "LIVE"
      : age <= th.freshMs
        ? "FRESH"
        : age <= th.delayedMs
          ? "DELAYED"
          : "STALE";
  return { freshness, ageMs: age, thresholds: th };
}

/** Downstream guard (§12): risk-sensitive consumers call this to REJECT stale data. */
export function isUsableForRisk(freshness: FreshnessClass, quality: QualityStatus): boolean {
  return (
    (freshness === "LIVE" || freshness === "FRESH") &&
    (quality === "VALID" || quality === "VALID_WITH_WARNINGS")
  );
}
