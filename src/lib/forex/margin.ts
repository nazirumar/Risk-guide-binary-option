/**
 * Phase 3 — Margin estimation engine (spec §9).
 *
 * One universal formula does NOT fit every broker and instrument. What this
 * engine computes is the standard retail approximation:
 *
 *   baseUnits     = volume × contractSize                 (units of base)
 *   notionalQuote = baseUnits × price                     (quote currency)
 *   marginQuote   = notionalQuote × marginRate
 *                   where marginRate = 1 / leverage (or spec.marginRatePct)
 *   marginAccount = marginQuote converted quote → account currency
 *
 * Disclosure rules:
 *   - Every result is flagged `isApproximate: true` — real margin is whatever
 *     the broker's server computes (hedged positions, tiered CFD margin,
 *     weekend leverage cuts are broker-specific and NOT modeled here).
 *   - Missing leverage / margin rate → explicit unavailable result.
 *   - Missing conversion → quote-currency margin still returned, account
 *     margin explicitly unavailable (never a silent 1:1).
 */
import Decimal from "decimal.js";
import type { ForexInstrumentSpec } from "./instrument-spec";
import {
  convertCurrency,
  type ConvertOptions,
  type ConversionWarning,
  type FxRateProvider,
} from "./fx-rates";
import { toDecimal, type PriceLike } from "./pip";
import type { ForexDirection } from "./sl-tp";

export interface MarginInput {
  symbol: string;
  direction: ForexDirection;
  /** Volume in standard lots. */
  volume: PriceLike;
  /** Entry or current price (quote currency per base unit). */
  price: PriceLike;
  spec: ForexInstrumentSpec;
  /** Explicit account leverage (overrides spec margin rate when both present). */
  leverage?: PriceLike | null;
  /** Broker margin rule context the broker reported (optional). */
  brokerRules?: {
    /** How the broker margins hedged/locked positions. */
    hedgedMargin?: "NET" | "SEPARATE" | "UNKNOWN";
    /** Tiered margin (rate varies with volume band) — NOT supported by this engine. */
    tieredMargin?: boolean;
  };
  accountCurrency: string;
  rateProvider: FxRateProvider;
  rateOptions?: ConvertOptions;
}

export type MarginErrorCode =
  | "INVALID_INPUT"
  | "INVALID_SPEC"
  | "MARGIN_RATE_UNKNOWN"
  | "INVALID_LEVERAGE"
  | "UNSUPPORTED_TIERED_MARGIN"
  | "CONVERSION_FAILED";

export interface MarginError {
  code: MarginErrorCode;
  message: string;
}

export type MarginWarningCode =
  | ConversionWarning["code"]
  | "APPROXIMATE_MARGIN"
  | "HEDGED_MARGIN_UNMODELED"
  | "SPEC_MARGIN_RATE_USED";

export interface MarginWarning {
  code: MarginWarningCode;
  message: string;
}

export interface MarginAccountEstimate {
  currency: string;
  amount: Decimal;
  conversionRate: Decimal;
  conversionPath: string[];
  estimated: boolean;
  stale: boolean;
}

export interface MarginUnavailableDetail {
  code: MarginErrorCode;
  message: string;
}

export interface MarginSuccess {
  ok: true;
  symbol: string;
  direction: ForexDirection;
  volume: Decimal;
  price: Decimal;
  /** Units of base currency (volume × contractSize). */
  baseUnits: Decimal;
  /** Notional exposure in the QUOTE currency. */
  notionalQuote: Decimal;
  /** Estimated required margin in the QUOTE (= margin) currency. */
  marginQuote: Decimal;
  marginCurrency: string;
  /** Leverage actually used in the math + where it came from. */
  leverageUsed: Decimal;
  leverageSource: "EXPLICIT_INPUT" | "SPEC_MARGIN_RATE" | null;
  marginRateUsed: Decimal;
  /** Account-currency margin estimate — null with reason when conversion unavailable. */
  accountMargin: MarginAccountEstimate | null;
  accountMarginUnavailable: MarginUnavailableDetail | null;
  /** ALWAYS true — broker servers compute the binding figure. */
  isApproximate: true;
  assumptions: string[];
  warnings: MarginWarning[];
}

export type MarginResult =
  MarginSuccess | { ok: false; errors: MarginError[]; warnings: MarginWarning[] };

