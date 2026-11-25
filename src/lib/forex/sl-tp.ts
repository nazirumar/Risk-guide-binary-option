/**
 * Phase 3 — Stop-loss / take-profit engine (spec §8).
 *
 * Direction-aware price/distance/R:R math for LONG (BUY) and SHORT (SELL):
 *
 *   LONG : SL must be BELOW entry, TP must be ABOVE entry
 *   SHORT: SL must be ABOVE entry, TP must be BELOW entry
 *
 * Rules:
 *   - User-supplied prices are VALIDATED, never silently modified (§8).
 *     Engine-computed prices (target from a requested R:R) are snapped onto
 *     the broker tick grid, and the snap is disclosed (snapped flag).
 *   - Theoretical reward vs guaranteed profit are explicitly distinguished:
 *     `rewardAtTarget*` is a THEORETICAL figure — a TP is an exit intention,
 *     not a guarantee (`rewardIsTheoretical: true` + warning).
 */
import Decimal from "decimal.js";
import type { ForexInstrumentSpec } from "./instrument-spec";
import {
  convertCurrency,
  type ConvertOptions,
  type ConversionWarning,
  type FxRateProvider,
} from "./fx-rates";
import { pipDistance, priceAtPips, snapToTick, toDecimal, type PriceLike } from "./pip";

export type ForexDirection = "LONG" | "SHORT";

export interface SlTpInput {
  direction: ForexDirection;
  entryPrice: PriceLike;
  stopLoss?: PriceLike | null;
  takeProfit?: PriceLike | null;
  spec: ForexInstrumentSpec;
  /** Volume context for cash amounts, in lots. Default 1.0. */
  volumeLots?: PriceLike;
  /** When provided (with rateProvider), risk/reward cash amounts are also returned in this currency. */
  accountCurrency?: string;
  rateProvider?: FxRateProvider;
  rateOptions?: ConvertOptions;
}

export type SlTpErrorCode =
  | "INVALID_ENTRY"
  | "INVALID_STOP_LOSS"
  | "INVALID_TAKE_PROFIT"
  | "SL_WRONG_SIDE"
  | "TP_WRONG_SIDE"
  | "SL_EQUALS_ENTRY"
  | "TP_EQUALS_ENTRY"
  | "INVALID_SPEC";

export interface SlTpError {
  code: SlTpErrorCode;
  message: string;
}

export type SlTpWarningCode =
  ConversionWarning["code"] | "THEORETICAL_REWARD" | "NEGATIVE_RR" | "CONVERSION_UNAVAILABLE";

export interface SlTpWarning {
  code: SlTpWarningCode;
  message: string;
}

export interface SlTpDistance {
  /** |entry − level| in price units. */
  price: Decimal;
  /** |entry − level| in pips. */
  pips: Decimal;
}

export interface SlTpAccountAmount {
  currency: string;
  amount: Decimal;
  conversionRate: Decimal;
  conversionPath: string[];
  estimated: boolean;
  stale: boolean;
}

export interface SlTpSuccess {
  ok: true;
  direction: ForexDirection;
  entryPrice: Decimal;
  stopLoss: Decimal | null;
  takeProfit: Decimal | null;
  /** Present only when the respective price was supplied. */
  stopLossDistance?: SlTpDistance;
  takeProfitDistance?: SlTpDistance;
  /** reward ÷ risk (both in pips) — null unless SL and TP are both present. */
  riskRewardRatio: Decimal | null;
  /** Cash risk if SL is hit, in QUOTE currency (pips × pipValueQuote × volume). */
  riskAtStopQuote: Decimal | null;
  /** Cash reward if TP is hit, in QUOTE currency — THEORETICAL. */
  rewardAtTargetQuote: Decimal | null;
  /** Same amounts in the requested ACCOUNT currency (null when conversion unavailable). */
  riskAtStopAccount: SlTpAccountAmount | null;
  rewardAtTargetAccount: SlTpAccountAmount | null;
  /** Always true — the TP is an intention, not a guarantee. */
  rewardIsTheoretical: true;
  quoteCurrency: string;
  warnings: SlTpWarning[];
}

export type SlTpResult = SlTpSuccess | { ok: false; errors: SlTpError[]; warnings: SlTpWarning[] };

// ─── Validation + distances ──────────────────────────────────────────────────

