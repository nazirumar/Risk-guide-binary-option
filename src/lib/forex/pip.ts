/**
 * Phase 3 — Pip & pipette calculator.
 *
 * All geometry comes from the instrument specification — nothing about
 * 5-digit majors, 3-digit JPY pairs or 2-digit metals is hardcoded here.
 * The classic examples the spec demands:
 *
 *   EURUSD  entry 1.08500 → exit 1.08600, pipSize 0.0001 → 10 pips
 *   USDJPY  entry 150.000 → exit 150.100, pipSize 0.01   → 10 pips
 *
 * Every function uses Decimal arithmetic on the price difference, then
 * divides by the Decimal-ized pip size — no float subtraction noise.
 * Inputs accept `Decimal | number | string` (MoneyLike, mirroring the
 * src/lib/calc conventions) because Prisma NUMERIC columns arrive as
 * Decimal while tests/APIs often carry strings.
 */
import Decimal from "decimal.js";
import type { ForexInstrumentSpec } from "./instrument-spec";

/** Anything a price can arrive as at a boundary. */
export type PriceLike = Decimal | number | string;

/** Parse a price input to Decimal; null when it is not a valid finite number. */
export function toDecimal(value: PriceLike): Decimal | null {
  let d: Decimal;
  try {
    d = value instanceof Decimal ? value : new Decimal(value);
  } catch {
    return null; // unparseable boundary input — callers return structured errors
  }
  return d.isFinite() ? d : null;
}

/** Force Decimal (throws only on NaN/Infinity inputs — engine callers validate first). */
function d(value: PriceLike): Decimal {
  const parsed = toDecimal(value);
  if (parsed === null) throw new Error(`Non-finite price input: ${String(value)}`);
  return parsed;
}

// ─── Distances (direction-blind magnitudes) ──────────────────────────────────

/**
 * Absolute distance between two prices in PIPS.
 *   EURUSD 1.08500→1.08600 (pipSize 0.0001) → 10
 *   USDJPY 150.000→150.100 (pipSize 0.01)   → 10
 */
export function pipDistance(entry: PriceLike, exit: PriceLike, spec: ForexInstrumentSpec): Decimal {
  const diff = d(exit).minus(d(entry)).abs();
  return diff.div(spec.pipSize);
}

/** Absolute distance in PIPETTES (1 pip = 10 pipettes by spec definition). */
export function pipetteDistance(
  entry: PriceLike,
  exit: PriceLike,
  spec: ForexInstrumentSpec,
): Decimal {
  return pipDistance(entry, exit, spec).times(10);
}

/** Absolute price distance (quote-currency price units). */
export function priceDistance(entry: PriceLike, exit: PriceLike): Decimal {
  return d(exit).minus(d(entry)).abs();
}

// ─── Direction-aware movement (signed) ───────────────────────────────────────

/** Signed price movement of a position: LONG exit−entry, SHORT entry−exit. */
export function positionPriceMovement(
  entry: PriceLike,
  exit: PriceLike,
  direction: "LONG" | "SHORT",
): Decimal {
  const raw = d(exit).minus(d(entry));
  return direction === "LONG" ? raw : raw.negated();
}

/**
 * Signed pip movement of a position.
 *   LONG  +10 pips  → position moved 10 pips in the trader's favor
 *   SHORT +10 pips  → ditto for the short side
 * Negative = adverse movement. Direction-blind magnitude: pipDistance().
 */
export function positionPipMovement(
  entry: PriceLike,
  exit: PriceLike,
  direction: "LONG" | "SHORT",
  spec: ForexInstrumentSpec,
): Decimal {
  return positionPriceMovement(entry, exit, direction).div(spec.pipSize);
}

/** Signed pipette movement of a position. */
export function positionPipetteMovement(
  entry: PriceLike,
  exit: PriceLike,
  direction: "LONG" | "SHORT",
  spec: ForexInstrumentSpec,
): Decimal {
  return positionPipMovement(entry, exit, direction, spec).times(10);
}

// ─── Price ⇄ pip translation ─────────────────────────────────────────────────

/** Convert a pip count into a price offset (pips × pipSize), signed input ok. */
export function pipsToPriceOffset(pips: PriceLike, spec: ForexInstrumentSpec): Decimal {
  return d(pips).times(spec.pipSize);
}

/**
 * Target price `pips` away from `entry` in a direction:
 *   LONG  +20 pips from 1.08500 → 1.08700
 *   SHORT +20 pips from 1.08500 → 1.08300
 */
export function priceAtPips(
  entry: PriceLike,
  pips: PriceLike,
  direction: "LONG" | "SHORT",
  spec: ForexInstrumentSpec,
): Decimal {
  const offset = d(pips).times(spec.pipSize);
  return direction === "LONG" ? d(entry).plus(offset) : d(entry).minus(offset);
}

/**
 * Snap a price onto the broker tick grid (multiples of tickSize), rounding
 * to the NEAREST tick. Returns the snapped price and whether it moved.
 * Used ONLY for engine-computed prices (R:R targets); user-supplied SL/TP
 * are validated as-given and never silently modified (spec §8).
 */
export function snapToTick(
  price: PriceLike,
  spec: ForexInstrumentSpec,
): { price: Decimal; snapped: boolean; original: Decimal } {
  const p = d(price);
  const ticks = p.div(spec.tickSize);
  const rounded = ticks.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const snappedPrice = rounded.times(spec.tickSize);
  return { price: snappedPrice, snapped: !snappedPrice.equals(p), original: p };
}

/** Round a price to the instrument's quote precision (display / persistence). */
export function roundToPrecision(price: PriceLike, spec: ForexInstrumentSpec): Decimal {
  return d(price).toDecimalPlaces(spec.pricePrecision, Decimal.ROUND_HALF_UP);
}
