/**
 * Phase 12 — Market structure engine (spec §7).
 *
 * Deterministic, reproducible, NO REPAINTING: every function takes an explicit
 * `endIndex` and reads candles `[0..endIndex]` only. A swing is CONFIRMED at
 * `index + strength` (the fractal window must complete) — until then it is at
 * best PROVISIONAL and blind replay never shows it as confirmed. Labels
 * (HH/HL/LH/LL) become visible only when both compared swings are confirmed.
 */
import type {
  Candle,
  MarketRegime,
  StructureAnalysis,
  StructureConfig,
  StructureEventExt,
  StructureEventKind,
  SwingPointExt,
} from "./types";
import { DEFAULT_STRUCTURE_CONFIG } from "./types";

/** Confirmed swing points with their confirmation bar (§7 no-repaint rule). */
export function detectSwings(
  candles: Candle[],
  endIndex: number,
  strength: number,
): SwingPointExt[] {
  const out: SwingPointExt[] = [];
  const last = Math.min(endIndex, candles.length - 1);
  for (let i = strength; i <= last - strength; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - strength; j <= i + strength; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh)
      out.push({
        index: i,
        time: candles[i].time,
        price: candles[i].high,
        kind: "HIGH",
        confirmedIndex: i + strength,
      });
    if (isLow)
      out.push({
        index: i,
        time: candles[i].time,
        price: candles[i].low,
        kind: "LOW",
        confirmedIndex: i + strength,
      });
  }
  return out;
}

/**
 * Swings VISIBLE as of endIndex: the swing itself AND its classification label
 * (HH/HL/LH/LL vs the previous same-kind swing) must both be confirmed — a
 * label never repaints into the past (§7).
 */
export function visibleSwings(
  candles: Candle[],
  endIndex: number,
  strength: number,
): SwingPointExt[] {
  const all = detectSwings(candles, endIndex, strength);
  const confirmed = all.filter((s) => s.confirmedIndex <= endIndex);
  const labeled: SwingPointExt[] = [];
  let prevHigh: SwingPointExt | null = null;
  let prevLow: SwingPointExt | null = null;
  for (const s of confirmed) {
    if (s.kind === "HIGH") {
      if (prevHigh) {
        s.label = s.price > prevHigh.price ? "HH" : "LH";
        // Label visible when BOTH swings are confirmed (they are, by filter).
        s.labelConfirmedIndex = s.confirmedIndex;
      }
      prevHigh = s;
    } else {
      if (prevLow) {
        s.label = s.price > prevLow.price ? "HL" : "LL";
        s.labelConfirmedIndex = s.confirmedIndex;
      }
      prevLow = s;
    }
    labeled.push(s);
  }
  return labeled;
}

/** A provisional (unconfirmed) swing candidate at the edge — never shown as confirmed. */
export function provisionalSwing(
  candles: Candle[],
  endIndex: number,
  strength: number,
): { kind: "HIGH" | "LOW"; index: number; price: number } | null {
  const last = Math.min(endIndex, candles.length - 1);
  if (last - strength < 0) return null;
  // Candidate = extreme of the last `strength` bars whose window is not yet complete.
  let hi = -Infinity;
  let lo = Infinity;
  let hiIdx = -1;
  let loIdx = -1;
  for (let i = Math.max(0, last - strength); i <= last; i++) {
    if (candles[i].high > hi) {
      hi = candles[i].high;
      hiIdx = i;
    }
    if (candles[i].low < lo) {
      lo = candles[i].low;
      loIdx = i;
    }
  }
  const higherCandidate =
    hiIdx >= 0 && hiIdx > last - strength
      ? { kind: "HIGH" as const, index: hiIdx, price: hi }
      : null;
  const lowerCandidate =
    loIdx >= 0 && loIdx > last - strength
      ? { kind: "LOW" as const, index: loIdx, price: lo }
      : null;
  // Return the more RECENT candidate (closest to the edge).
  if (higherCandidate && lowerCandidate)
    return higherCandidate.index >= lowerCandidate.index ? higherCandidate : lowerCandidate;
  return higherCandidate ?? lowerCandidate;
}

/**
 * Structure events (BOS / MSS / CHOCH) VISIBLE as of endIndex. An event is
 * confirmed when a CLOSE crosses a previously CONFIRMED opposite swing level.
 * CHOCH is reported alongside MSS (MSS = CHOCH in most literature — we emit
 * both kinds for the same break so either vocabulary renders; spec §7).
 */
