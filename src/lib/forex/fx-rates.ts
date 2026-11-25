/**
 * Phase 3 — Currency conversion abstraction.
 *
 * RULE (Phase 3 spec §6): calculation functions NEVER fetch live rates.
 * Rates arrive through the explicit `FxRateProvider` data interface. A
 * caller (server service, test, future MT5 bridge) supplies whatever rate
 * data it has; the engine composes direct / inverse / cross conversions and
 * returns structured results with full provenance.
 *
 * Every conversion result discloses:
 *   - the conversion rate actually applied
 *   - the conversion path (e.g. ["EUR","USD","GBP"] for a EUR→GBP cross)
 *   - the rate timestamp(s), rate source(s)
 *   - whether the result is estimated (provider-declared)
 *   - whether any leg of the path is stale (older than maxAgeMs)
 *
 * If conversion data is missing or invalid the result is explicitly
 * unavailable — a conversion rate of 1 is NEVER assumed silently.
 */
import Decimal from "decimal.js";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

// ─── Quote shape (what a provider hands to the engine) ──────────────────────

export interface FxRateQuote {
  /** ISO currency code the rate converts FROM. */
  from: string;
  /** ISO currency code the rate converts TO. */
  to: string;
  /** Units of `to` per 1 unit of `from` (e.g. EUR→USD 1.0850). */
  rate: Decimal;
  /** When the rate was observed / published. */
  asOf: Date;
  /** Where the rate came from (e.g. "ECB", "MT5_BRIDGE", "STATIC_REFERENCE"). */
  source: string;
  /** Provider-declared estimate (e.g. static reference value, interpolated). */
  estimated: boolean;
}

/** Minimal data interface the calculation engines depend on. */
export interface FxRateProvider {
  /** Direct quote from→to, or null when the provider has no such rate. */
  getQuote(from: string, to: string): FxRateQuote | null;
}

/** Plain-data input for the static provider (tests, DB rows, config). */
export interface StaticRateInput {
  from: string;
  to: string;
  rate: number | string;
  asOf?: Date | string;
  source?: string;
  estimated?: boolean;
}

/** Build a provider over an in-memory rate table (deterministic, testable). */
export function createStaticRateProvider(rates: readonly StaticRateInput[]): FxRateProvider {
  const table = new Map<string, FxRateQuote>();
  for (const r of rates) {
    let rate: Decimal;
    try {
      rate = new Decimal(r.rate);
    } catch {
      continue; // unparseable rows are dropped, never crash the table build
    }
    if (!rate.isFinite() || rate.lessThanOrEqualTo(0)) continue; // invalid rows are ignored, never coerced
    const asOf =
      r.asOf === undefined ? new Date(0) : typeof r.asOf === "string" ? new Date(r.asOf) : r.asOf;
    table.set(`${r.from.toUpperCase()}/${r.to.toUpperCase()}`, {
      from: r.from.toUpperCase(),
      to: r.to.toUpperCase(),
      rate,
      asOf,
      source: r.source ?? "STATIC",
      estimated: r.estimated ?? false,
    });
  }
  return {
    getQuote(from, to) {
      return table.get(`${from.toUpperCase()}/${to.toUpperCase()}`) ?? null;
    },
  };
}

// ─── Conversion results ──────────────────────────────────────────────────────

export type ConversionWarning = {
  code: "ESTIMATED_RATE" | "STALE_RATE" | "COMPOSED_CROSS_RATE" | "INVERTED_RATE";
  message: string;
};

export interface FxConversionLeg {
  from: string;
  to: string;
  /** Rate applied on this leg (already inverted when derived as 1/direct). */
  rate: Decimal;
  kind: "DIRECT" | "INVERSE";
  source: string;
  asOf: Date;
  estimated: boolean;
}

