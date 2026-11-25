/**
 * Phase 3 — Forex P&L calculator (spec §10).
 *
 * Price-delta P&L for LONG/SHORT positions, separate from the Binary
 * Options payout engine (which lives in src/lib/calc/payout.ts and is not
 * touched by this module):
 *
 *   priceMovement = LONG: exit − entry | SHORT: entry − exit   (signed)
 *   pipMovement   = priceMovement ÷ pipSize
 *   grossQuote    = priceMovement × contractSize × volume      (quote currency)
 *   grossAccount  = grossQuote × quote→account rate            (via provider)
 *   net           = grossAccount − commission − swap − otherFees
 *
 * Pip movement and monetary profit are DISTINCT fields — a positive pip
 * count never implies a positive net result (fees/swap can invert it, and
 * the engine warns when they do).
 *
 * realized vs unrealized is the CALLER's declaration (`pnlType`): an exit
 * price from a closed trade is REALIZED; a live current price is UNREALIZED
 * floating P&L. The engine does not guess.
 */
import Decimal from "decimal.js";
import type { ForexInstrumentSpec } from "./instrument-spec";
import {
  convertCurrency,
  type ConvertOptions,
  type ConversionWarning,
  type FxRateProvider,
} from "./fx-rates";
import { positionPipMovement, positionPriceMovement, toDecimal, type PriceLike } from "./pip";
import type { ForexDirection } from "./sl-tp";

export type PnlType = "REALIZED" | "UNREALIZED";

export interface ForexPnlInput {
  direction: ForexDirection;
  entryPrice: PriceLike;
  /** Exit price (closed trade) or current price (open position). */
  exitPrice: PriceLike;
  /** Volume in standard lots. */
  volume: PriceLike;
  spec: ForexInstrumentSpec;
  /** Caller-declared P&L kind — REALIZED (closed) or UNREALIZED (floating). */
  pnlType: PnlType;
  /** Commission in ACCOUNT currency (signed ≥ 0; costs enter as positive here). */
  commission?: PriceLike | null;
  /** Swap in ACCOUNT currency (SIGNED — can be negative or positive). */
  swap?: PriceLike | null;
  /** Any other fees in ACCOUNT currency (≥ 0). */
  otherFees?: PriceLike | null;
  accountCurrency: string;
  rateProvider: FxRateProvider;
  rateOptions?: ConvertOptions;
}

export type PnlErrorCode = "INVALID_INPUT" | "INVALID_SPEC" | "CONVERSION_FAILED";

export interface PnlError {
  code: PnlErrorCode;
  message: string;
}

export type PnlWarningCode =
  ConversionWarning["code"] | "FEES_INVERT_PROFIT" | "SWAP_SIGNED" | "UNREALIZED_ESTIMATE";

export interface PnlWarning {
  code: PnlWarningCode;
  message: string;
}

export interface ForexPnlConversion {
  rate: Decimal;
  path: string[];
  sources: string[];
  estimated: boolean;
  stale: boolean;
  isCross: boolean;
}

export interface ForexPnlSuccess {
  ok: true;
  direction: ForexDirection;
  pnlType: PnlType;
  entryPrice: Decimal;
  exitPrice: Decimal;
  volume: Decimal;
  /** Signed price movement (favorable positive). */
  priceMovement: Decimal;
  /** Signed pip movement — NOT money. */
  pipMovement: Decimal;
  /** Gross P&L in QUOTE currency (before fees). */
  grossQuote: Decimal;
  quoteCurrency: string;
  /** Gross P&L in ACCOUNT currency + conversion provenance. */
  grossAccount: Decimal | null;
  conversion: ForexPnlConversion | null;
  conversionUnavailable: string | null;
  /** Fees (ACCOUNT currency): commission + swap + otherFees, net subtraction. */
  commission: Decimal;
  swap: Decimal;
  otherFees: Decimal;
  /** Net P&L in ACCOUNT currency (null when conversion unavailable). */
  netAccount: Decimal | null;
  accountCurrency: string;
  warnings: PnlWarning[];
}

export type ForexPnlResult =
  ForexPnlSuccess | { ok: false; errors: PnlError[]; warnings: PnlWarning[] };

