/**
 * Phase 4 — Currency exposure engine (spec §9).
 *
 * Derives ACTUAL currency exposure from position legs — never a pair-count
 * heuristic. For each position:
 *
 *   baseExposure  = +volume × contractSize   (LONG)  |  −volume × contractSize (SHORT)
 *                   in units of the BASE currency
 *   quoteExposure = −baseExposure × price    in units of the QUOTE currency
 *
 * Signs: LONG EURUSD @ 1.0850 → +100 000 EUR, −108 500 USD (bought EUR,
 * sold USD). SHORT flips both. A BUY EURUSD and a SELL EURUSD of the same
 * size therefore net to ZERO — the point of the engine.
 *
 * Native-currency exposures are summed per currency (units of that
 * currency). Account-currency valuation applies the explicit FxRateProvider
 * to each currency's NET native exposure; when conversion is unavailable the
 * native figure is preserved and the valuation flagged unavailable — no
 * silent 1:1.
 */
import Decimal from "decimal.js";
import {
  convertCurrency,
  type FxRateProvider,
  type ForexInstrumentSpec,
  type ForexDirection,
  type ConvertOptions,
} from "@/lib/forex";

export interface ExposurePositionInput {
  tradeId: string;
  symbol: string;
  spec: ForexInstrumentSpec;
  direction: ForexDirection;
  volumeLots: number | string;
  /** Entry or current/reference price. */
  price: number | string;
}

export interface CurrencyExposureEntry {
  currency: string;
  /** NET native exposure in units of this currency (signed). */
  netNative: number;
  /** Σ|legs| in native units. */
  grossNative: number;
  /** NET exposure valued in the ACCOUNT currency (null when unavailable). */
  netInAccount: number | null;
  /** Σ|legs| valued in the account currency (null when unavailable). */
  grossInAccount: number | null;
  valuationAvailable: boolean;
  valuationUnavailableReason?: string;
}

export interface SymbolExposureEntry {
  symbol: string;
  /** Directional bias: LONG / SHORT / FLAT (legs netted). */
  dominantDirection: "LONG" | "SHORT" | "FLAT";
  /** Σ|base legs| in base-currency units across directions. */
  grossBaseUnits: number;
  longBaseUnits: number;
  shortBaseUnits: number;
}

export interface ExposureResult {
  byCurrency: CurrencyExposureEntry[];
  bySymbol: SymbolExposureEntry[];
  byDirection: { LONG: number; SHORT: number };
  /** Σ gross exposures valued in the account currency (null when incomplete). */
  totalGrossInAccount: number | null;
  /** Largest net-in-account share of the total gross (0-100+). */
  concentration: {
    currency: string | null;
    netInAccount: number | null;
    sharePercent: number | null;
  };
  evaluationCodes: {
    code: "CURRENCY_CONCENTRATION";
    fired: boolean;
    details?: Record<string, string>;
  }[];
  assumptions: string[];
}

const D = (v: number | string) => new Decimal(v);
const n = (d: Decimal) => d.toNumber();