export function evaluateSlTp(input: SlTpInput): SlTpResult {
  const warnings: SlTpWarning[] = [];
  const errors: SlTpError[] = [];
  const spec = input.spec;

  if (!(spec.pipSize > 0 && spec.contractSize > 0)) {
    errors.push({
      code: "INVALID_SPEC",
      message: "Instrument specification is invalid (pipSize/contractSize).",
    });
  }

  const entry = toDecimal(input.entryPrice);
  if (entry === null || entry.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_ENTRY",
      message: `entryPrice (${input.entryPrice}) must be a positive price.`,
    });
  }

  const sl = input.stopLoss == null ? null : toDecimal(input.stopLoss);
  if (input.stopLoss != null && (sl === null || sl.lessThanOrEqualTo(0))) {
    errors.push({
      code: "INVALID_STOP_LOSS",
      message: `stopLoss (${input.stopLoss}) must be a positive price.`,
    });
  }
  const tp = input.takeProfit == null ? null : toDecimal(input.takeProfit);
  if (input.takeProfit != null && (tp === null || tp.lessThanOrEqualTo(0))) {
    errors.push({
      code: "INVALID_TAKE_PROFIT",
      message: `takeProfit (${input.takeProfit}) must be a positive price.`,
    });
  }

  if (entry !== null && entry.greaterThan(0)) {
    const long = input.direction === "LONG";
    if (sl !== null && sl.greaterThan(0)) {
      if (sl.equals(entry)) {
        errors.push({
          code: "SL_EQUALS_ENTRY",
          message: "Stop loss cannot equal the entry price.",
        });
      } else if (long ? sl.greaterThan(entry) : sl.lessThan(entry)) {
        errors.push({
          code: "SL_WRONG_SIDE",
          message: long
            ? `BUY stop loss (${sl.toFixed(spec.pricePrecision)}) must be BELOW entry (${entry.toFixed(spec.pricePrecision)}).`
            : `SELL stop loss (${sl.toFixed(spec.pricePrecision)}) must be ABOVE entry (${entry.toFixed(spec.pricePrecision)}).`,
        });
      }
    }
    if (tp !== null && tp.greaterThan(0)) {
      if (tp.equals(entry)) {
        errors.push({
          code: "TP_EQUALS_ENTRY",
          message: "Take profit cannot equal the entry price.",
        });
      } else if (long ? tp.lessThan(entry) : tp.greaterThan(entry)) {
        errors.push({
          code: "TP_WRONG_SIDE",
          message: long
            ? `BUY take profit (${tp.toFixed(spec.pricePrecision)}) must be ABOVE entry (${entry.toFixed(spec.pricePrecision)}).`
            : `SELL take profit (${tp.toFixed(spec.pricePrecision)}) must be BELOW entry (${entry.toFixed(spec.pricePrecision)}).`,
        });
      }
    }
  }

  if (errors.length > 0 || entry === null) {
    return { ok: false, errors, warnings };
  }

  const slDistance: SlTpDistance | undefined =
    sl !== null && sl.greaterThan(0)
      ? { price: sl.minus(entry).abs(), pips: pipDistance(entry, sl, spec) }
      : undefined;
  const tpDistance: SlTpDistance | undefined =
    tp !== null && tp.greaterThan(0)
      ? { price: tp.minus(entry).abs(), pips: pipDistance(entry, tp, spec) }
      : undefined;

  const rr =
    slDistance && tpDistance && slDistance.pips.greaterThan(0)
      ? tpDistance.pips.div(slDistance.pips)
      : null;
  if (rr !== null && rr.lessThan(1)) {
    warnings.push({
      code: "NEGATIVE_RR",
      message: `Risk-to-reward ${rr.toFixed(2)} — the planned reward is smaller than the planned risk.`,
    });
  }

  // ── Cash amounts in QUOTE currency ─────────────────────────────────────────
  const vol = toDecimal(input.volumeLots ?? 1);
  const volume = vol !== null && vol.greaterThan(0) ? vol : new Decimal(1);
  const pipValueQuote = new Decimal(spec.contractSize).times(spec.pipSize);
  const riskAtStopQuote = slDistance ? slDistance.pips.times(pipValueQuote).times(volume) : null;
  const rewardAtTargetQuote = tpDistance
    ? tpDistance.pips.times(pipValueQuote).times(volume)
    : null;
  if (rewardAtTargetQuote !== null) {
    warnings.push({
      code: "THEORETICAL_REWARD",
      message:
        "Reward at target is THEORETICAL — price may never reach the TP and fills/slippage can change the outcome.",
    });
  }

  // ── Optional ACCOUNT-currency conversion (explicit provider only) ──────────
  let riskAtStopAccount: SlTpAccountAmount | null = null;
  let rewardAtTargetAccount: SlTpAccountAmount | null = null;
  if (input.accountCurrency && input.rateProvider) {
    const convert = (amountQuote: Decimal | null): SlTpAccountAmount | null => {
      if (amountQuote === null) return null;
      const r = convertCurrency(
        amountQuote,
        spec.quote,
        input.accountCurrency as string,
        input.rateProvider as FxRateProvider,
        input.rateOptions ?? {},
      );
      if (!r.available) {
        warnings.push({
          code: "CONVERSION_UNAVAILABLE",
          message: `Account-currency conversion unavailable: ${r.message}`,
        });
        return null;
      }
      warnings.push(...r.warnings);
      return {
        currency: r.to,
        amount: r.amount, // volume is already inside amountQuote — conversion is a pure rate application
        conversionRate: r.rate,
        conversionPath: r.path,
        estimated: r.estimated,
        stale: r.stale,
      };
    };
    riskAtStopAccount = convert(riskAtStopQuote);
    rewardAtTargetAccount = convert(rewardAtTargetQuote);
  }

  return {
    ok: true,
    direction: input.direction,
    entryPrice: entry,
    stopLoss: sl !== null && sl.greaterThan(0) ? sl : null,
    takeProfit: tp !== null && tp.greaterThan(0) ? tp : null,
    stopLossDistance: slDistance,
    takeProfitDistance: tpDistance,
    riskRewardRatio: rr,
    riskAtStopQuote,
    rewardAtTargetQuote,
    riskAtStopAccount,
    rewardAtTargetAccount,
    rewardIsTheoretical: true,
    quoteCurrency: spec.quote,
    warnings,
  };
}