export function calculateForexPnl(input: ForexPnlInput): ForexPnlResult {
  const warnings: PnlWarning[] = [];
  const errors: PnlError[] = [];
  const spec = input.spec;

  if (!(spec.contractSize > 0 && spec.pipSize > 0)) {
    errors.push({
      code: "INVALID_SPEC",
      message: "Instrument specification is invalid (pipSize/contractSize).",
    });
  }

  const entry = toDecimal(input.entryPrice);
  if (entry === null || entry.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: `entryPrice (${input.entryPrice}) must be a positive price.`,
    });
  }
  const exit = toDecimal(input.exitPrice);
  if (exit === null || exit.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: `exitPrice (${input.exitPrice}) must be a positive price.`,
    });
  }
  const volume = toDecimal(input.volume);
  if (volume === null || volume.lessThanOrEqualTo(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: `volume (${input.volume}) must be a positive lot size.`,
    });
  }

  const commission = toDecimal(input.commission ?? 0);
  const swap = toDecimal(input.swap ?? 0);
  const otherFees = toDecimal(input.otherFees ?? 0);
  if (commission === null || commission.lessThan(0)) {
    errors.push({
      code: "INVALID_INPUT",
      message: `commission (${input.commission}) must be ≥ 0.`,
    });
  }
  if (swap === null || !swap.isFinite()) {
    errors.push({
      code: "INVALID_INPUT",
      message: `swap (${input.swap}) must be a finite signed number.`,
    });
  } else if (!swap.isZero()) {
    warnings.push({
      code: "SWAP_SIGNED",
      message:
        "Swap is signed (negative = cost, positive = credit) and enters the net figure as-is.",
    });
  }
  if (otherFees === null || otherFees.lessThan(0)) {
    errors.push({ code: "INVALID_INPUT", message: `otherFees (${input.otherFees}) must be ≥ 0.` });
  }

  if (
    errors.length > 0 ||
    entry === null ||
    exit === null ||
    volume === null ||
    commission === null ||
    swap === null ||
    otherFees === null
  ) {
    return { ok: false, errors, warnings };
  }

  if (input.pnlType === "UNREALIZED") {
    warnings.push({
      code: "UNREALIZED_ESTIMATE",
      message:
        "UNREALIZED floating P&L from the current price — not realized until the position closes.",
    });
  }

  // ── Movement + gross P&L ───────────────────────────────────────────────────
  const priceMovement = positionPriceMovement(entry, exit, input.direction);
  const pipMovement = positionPipMovement(entry, exit, input.direction, spec);
  const grossQuote = priceMovement.times(spec.contractSize).times(volume);

  // ── Quote → account conversion (explicit provider only) ────────────────────
  const conv = convertCurrency(
    grossQuote,
    spec.quote,
    input.accountCurrency,
    input.rateProvider,
    input.rateOptions ?? {},
  );
  let grossAccount: Decimal | null = null;
  let conversion: ForexPnlConversion | null = null;
  let conversionUnavailable: string | null = null;
  if (conv.available) {
    warnings.push(...conv.warnings);
    grossAccount = conv.amount;
    conversion = {
      rate: conv.rate,
      path: conv.path,
      sources: conv.sources,
      estimated: conv.estimated,
      stale: conv.stale,
      isCross: conv.isCross,
    };
  } else {
    conversionUnavailable = conv.message;
  }

  // ── Fees + net ─────────────────────────────────────────────────────────────
  // Swap is a SIGNED adjustment (MT5 convention): negative = cost paid,
  // positive = credit received — it enters the net figure as-is.
  // Commission and otherFees are pure costs and are always subtracted.
  const cashCosts = commission.plus(otherFees);
  let netAccount: Decimal | null = null;
  if (grossAccount !== null) {
    netAccount = grossAccount.minus(cashCosts).plus(swap);
    if (pipMovement.greaterThan(0) && netAccount.lessThanOrEqualTo(0)) {
      warnings.push({
        code: "FEES_INVERT_PROFIT",
        message:
          "Position moved in your favor (positive pips) but fees/swap flipped the NET result ≤ 0.",
      });
    }
  }

  return {
    ok: true,
    direction: input.direction,
    pnlType: input.pnlType,
    entryPrice: entry,
    exitPrice: exit,
    volume,
    priceMovement,
    pipMovement,
    grossQuote,
    quoteCurrency: spec.quote,
    grossAccount,
    conversion,
    conversionUnavailable,
    commission,
    swap,
    otherFees,
    netAccount,
    accountCurrency: input.accountCurrency.toUpperCase(),
    warnings,
  };
}
