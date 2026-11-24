/**
 * Phase 3 — Professional position sizing engine (spec §7).
 *
 * Two risk modes over a user-selected account basis:
 *   A. Percentage  — riskAmount = basis × riskPct / 100
 *   B. Fixed cash  — riskAmount = fixedCashRisk
 *
 * Core formula (Decimal arithmetic throughout):
 *
 *   theoreticalLots = riskAmount / (stopLossPips × pipValuePerLot + costsPerLot)
 *
 * Broker volume normalization floors the theoretical lots DOWN onto the
 * broker grid {min, min+step, …, max}. Rounding UP is forbidden: it would
 * push estimated actual risk beyond the configured budget. When even the
 * broker minimum lot would exceed the permitted risk, the trade proposal is
 * REJECTED with an explanation — the engine never bumps volume up to min.
 *
 * The pip value arrives through the FxRateProvider data interface; when
 * conversion to the account currency is unavailable, sizing fails loudly
 * (PIP_VALUE_UNAVAILABLE) instead of estimating with a guessed rate.
 */
import Decimal from "decimal.js";
import type { ForexInstrumentSpec } from "./instrument-spec";
import { pipDistance, priceDistance, toDecimal, type PriceLike } from "./pip";
import { calculatePipValue, type VolumeLike } from "./pip-value";
import type { FxRateProvider, ConvertOptions, ConversionWarning } from "./fx-rates";

export type RiskBasis = "BALANCE" | "EQUITY";

export interface PositionSizingInput {
  symbol: string;
  /** Resolved instrument specification (resolveInstrumentSpec). */
  spec: ForexInstrumentSpec;
  /** User-selected risk basis and its value (account currency). */
  basis: RiskBasis;
  basisValue: PriceLike;
  /** Mode A: risk percentage of basis (0 < pct ≤ 100). Mutually exclusive with fixedCashRisk. */
  riskPercentage?: PriceLike;
  /** Mode B: fixed cash risk (account currency). Mutually exclusive with riskPercentage. */
  fixedCashRisk?: PriceLike;
  entryPrice: PriceLike;
  stopLossPrice: PriceLike;
  /** Round-turn trading cost per standard lot, account currency. Defaults from spec commission. */
  estimatedCostsPerLot?: PriceLike | null;
  accountCurrency: string;
  rateProvider: FxRateProvider;
  /** Below this many pips the stop is flagged as suspiciously tight. Default 2. */
  minStopDistancePips?: number;
  /** Conversion staleness options, passed through to the rate engine. */
  rateOptions?: ConvertOptions;
}

export type SizingErrorCode =
  | "INVALID_INPUT"
  | "AMBIGUOUS_RISK_MODE"
  | "NO_RISK_MODE"
  | "INVALID_ENTRY"
  | "INVALID_STOP_LOSS"
  | "STOP_EQUALS_ENTRY"
  | "PIP_VALUE_UNAVAILABLE"
  | "MIN_LOT_EXCEEDS_RISK"
  | "MAX_LOT_EXCEEDED"
  | "INVALID_SPEC";

export interface SizingError {
  code: SizingErrorCode;
  message: string;
  /** Extra detail for UI explanation (e.g. min-lot rejection math). */
  details?: Record<string, string>;
}

export type SizingWarningCode =
  | ConversionWarning["code"]
  | "TINY_STOP_DISTANCE"
  | "MAX_LOT_APPLIED"
  | "COSTS_UNKNOWN"
  | "ESTIMATED_RISK";

export interface SizingWarning {
  code: SizingWarningCode;
  message: string;
}