// ─── Target price from a requested R:R ───────────────────────────────────────

export interface TargetFromRrResult {
  ok: boolean;
  errors: SlTpError[];
  /** Take-profit price implied by the requested R:R, snapped to the tick grid. */
  takeProfit?: Decimal;
  /** Pre-snap price (disclosure). */
  takeProfitUnsnapped?: Decimal;
  /** Whether tick snapping moved the price. */
  snapped?: boolean;
  /** Reward distance in pips (requested R:R × stop distance). */
  rewardPips?: Decimal;
  /** reward ÷ risk actually achievable after snapping (≈ requested R:R). */
  achievedRiskReward?: Decimal;
}

/**
 * TP price for a requested R:R given entry + SL.
 * LONG → TP above entry; SHORT → TP below entry. The computed price is
 * snapped to the broker tick grid and the snap is disclosed.
 */
export function targetFromRiskReward(
  direction: ForexDirection,
  entryPrice: PriceLike,
  stopLossPrice: PriceLike,
  riskReward: PriceLike,
  spec: ForexInstrumentSpec,
): TargetFromRrResult {
  const errors: SlTpError[] = [];
  const entry = toDecimal(entryPrice);
  const sl = toDecimal(stopLossPrice);
  const rr = toDecimal(riskReward);

  if (entry === null || entry.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_ENTRY",
      message: `entryPrice (${entryPrice}) must be a positive price.`,
    });
  }
  if (sl === null || sl.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_STOP_LOSS",
      message: `stopLoss (${stopLossPrice}) must be a positive price.`,
    });
  }
  if (rr === null || rr.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_TAKE_PROFIT",
      message: `riskReward (${riskReward}) must be > 0.`,
    });
  }
  if (errors.length > 0 || entry === null || sl === null || rr === null) {
    return { ok: false, errors };
  }

  const slPips = pipDistance(entry, sl, spec);
  const rewardPips = rr.times(slPips);
  const unsnapped = priceAtPips(entry, rewardPips, direction, spec);
  const snapped = snapToTick(unsnapped, spec);
  const achieved = snapped.price.minus(entry).abs().div(spec.pipSize).div(slPips);

  return {
    ok: true,
    errors,
    takeProfit: snapped.price,
    takeProfitUnsnapped: unsnapped,
    snapped: snapped.snapped,
    rewardPips,
    achievedRiskReward: achieved,
  };
}
