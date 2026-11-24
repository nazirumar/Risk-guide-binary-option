/**
 * Phase 3 — Pip value engine.
 *
 * Pip value geometry (in the QUOTE currency) is exact spec math:
 *
 *   pipValuePerLot(quote) = contractSize × pipSize
 *     EURUSD: 100 000 × 0.0001 = 10 USD per pip per standard lot
 *     USDJPY: 100 000 × 0.01   = 1 000 JPY per pip per standard lot
 *     XAUUSD: 100 × 0.01       = 1 USD per pip per standard lot
 *
 * Turning that into the ACCOUNT currency needs a conversion rate, which
 * comes exclusively through the FxRateProvider data interface — the engine
 * never fetches or assumes a rate. When conversion is unavailable the
 * result says so explicitly (available:false + code) instead of silently
 * using 1.
 */
import Decimal from "decimal.js";
import type { ForexInstrumentSpec } from "./instrument-spec";
import {
  convertCurrency,
  type ConvertOptions,
  type ConversionWarning,
  type FxConversionUnavailableCode,
  type FxRateProvider,
} from "./fx-rates";

export type VolumeLike = Decimal | number | string;

/** Standard retail lot ladder. */
export const STANDARD_LOT = 1;
export const MINI_LOT = 0.1;
export const MICRO_LOT = 0.01;

/** Pip value per 1.0 standard lot, in the instrument's QUOTE currency. */
export function pipValuePerLotInQuote(spec: ForexInstrumentSpec): Decimal {
  return new Decimal(spec.contractSize).times(spec.pipSize);
}

export interface PipValueSuccess {
  available: true;
  /** Pip value for the requested volume, in ACCOUNT currency. */
  pipValue: Decimal;
  /** Pip value per 1.0 standard lot, in ACCOUNT currency. */
  pipValuePerLot: Decimal;
  /** The three standard lot sizes, in ACCOUNT currency (convenience). */
  perStandardLot: Decimal;
  perMiniLot: Decimal;
  perMicroLot: Decimal;
  /** Pip value per lot BEFORE conversion — QUOTE currency. */
  pipValuePerLotQuote: Decimal;
  quoteCurrency: string;
  accountCurrency: string;
  /** Conversion metadata (quote→account). */
  conversion: {
    rate: Decimal;
    path: string[];
    sources: string[];
    estimated: boolean;
    stale: boolean;
    isCross: boolean;
    asOf: Date;
  };
  warnings: PipValueWarning[];
}

export type PipValueUnavailableCode = FxConversionUnavailableCode;

export interface PipValueUnavailable {
  available: false;
  code: PipValueUnavailableCode;
  message: string;
  quoteCurrency: string;
  accountCurrency: string;
  /** Geometry still known even when conversion is not. */
  pipValuePerLotQuote: Decimal;
}

export type PipValueResult = PipValueSuccess | PipValueUnavailable;

export type PipValueWarning = ConversionWarning;

/** Staleness/eval-time options — same shape as the conversion engine's. */
export type PipValueOptions = ConvertOptions;

/**
 * Pip value for an arbitrary volume, converted to the account currency.
 *
 * `volume` is in standard lots (0.01 = micro lot, matching the
 * ForexTradeDetail.volumeLots NUMERIC(12,2) column).
 */
export function calculatePipValue(
  volume: VolumeLike,
  spec: ForexInstrumentSpec,
  accountCurrency: string,
  provider: FxRateProvider,
  options: PipValueOptions = {},
): PipValueResult {
  const vol = new Decimal(volume);
  const perLotQuote = pipValuePerLotInQuote(spec);
  const warnings: PipValueWarning[] = [];

  if (!vol.isFinite() || vol.lessThanOrEqualTo(0)) {
    return {
      available: false,
      code: "INVALID_RATE", // volume invalid, not a rate problem — but must fail loudly
      message: `Volume ${volume} is not a positive finite number.`,
      quoteCurrency: spec.quote,
      accountCurrency: accountCurrency.toUpperCase(),
      pipValuePerLotQuote: perLotQuote,
    };
  }

  const conv = convertCurrency(perLotQuote, spec.quote, accountCurrency, provider, options);
  if (!conv.available) {
    return {
      available: false,
      code: conv.code,
      message: `Cannot value pips in ${accountCurrency.toUpperCase()}: ${conv.message}`,
      quoteCurrency: spec.quote,
      accountCurrency: accountCurrency.toUpperCase(),
      pipValuePerLotQuote: perLotQuote,
    };
  }
  warnings.push(...conv.warnings);

  const perLot = perLotQuote.times(conv.rate);
  return {
    available: true,
    pipValue: perLot.times(vol),
    pipValuePerLot: perLot,
    perStandardLot: perLot.times(STANDARD_LOT),
    perMiniLot: perLot.times(MINI_LOT),
    perMicroLot: perLot.times(MICRO_LOT),
    pipValuePerLotQuote: perLotQuote,
    quoteCurrency: spec.quote,
    accountCurrency: conv.to,
    conversion: {
      rate: conv.rate,
      path: conv.path,
      sources: conv.sources,
      estimated: conv.estimated,
      stale: conv.stale,
      isCross: conv.isCross,
      asOf: conv.asOf,
    },
    warnings,
  };
}