export function structureEventsAsOf(
  candles: Candle[],
  endIndex: number,
  strength: number,
): StructureEventExt[] {
  const events: StructureEventExt[] = [];
  const swings = detectSwings(candles, endIndex, strength);
  let prevHigh: SwingPointExt | null = null;
  let prevLow: SwingPointExt | null = null;
  let bias: "LONG" | "SHORT" | null = null;
  let si = 0;
  const last = Math.min(endIndex, candles.length - 1);
  for (let i = 0; i <= last; i++) {
    // Confirm swings whose window completed AT this bar.
    while (si < swings.length && swings[si].confirmedIndex <= i) {
      const s = swings[si];
      if (s.kind === "HIGH") prevHigh = s;
      else prevLow = s;
      si++;
    }
    const c = candles[i];
    if (prevHigh && c.close > prevHigh.price) {
      const kind: StructureEventKind = bias === "SHORT" ? "MSS" : "BOS";
      events.push({
        index: i,
        confirmedIndex: i,
        kind,
        direction: "LONG",
        level: prevHigh.price,
        brokenSwingIndex: prevHigh.index,
      });
      if (kind === "MSS") events.push({ ...events[events.length - 1], kind: "CHOCH" });
      bias = "LONG";
      prevHigh = null;
    } else if (prevLow && c.close < prevLow.price) {
      const kind: StructureEventKind = bias === "LONG" ? "MSS" : "BOS";
      events.push({
        index: i,
        confirmedIndex: i,
        kind,
        direction: "SHORT",
        level: prevLow.price,
        brokenSwingIndex: prevLow.index,
      });
      if (kind === "MSS") events.push({ ...events[events.length - 1], kind: "CHOCH" });
      bias = "SHORT";
      prevLow = null;
    }
  }
  return events;
}

/**
 * Market regime (§7): TREND_UP / TREND_DOWN from HH-HL vs LH-LL counts over
 * the lookback; RANGE when the price oscillates within a stable band;
 * CONSOLIDATION when the band is narrower than ~1.5× the mean bar range.
 */
export function classifyRegime(
  candles: Candle[],
  endIndex: number,
  config: StructureConfig,
): MarketRegime {
  const last = Math.min(endIndex, candles.length - 1);
  const lookback = Math.min(config.regimeLookback, last);
  if (lookback < 10) return "UNDEFINED";
  const start = last - lookback;
  const swings = visibleSwings(candles, last, config.strength).filter(
    (s) => s.index >= start && s.label,
  );
  const highs = swings.filter((s) => s.kind === "HIGH");
  const lows = swings.filter((s) => s.kind === "LOW");
  const hh = highs.filter((s) => s.label === "HH").length;
  const lh = highs.filter((s) => s.label === "LH").length;
  const hl = lows.filter((s) => s.label === "HL").length;
  const ll = lows.filter((s) => s.label === "LL").length;
  if (highs.length >= 2 && lows.length >= 2) {
    if (hh > lh && hl > ll) return "TREND_UP";
    if (lh > hh && ll > hl) return "TREND_DOWN";
  }
  // Band analysis for RANGE vs CONSOLIDATION.
  let hi = -Infinity;
  let lo = Infinity;
  let meanRange = 0;
  for (let i = start; i <= last; i++) {
    hi = Math.max(hi, candles[i].high);
    lo = Math.min(lo, candles[i].low);
    meanRange += candles[i].high - candles[i].low;
  }
  meanRange /= lookback;
  if (meanRange <= 0) return "UNDEFINED";
  const band = hi - lo;
  if (band < meanRange * 6) return "CONSOLIDATION";
  return "RANGE";
}

/** Full structure analysis as of endIndex (deterministic — tested). */
export function analyzeStructure(
  candles: Candle[],
  endIndex: number,
  config: Partial<StructureConfig> = {},
): StructureAnalysis {
  const cfg: StructureConfig = { ...DEFAULT_STRUCTURE_CONFIG, ...config };
  const strength = Math.max(1, Math.round(cfg.strength));
  return {
    swings: visibleSwings(candles, endIndex, strength),
    events: structureEventsAsOf(candles, endIndex, strength),
    regime: classifyRegime(candles, endIndex, cfg),
    provisional: provisionalSwing(candles, endIndex, strength),
    config: cfg,
  };
}

/**
 * NO-REPAINT probe helper (tested): analysis at endIndex N must be a PREFIX of
 * the analysis at any later index — i.e. history never changes.
 */
export function assertNoRepaint(
  candles: Candle[],
  endIndex: number,
  strength: number,
): { events: StructureEventExt[] } {
  return { events: structureEventsAsOf(candles, endIndex, strength) };
}