export interface FxConversionSuccess {
  available: true;
  from: string;
  to: string;
  /** Converted amount in `to` currency. */
  amount: Decimal;
  /** Input amount (echo, convenience). */
  inputAmount: Decimal;
  /** Net conversion rate applied (product of leg rates). */
  rate: Decimal;
  /** Full conversion path, e.g. ["EUR","USD","GBP"]. */
  path: string[];
  /** Each leg with its own provenance. */
  legs: FxConversionLeg[];
  /** True when composed from two legs (cross) rather than a direct/inverse quote. */
  isCross: boolean;
  /** Any leg is provider-declared estimated. */
  estimated: boolean;
  /** Any leg is older than maxAgeMs at evaluation time. */
  stale: boolean;
  /** Newest leg timestamp — the effective data age of the result. */
  asOf: Date;
  sources: string[];
  warnings: ConversionWarning[];
}

export type FxConversionUnavailableCode =
  "NO_RATE" | "NO_PATH" | "INVALID_RATE" | "INVALID_CURRENCY" | "SAME_CURRENCY";

export interface FxConversionUnavailable {
  available: false;
  from: string;
  to: string;
  code: FxConversionUnavailableCode;
  message: string;
}

export type FxConversionResult = FxConversionSuccess | FxConversionUnavailable;

// ─── Engine ──────────────────────────────────────────────────────────────────

const ISO_CODE = /^[A-Z]{2,10}$/;

export interface ConvertOptions {
  /** Evaluation time for staleness (defaults to system now — injectable for tests). */
  now?: Date;
  /** A leg older than this is flagged stale. Default 15 minutes. */
  maxAgeMs?: number;
}

/**
 * Convert `amount` from one currency to another using only provider quotes.
 *
 * Resolution order (deterministic):
 *   1. DIRECT      — provider has from→to
 *   2. INVERSE     — provider has to→from (rate = 1/quote)
 *   3. CROSS (USD) — from→USD + USD→to (each hop direct OR inverse)
 *   4. CROSS (EUR) — from→EUR + EUR→to (only when the USD pivot is unavailable)
 *
 * A static-reference table of USD-based pairs therefore composes any
 * cross (e.g. JPY→EUR = (1/USDJPY) × (1/EURUSD)) without any engine-side
 * live lookup.
 */