export function evaluateCurrencyExposure(
  positions: readonly ExposurePositionInput[],
  args: {
    accountCurrency: string;
    rateProvider: FxRateProvider;
    rateOptions?: ConvertOptions;
    /** Concentration cap as % of total gross (null = rule disabled). */
    maxNetCurrencyExposurePercent: number | null;
  },
): ExposureResult {
  const assumptions: string[] = [
    "Units: native currency units per leg; signs + = long the currency, − = short the currency. Account values are conversions of NET native exposures.",
  ];

  // ── Native legs ────────────────────────────────────────────────────────────
  const netByCurrency = new Map<string, Decimal>();
  const grossByCurrency = new Map<string, Decimal>();
  const bySymbol = new Map<string, { long: Decimal; short: Decimal }>();
  let longGross = new Decimal(0);
  let shortGross = new Decimal(0);

  for (const pos of positions) {
    const vol = D(pos.volumeLots).times(pos.spec.contractSize);
    const price = D(pos.price);
    const baseSign = pos.direction === "LONG" ? new Decimal(1) : new Decimal(-1);
    const baseExposure = baseSign.times(vol);
    const quoteExposure = baseExposure.times(price).negated();

    for (const [ccy, exposure] of [
      [pos.spec.base, baseExposure],
      [pos.spec.quote, quoteExposure],
    ] as const) {
      netByCurrency.set(ccy, (netByCurrency.get(ccy) ?? new Decimal(0)).plus(exposure));
      grossByCurrency.set(ccy, (grossByCurrency.get(ccy) ?? new Decimal(0)).plus(exposure.abs()));
    }

    const sym = bySymbol.get(pos.symbol) ?? { long: new Decimal(0), short: new Decimal(0) };
    if (pos.direction === "LONG") {
      sym.long = sym.long.plus(vol);
      longGross = longGross.plus(vol);
    } else {
      sym.short = sym.short.plus(vol);
      shortGross = shortGross.plus(vol);
    }
    bySymbol.set(pos.symbol, sym);
  }

  // ── Account-currency valuation of each currency's NET exposure ─────────────
  const byCurrency: CurrencyExposureEntry[] = [];
  let totalGross = new Decimal(0);
  let valuationComplete = true;
  const netInAccountByCcy = new Map<string, Decimal>();
  const grossInAccountByCcy = new Map<string, Decimal>();

  for (const ccy of [...netByCurrency.keys()].sort()) {
    const net = netByCurrency.get(ccy) ?? new Decimal(0);
    const gross = grossByCurrency.get(ccy) ?? new Decimal(0);
    let netInAccount: number | null = null;
    let grossInAccount: number | null = null;
    let unavailable: string | undefined;

    const netConv = convertCurrency(
      net,
      ccy,
      args.accountCurrency,
      args.rateProvider,
      args.rateOptions ?? {},
    );
    const grossConv = convertCurrency(
      gross,
      ccy,
      args.accountCurrency,
      args.rateProvider,
      args.rateOptions ?? {},
    );
    if (netConv.available && grossConv.available) {
      netInAccount = n(netConv.amount);
      grossInAccount = n(grossConv.amount);
      netInAccountByCcy.set(ccy, netConv.amount);
      grossInAccountByCcy.set(ccy, grossConv.amount);
    } else {
      valuationComplete = false;
      unavailable = !netConv.available
        ? netConv.message
        : !grossConv.available
          ? grossConv.message
          : undefined;
      assumptions.push(
        `${ccy} exposure kept in NATIVE units (${net.toFixed(2)}): account-currency valuation unavailable — ${unavailable}`,
      );
    }

    byCurrency.push({
      currency: ccy,
      netNative: n(net),
      grossNative: n(gross),
      netInAccount,
      grossInAccount,
      valuationAvailable: netInAccount !== null,
      valuationUnavailableReason: unavailable,
    });
  }

  for (const g of grossInAccountByCcy.values()) totalGross = totalGross.plus(g);

  // ── Concentration rule (§9: distinguish exposure, not pair counts) ─────────
  const evaluationCodes: ExposureResult["evaluationCodes"] = [];
  let concentration = {
    currency: null as string | null,
    netInAccount: null as number | null,
    sharePercent: null as number | null,
  };
  if (
    args.maxNetCurrencyExposurePercent !== null &&
    valuationComplete &&
    totalGross.greaterThan(0)
  ) {
    let worst: { ccy: string; net: Decimal; share: Decimal } | null = null;
    for (const [ccy, net] of netInAccountByCcy) {
      const share = net.abs().div(totalGross).times(100);
      if (!worst || share.greaterThan(worst.share)) worst = { ccy, net, share };
    }
    if (worst) {
      concentration = {
        currency: worst.ccy,
        netInAccount: n(worst.net),
        sharePercent: n(worst.share),
      };
      if (worst.share.greaterThan(args.maxNetCurrencyExposurePercent)) {
        evaluationCodes.push({
          code: "CURRENCY_CONCENTRATION",
          fired: true,
          details: {
            currency: worst.ccy,
            netInAccount: worst.net.toFixed(2),
            sharePercent: worst.share.toFixed(1),
            limitPercent: String(args.maxNetCurrencyExposurePercent),
            totalGrossInAccount: totalGross.toFixed(2),
          },
        });
      }
    }
  } else if (args.maxNetCurrencyExposurePercent !== null && !valuationComplete) {
    assumptions.push(
      "Concentration rule NOT evaluated — account-currency valuation is incomplete for some currencies.",
    );
  }

  // ── Symbol + direction summaries ───────────────────────────────────────────
  const bySymbolOut: SymbolExposureEntry[] = [...bySymbol.entries()]
    .map(([symbol, l]) => ({
      symbol,
      dominantDirection: l.long.greaterThan(l.short)
        ? ("LONG" as const)
        : l.short.greaterThan(l.long)
          ? ("SHORT" as const)
          : ("FLAT" as const),
      grossBaseUnits: n(l.long.plus(l.short)),
      longBaseUnits: n(l.long),
      shortBaseUnits: n(l.short),
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  return {
    byCurrency: byCurrency.sort((a, b) => a.currency.localeCompare(b.currency)),
    bySymbol: bySymbolOut,
    byDirection: { LONG: n(longGross), SHORT: n(shortGross) },
    totalGrossInAccount: valuationComplete ? n(totalGross) : null,
    concentration,
    evaluationCodes,
    assumptions,
  };
}