export interface PositionSizingSuccess {
  ok: true;
  symbol: string;
  /** Which account basis the user selected and the value used. */
  riskBasis: RiskBasis;
  basisValue: Decimal;
  /** Mode A percentage (null for fixed-cash mode). */
  riskPercentage: Decimal | null;
  /** Intended cash risk in ACCOUNT currency (the budget). */
  intendedRiskAmount: Decimal;
  entryPrice: Decimal;
  stopLossPrice: Decimal;
  /** |entry − SL| in price units and in pips. */
  stopLossDistancePrice: Decimal;
  stopLossDistancePips: Decimal;
  /** Pip value per 1.0 standard lot in ACCOUNT currency + conversion provenance. */
  pipValuePerLot: Decimal;
  pipValuePerLotQuote: Decimal;
  conversionPath: string[];
  conversionEstimated: boolean;
  conversionStale: boolean;
  /** Round-turn cost per lot used (account currency). */
  estimatedCostsPerLot: Decimal;
  /** Risk ÷ (pips × pipValue + costs) BEFORE broker normalization. */
  theoreticalLots: Decimal;
  /** Theoretical lots floored DOWN onto the broker volume grid. */
  normalizedLots: Decimal;
  /** normalizedLots × (pips × pipValuePerLot + costs) — what the trade would really risk. */
  estimatedActualRisk: Decimal;
  /** estimatedActualRisk ÷ basisValue — always ≤ the requested percentage. */
  estimatedActualRiskPercentage: Decimal;
  /** intendedRisk − estimatedActualRisk (≥ 0 after floor normalization). */
  remainingRiskBudget: Decimal;
  warnings: SizingWarning[];
}

export type PositionSizingResult =
  PositionSizingSuccess | { ok: false; errors: SizingError[]; warnings: SizingWarning[] };

// ─── Broker volume grid ──────────────────────────────────────────────────────

/**
 * Floor a volume DOWN onto the broker grid {min, min+step, …, max}.
 * Returns null when the volume is below min (caller decides rejection).
 * Never returns a volume above `max` (clamp down) and never rounds up.
 */
export function normalizeVolume(volume: VolumeLike, spec: ForexInstrumentSpec): Decimal | null {
  const v = new Decimal(volume);
  const { volumeMin: min, volumeMax: max, volumeStep: step } = spec;
  if (!v.isFinite() || v.lessThanOrEqualTo(0)) return null;
  if (v.lessThan(min)) return null; // below broker minimum — never bumped up
  const stepsAboveMin = v.minus(min).div(step).floor();
  const normalized = new Decimal(min).plus(stepsAboveMin.times(step));
  return normalized.greaterThan(max) ? new Decimal(max) : normalized;
}

// ─── Engine ──────────────────────────────────────────────────────────────────