export function convertCurrency(
  amount: Decimal | number | string,
  fromRaw: string,
  toRaw: string,
  provider: FxRateProvider,
  options: ConvertOptions = {},
): FxConversionResult {
  const from = fromRaw.toUpperCase();
  const to = toRaw.toUpperCase();
  const now = options.now ?? new Date();
  const maxAgeMs = options.maxAgeMs ?? 15 * 60 * 1000;

  if (!ISO_CODE.test(from) || !ISO_CODE.test(to)) {
    return unavailable(
      from,
      to,
      "INVALID_CURRENCY",
      `Currency codes must be ISO-like: got "${fromRaw}", "${toRaw}".`,
    );
  }
  let amountD: Decimal;
  try {
    amountD = new Decimal(amount);
  } catch {
    return unavailable(from, to, "INVALID_RATE", `Amount ${String(amount)} is not a valid number.`);
  }
  if (!amountD.isFinite()) {
    return unavailable(from, to, "INVALID_RATE", `Amount ${amount} is not a finite number.`);
  }
  if (from === to) {
    // Identity conversion is exact math, not a guessed rate — disclosed as such.
    return {
      available: true,
      from,
      to,
      amount: amountD,
      inputAmount: amountD,
      rate: new Decimal(1),
      path: [from],
      legs: [],
      isCross: false,
      estimated: false,
      stale: false,
      asOf: now,
      sources: ["IDENTITY"],
      warnings: [],
    };
  }

  const warnings: ConversionWarning[] = [];
  const legs: FxConversionLeg[] = [];

  // 1. Direct
  const direct = provider.getQuote(from, to);
  if (direct) {
    if (!isValidQuote(direct))
      return unavailable(
        from,
        to,
        "INVALID_RATE",
        `Direct quote ${from}/${to} is not a positive finite rate.`,
      );
    legs.push(leg(direct, "DIRECT"));
  } else {
    // 2. Inverse
    const inverse = provider.getQuote(to, from);
    if (inverse) {
      if (!isValidQuote(inverse))
        return unavailable(
          from,
          to,
          "INVALID_RATE",
          `Inverse quote ${to}/${from} is not a positive finite rate.`,
        );
      legs.push({
        from,
        to,
        rate: new Decimal(1).div(inverse.rate),
        kind: "INVERSE",
        source: inverse.source,
        asOf: inverse.asOf,
        estimated: inverse.estimated,
      });
      warnings.push({
        code: "INVERTED_RATE",
        message: `${from}/${to} derived as inverse of the ${to}/${from} quote.`,
      });
    } else {
      // 3. Cross via USD, 4. Cross via EUR — each pivot hop may itself be a
      // direct or an INVERSE quote of the provider's table (e.g. a table of
      // USD-based pairs composes JPY→EUR as (1/USDJPY) × (1/EURUSD)).
      for (const pivot of ["USD", "EUR"]) {
        if (from === pivot || to === pivot) continue;
        const legA = resolveLeg(from, pivot, provider);
        const legB = resolveLeg(pivot, to, provider);
        if (legA && legB) {
          legs.push(legA, legB);
          warnings.push({
            code: "COMPOSED_CROSS_RATE",
            message: `${from}/${to} composed through ${pivot}: ${legA.source} + ${legB.source}.`,
          });
          break;
        }
      }
    }
  }

  if (legs.length === 0) {
    return unavailable(
      from,
      to,
      "NO_PATH",
      `No direct, inverse or cross (USD/EUR pivot) rate path available for ${from}→${to}.`,
    );
  }

  const netRate = legs.reduce((acc, l) => acc.times(l.rate), new Decimal(1));
  const path = [from, ...legs.map((l) => l.to)];
  const asOf = legs.reduce((latest, l) => (l.asOf > latest ? l.asOf : latest), legs[0].asOf);
  const stale = legs.some((l) => now.getTime() - l.asOf.getTime() > maxAgeMs);
  const estimated = legs.some((l) => l.estimated);
  const isCross = legs.length > 1;

  if (estimated)
    warnings.push({
      code: "ESTIMATED_RATE",
      message: "Rate is a provider-declared estimate — treat monetary results as approximate.",
    });
  if (stale)
    warnings.push({
      code: "STALE_RATE",
      message: `Rate older than ${Math.round(maxAgeMs / 60000)} min — results may not reflect the current market.`,
    });
  if (!netRate.isFinite() || netRate.lessThanOrEqualTo(0)) {
    return unavailable(
      from,
      to,
      "INVALID_RATE",
      "Composed conversion rate is not a positive finite number.",
    );
  }

  return {
    available: true,
    from,
    to,
    amount: amountD.times(netRate),
    inputAmount: amountD,
    rate: netRate,
    path,
    legs,
    isCross,
    estimated,
    stale,
    asOf,
    sources: legs.map((l) => l.source),
    warnings,
  };
}

/** Convenience: returns just the rate or null (callers that can't proceed). */
export function conversionRate(
  from: string,
  to: string,
  provider: FxRateProvider,
  options: ConvertOptions = {},
): Decimal | null {
  const r = convertCurrency(1, from, to, provider, options);
  return r.available ? r.rate : null;
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function leg(q: FxRateQuote, kind: "DIRECT" | "INVERSE"): FxConversionLeg {
  return {
    from: q.from,
    to: q.to,
    rate: q.rate,
    kind,
    source: q.source,
    asOf: q.asOf,
    estimated: q.estimated,
  };
}

/** Resolve one hop as a direct quote or (fallback) the inverse of the reverse quote. */
function resolveLeg(from: string, to: string, provider: FxRateProvider): FxConversionLeg | null {
  const direct = provider.getQuote(from, to);
  if (direct && isValidQuote(direct)) return leg(direct, "DIRECT");
  const reverse = provider.getQuote(to, from);
  if (reverse && isValidQuote(reverse)) {
    return {
      from,
      to,
      rate: new Decimal(1).div(reverse.rate),
      kind: "INVERSE",
      source: reverse.source,
      asOf: reverse.asOf,
      estimated: reverse.estimated,
    };
  }
  return null;
}

function isValidQuote(q: FxRateQuote): boolean {
  return q.rate.isFinite() && q.rate.greaterThan(0);
}

function unavailable(
  from: string,
  to: string,
  code: FxConversionUnavailableCode,
  message: string,
): FxConversionUnavailable {
  return { available: false, from, to, code, message };
}