export function estimateMargin(input: MarginInput): MarginResult {
  const warnings: MarginWarning[] = [];
  const errors: MarginError[] = [];
  const assumptions: string[] = [];
  const spec = input.spec;

  if (!(spec.contractSize > 0)) {
    errors.push({
      code: "INVALID_SPEC",
      message: "contractSize must be positive in the instrument spec.",
    });
  }

  const volume = toDecimal(input.volume);
  if (volume === null || volume.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: `volume (${input.volume}) must be a positive lot size.`,
    });
  }
  const price = toDecimal(input.price);
  if (price === null || price.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: `price (${input.price}) must be a positive price.`,
    });
  }

  if (input.brokerRules?.tieredMargin) {
    errors.push({
      code: "UNSUPPORTED_TIERED_MARGIN",
      message:
        "Broker uses tiered margin (rate varies by volume band) — this engine models a flat rate only; use the broker's own figure.",
    });
  }

  // ── Leverage / margin rate resolution ──────────────────────────────────────
  let leverage: Decimal | null = null;
  let leverageSource: MarginSuccess["leverageSource"] = null;
  let marginRate: Decimal | null = null;
  if (input.leverage != null) {
    const lev = toDecimal(input.leverage);
    if (lev === null || !lev.isFinite() || lev.lessThanOrEqualTo(1)) {
      errors.push({
        code: "INVALID_LEVERAGE",
        message: `leverage (${input.leverage}) must be a number > 1.`,
      });
    } else {
      leverage = lev;
      leverageSource = "EXPLICIT_INPUT";
      marginRate = new Decimal(1).div(lev);
      assumptions.push(`Margin rate 1/${lev.toFixed(0)} from the explicit leverage input.`);
    }
  } else if (spec.marginRatePct != null) {
    marginRate = new Decimal(spec.marginRatePct);
    leverage = new Decimal(1).div(marginRate).toDecimalPlaces(0, Decimal.ROUND_DOWN);
    leverageSource = "SPEC_MARGIN_RATE";
    assumptions.push(
      `Margin rate ${spec.marginRatePct} taken from the instrument specification (leverage ≈ ${leverage.toFixed(0)}:1).`,
    );
    warnings.push({
      code: "SPEC_MARGIN_RATE_USED",
      message:
        "Leverage not provided — used the spec margin rate; the account's real leverage may differ.",
    });
  } else {
    errors.push({
      code: "MARGIN_RATE_UNKNOWN",
      message:
        "No leverage input and no marginRatePct in the instrument spec — required margin cannot be estimated.",
    });
  }

  if (
    errors.length > 0 ||
    volume === null ||
    price === null ||
    marginRate === null ||
    leverage === null
  ) {
    return { ok: false, errors, warnings };
  }

  if (input.brokerRules?.hedgedMargin && input.brokerRules.hedgedMargin !== "NET") {
    warnings.push({
      code: "HEDGED_MARGIN_UNMODELED",
      message: `Broker hedged-margin rule "${input.brokerRules.hedgedMargin}" is not modeled — estimates cover single-direction exposure only.`,
    });
  }

  // ── Core math ──────────────────────────────────────────────────────────────
  const baseUnits = volume.times(spec.contractSize);
  const notionalQuote = baseUnits.times(price);
  const marginQuote = notionalQuote.times(marginRate);
  assumptions.push(
    "Standard flat-rate formula: margin = volume × contractSize × price × marginRate.",
  );
  assumptions.push("Notional uses the supplied entry/current price — no bid/ask spread modeling.");

  // ── Account-currency conversion (explicit provider only) ───────────────────
  let accountMargin: MarginAccountEstimate | null = null;
  let accountMarginUnavailable: MarginUnavailableDetail | null = null;
  const conv = convertCurrency(
    marginQuote,
    spec.quote,
    input.accountCurrency,
    input.rateProvider,
    input.rateOptions ?? {},
  );
  if (conv.available) {
    warnings.push(...conv.warnings);
    accountMargin = {
      currency: conv.to,
      amount: conv.amount,
      conversionRate: conv.rate,
      conversionPath: conv.path,
      estimated: conv.estimated,
      stale: conv.stale,
    };
    assumptions.push(
      `Quote→account conversion via ${conv.path.join("→")} at ${conv.rate.toFixed(6)} (${conv.sources.join(" + ")}).`,
    );
  } else {
    accountMarginUnavailable = { code: "CONVERSION_FAILED", message: conv.message };
    assumptions.push(
      "Account-currency margin NOT computed — conversion data unavailable (no silent 1:1 fallback).",
    );
  }

  warnings.push({
    code: "APPROXIMATE_MARGIN",
    message:
      "Margin estimate is APPROXIMATE — the broker server always computes the binding requirement.",
  });

  return {
    ok: true,
    symbol: input.symbol.toUpperCase(),
    direction: input.direction,
    volume,
    price,
    baseUnits,
    notionalQuote,
    marginQuote,
    marginCurrency: spec.quote,
    leverageUsed: leverage,
    leverageSource,
    marginRateUsed: marginRate,
    accountMargin,
    accountMarginUnavailable,
    isApproximate: true,
    assumptions,
    warnings,
  };
}