export function calculatePositionSize(input: PositionSizingInput): PositionSizingResult {
  const warnings: SizingWarning[] = [];
  const errors: SizingError[] = [];

  // ── Spec sanity (engine trusts resolved specs but fails loudly on garbage) ─
  if (!input.entryPrice || !input.stopLossPrice) {
    errors.push({ code: "INVALID_INPUT", message: "entryPrice and stopLossPrice are required." });
  }
  if (specLooksInvalid(input.spec)) {
    errors.push({
      code: "INVALID_SPEC",
      message: "Instrument specification is invalid (pip/contract/volume fields).",
    });
  }

  // ── Risk mode ──────────────────────────────────────────────────────────────
  const hasPct = input.riskPercentage !== undefined && input.riskPercentage !== null;
  const hasFixed = input.fixedCashRisk !== undefined && input.fixedCashRisk !== null;
  if (hasPct && hasFixed) {
    errors.push({
      code: "AMBIGUOUS_RISK_MODE",
      message: "Provide either riskPercentage or fixedCashRisk — not both.",
    });
  } else if (!hasPct && !hasFixed) {
    errors.push({
      code: "NO_RISK_MODE",
      message: "Provide riskPercentage (mode A) or fixedCashRisk (mode B).",
    });
  }

  // ── Basis ──────────────────────────────────────────────────────────────────
  const basisValue = toDecimal(input.basisValue);
  if (basisValue === null || basisValue.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: `basisValue (${input.basisValue}) must be a positive number.`,
    });
  }

  // ── Risk amount ────────────────────────────────────────────────────────────
  let intendedRisk: Decimal | null = null;
  let riskPct: Decimal | null = null;
  if (hasPct) {
    const pct = toDecimal(input.riskPercentage as PriceLike);
    if (pct === null || pct.lessThanOrEqualTo(0) || pct.greaterThan(100)) {
      errors.push({
        code: "INVALID_INPUT",
        message: `riskPercentage (${input.riskPercentage}) must be > 0 and ≤ 100.`,
      });
    } else if (basisValue !== null && basisValue.greaterThan(0)) {
      riskPct = pct;
      intendedRisk = basisValue.times(pct).div(100);
    }
  } else if (hasFixed) {
    const fixed = toDecimal(input.fixedCashRisk as PriceLike);
    if (fixed === null || fixed.lessThanOrEqualTo(0)) {
      errors.push({
        code: "INVALID_INPUT",
        message: `fixedCashRisk (${input.fixedCashRisk}) must be > 0.`,
      });
    } else {
      intendedRisk = fixed;
    }
  }

  // ── Prices ─────────────────────────────────────────────────────────────────
  const entry = toDecimal(input.entryPrice);
  const sl = toDecimal(input.stopLossPrice);
  if (entry === null || entry.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_ENTRY",
      message: `entryPrice (${input.entryPrice}) must be a positive price.`,
    });
  }
  if (sl === null || sl.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_STOP_LOSS",
      message: `stopLossPrice (${input.stopLossPrice}) must be a positive price.`,
    });
  } else if (entry !== null && entry.greaterThan(0) && sl.equals(entry)) {
    errors.push({
      code: "STOP_EQUALS_ENTRY",
      message: "Stop loss cannot equal the entry price (zero risk distance).",
    });
  }

  if (
    errors.length > 0 ||
    intendedRisk === null ||
    entry === null ||
    sl === null ||
    basisValue === null
  ) {
    return { ok: false, errors, warnings };
  }

  // ── Stop distance ──────────────────────────────────────────────────────────
  const spec = input.spec as ForexInstrumentSpec;
  const slPips = pipDistance(entry, sl, spec);
  const slPrice = priceDistance(entry, sl);
  const minStop = input.minStopDistancePips ?? 2;
  if (slPips.lessThan(minStop)) {
    warnings.push({
      code: "TINY_STOP_DISTANCE",
      message: `Stop distance ${slPips.toFixed(1)} pips is below the ${minStop}-pip sanity floor — spreads/slippage can dominate the outcome.`,
    });
  }

  // ── Pip value in account currency ──────────────────────────────────────────
  const pipVal = calculatePipValue(
    1,
    spec,
    input.accountCurrency,
    input.rateProvider,
    input.rateOptions ?? {},
  );
  if (!pipVal.available) {
    errors.push({
      code: "PIP_VALUE_UNAVAILABLE",
      message: `Position sizing needs a pip value in ${input.accountCurrency.toUpperCase()}: ${pipVal.message}`,
    });
    return { ok: false, errors, warnings };
  }
  warnings.push(...pipVal.warnings);

  // ── Estimated costs per lot ────────────────────────────────────────────────
  let costsPerLot: Decimal;
  if (input.estimatedCostsPerLot !== undefined && input.estimatedCostsPerLot !== null) {
    const c = toDecimal(input.estimatedCostsPerLot);
    if (c === null || c.lessThan(0)) {
      errors.push({
        code: "INVALID_INPUT",
        message: `estimatedCostsPerLot (${input.estimatedCostsPerLot}) must be ≥ 0.`,
      });
      return { ok: false, errors, warnings };
    }
    costsPerLot = c;
  } else if (spec.commissionPerLot != null) {
    // Per-side commission × 2 = round turn.
    costsPerLot = new Decimal(spec.commissionPerLot).times(2);
  } else {
    costsPerLot = new Decimal(0);
    warnings.push({
      code: "COSTS_UNKNOWN",
      message: "No commission data — costs treated as 0; theoretical lots are optimistic.",
    });
  }

  // ── Theoretical lots ───────────────────────────────────────────────────────
  const riskPerLot = slPips.times(pipVal.pipValuePerLot).plus(costsPerLot);
  if (riskPerLot.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: "Risk per lot is zero or negative — check stop distance, pip value and costs.",
    });
    return { ok: false, errors, warnings };
  }
  const theoreticalLots = intendedRisk.div(riskPerLot);

  // ── Broker normalization (floor DOWN, never up) ────────────────────────────
  const normalized = normalizeVolume(theoreticalLots, spec);
  if (normalized === null) {
    // Below broker minimum: what would the minimum lot actually risk?
    const minRisk = slPips.times(pipVal.pipValuePerLot).plus(costsPerLot).times(spec.volumeMin);
    errors.push({
      code: "MIN_LOT_EXCEEDS_RISK",
      message: `Broker minimum ${spec.volumeMin} lots would risk ≈${minRisk.toFixed(2)} ${input.accountCurrency.toUpperCase()}, above the intended budget ${intendedRisk.toFixed(2)}. Trade rejected — volume was NOT increased to the minimum.`,
      details: {
        brokerMinLots: String(spec.volumeMin),
        estimatedRiskAtMinimum: minRisk.toFixed(2),
        intendedRisk: intendedRisk.toFixed(2),
        accountCurrency: input.accountCurrency.toUpperCase(),
      },
    });
    return { ok: false, errors, warnings };
  }
  if (normalized.lessThan(theoreticalLots)) {
    // Grid floor (or max clamp) always reduces risk — disclose when it bit.
    if (theoreticalLots.greaterThan(spec.volumeMax)) {
      warnings.push({
        code: "MAX_LOT_APPLIED",
        message: `Theoretical size ${theoreticalLots.toFixed(2)} exceeds broker maximum — clamped DOWN to ${spec.volumeMax} lots.`,
      });
    }
  }

  const actualRisk = normalized.times(riskPerLot);
  const actualPct = basisValue.greaterThan(0)
    ? actualRisk.div(basisValue).times(100)
    : new Decimal(0);
  warnings.push({
    code: "ESTIMATED_RISK",
    message: "Actual risk is an ESTIMATE — real fill, spread, slippage and swap can differ.",
  });

  return {
    ok: true,
    symbol: input.symbol.toUpperCase(),
    riskBasis: input.basis,
    basisValue,
    riskPercentage: riskPct,
    intendedRiskAmount: intendedRisk,
    entryPrice: entry,
    stopLossPrice: sl,
    stopLossDistancePrice: slPrice,
    stopLossDistancePips: slPips,
    pipValuePerLot: pipVal.pipValuePerLot,
    pipValuePerLotQuote: pipVal.pipValuePerLotQuote,
    conversionPath: pipVal.conversion.path,
    conversionEstimated: pipVal.conversion.estimated,
    conversionStale: pipVal.conversion.stale,
    estimatedCostsPerLot: costsPerLot,
    theoreticalLots,
    normalizedLots: normalized,
    estimatedActualRisk: actualRisk,
    estimatedActualRiskPercentage: actualPct,
    remainingRiskBudget: intendedRisk.minus(actualRisk),
    warnings,
  };
}

// Local helpers (module-private) ──────────────────────────────────────────────

/** The sizing input carries the resolved spec on a `spec` field — see call sites. */
function specLooksInvalid(spec: ForexInstrumentSpec | undefined | null): boolean {
  if (!spec) return true;
  return !(
    spec.pipSize > 0 &&
    spec.contractSize > 0 &&
    spec.volumeMin > 0 &&
    spec.volumeStep > 0 &&
    spec.volumeMax >= spec.volumeMin
  );
}
