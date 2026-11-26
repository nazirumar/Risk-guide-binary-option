/**
 * Phase 16 — Instrument registry & normalization (spec §6).
 * Canonical instruments + broker-suffix mapping rules. NEVER assumes two
 * symbols are identical because names look similar (§6) — mappings carry
 * provider evidence + confidence, and every candidate mapping is validated
 * against the canonical list BEFORE it is trusted.
 */

export const CANONICAL_INSTRUMENTS = [
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "USDCHF",
  "AUDUSD",
  "USDCAD",
  "NZDUSD",
  "XAUUSD",
  "XAGUSD",
  "US30",
  "NAS100",
] as const;
export type CanonicalInstrument = (typeof CANONICAL_INSTRUMENTS)[number];

export interface InstrumentSpec {
  symbol: CanonicalInstrument;
  /** Base/quote for FX pairs; index/metals use descriptive legs. */
  base: string;
  quote: string;
  pipSize: number;
  digits: number;
  /** Typical retail spread in pips — divergence baseline (§14). */
  typicalSpreadPips: number;
  kind: "FX_MAJOR" | "FX_MINOR" | "METAL" | "INDEX";
  /** Session-aware: metals/indices have their own hours; FX ~24/5. */
  market: "FOREX" | "CFD";
}

export const INSTRUMENT_SPECS: Record<CanonicalInstrument, InstrumentSpec> = {
  EURUSD: {
    symbol: "EURUSD",
    base: "EUR",
    quote: "USD",
    pipSize: 0.0001,
    digits: 5,
    typicalSpreadPips: 1.0,
    kind: "FX_MAJOR",
    market: "FOREX",
  },
  GBPUSD: {
    symbol: "GBPUSD",
    base: "GBP",
    quote: "USD",
    pipSize: 0.0001,
    digits: 5,
    typicalSpreadPips: 1.4,
    kind: "FX_MAJOR",
    market: "FOREX",
  },
  USDJPY: {
    symbol: "USDJPY",
    base: "USD",
    quote: "JPY",
    pipSize: 0.01,
    digits: 3,
    typicalSpreadPips: 1.2,
    kind: "FX_MAJOR",
    market: "FOREX",
  },
  USDCHF: {
    symbol: "USDCHF",
    base: "USD",
    quote: "CHF",
    pipSize: 0.0001,
    digits: 5,
    typicalSpreadPips: 1.6,
    kind: "FX_MAJOR",
    market: "FOREX",
  },
  AUDUSD: {
    symbol: "AUDUSD",
    base: "AUD",
    quote: "USD",
    pipSize: 0.0001,
    digits: 5,
    typicalSpreadPips: 1.3,
    kind: "FX_MAJOR",
    market: "FOREX",
  },
  USDCAD: {
    symbol: "USDCAD",
    base: "USD",
    quote: "CAD",
    pipSize: 0.0001,
    digits: 5,
    typicalSpreadPips: 1.5,
    kind: "FX_MAJOR",
    market: "FOREX",
  },
  NZDUSD: {
    symbol: "NZDUSD",
    base: "NZD",
    quote: "USD",
    pipSize: 0.0001,
    digits: 5,
    typicalSpreadPips: 1.8,
    kind: "FX_MAJOR",
    market: "FOREX",
  },
  XAUUSD: {
    symbol: "XAUUSD",
    base: "XAU",
    quote: "USD",
    pipSize: 0.01,
    digits: 2,
    typicalSpreadPips: 20,
    kind: "METAL",
    market: "CFD",
  },
  XAGUSD: {
    symbol: "XAGUSD",
    base: "XAG",
    quote: "USD",
    pipSize: 0.001,
    digits: 3,
    typicalSpreadPips: 25,
    kind: "METAL",
    market: "CFD",
  },
  US30: {
    symbol: "US30",
    base: "US30",
    quote: "USD",
    pipSize: 1,
    digits: 1,
    typicalSpreadPips: 3,
    kind: "INDEX",
    market: "CFD",
  },
  NAS100: {
    symbol: "NAS100",
    base: "NAS100",
    quote: "USD",
    pipSize: 1,
    digits: 1,
    typicalSpreadPips: 2,
    kind: "INDEX",
    market: "CFD",
  },
};

/** Common broker suffixes (§6 examples + the widely used ones). */
export const KNOWN_SUFFIXES = [
  "",
  "M",
  "PRO",
  "A",
  "B",
  "C",
  "I",
  "R",
  "G",
  "Z",
  "MICRO",
  "MINI",
  "CASH",
  "RAW",
  "SPOT",
  "SB",
  "ECN",
] as const;

export interface SymbolMappingCandidate {
  canonical: CanonicalInstrument | null;
  providerSymbol: string;
  confidence: "EXACT" | "SUFFIX_STRIPPED" | "UNVERIFIED";
  reason: string;
}

/**
 * Map a provider/broker symbol to a canonical instrument.
 * Rules are EXPLICIT: strip a KNOWN suffix only when what remains is exactly
 * a canonical symbol (name similarity alone never maps — §6). Anything else is
 * UNVERIFIED with canonical null until validated by spec evidence (§5).
 */
export function mapBrokerSymbol(raw: string): SymbolMappingCandidate {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[\s._-]/g, "");
  if ((INSTRUMENT_SPECS as Record<string, unknown>)[cleaned]) {
    return {
      canonical: cleaned as CanonicalInstrument,
      providerSymbol: raw,
      confidence: "EXACT",
      reason: "exact canonical match",
    };
  }
  for (const suffix of KNOWN_SUFFIXES) {
    if (suffix === "") continue;
    if (cleaned.endsWith(suffix)) {
      const stem = cleaned.slice(0, -suffix.length);
      if (stem.length > 0 && (INSTRUMENT_SPECS as Record<string, unknown>)[stem]) {
        return {
          canonical: stem as CanonicalInstrument,
          providerSymbol: raw,
          confidence: "SUFFIX_STRIPPED",
          reason: `known broker suffix "${suffix}" stripped → ${stem}`,
        };
      }
    }
  }
  // Deliberately NO fuzzy matching: EURUSDA vs EURUSDb-style guesses are unsafe.
  return {
    canonical: null,
    providerSymbol: raw,
    confidence: "UNVERIFIED",
    reason: "no explicit mapping rule matched — requires manual/spec validation",
  };
}

/** Validate a persisted mapping against spec evidence (digits/pip size). */
export function validateMapping(input: {
  providerSymbol: string;
  digits?: number | null;
  pointSize?: number | null;
  canonical: CanonicalInstrument | null;
}): { status: "VALIDATED" | "NEEDS_REVIEW" | "INVALID"; reason: string } {
  if (!input.canonical) return { status: "NEEDS_REVIEW", reason: "canonical unresolved" };
  const spec = INSTRUMENT_SPECS[input.canonical];
  if (input.digits != null && input.digits !== spec.digits) {
    return {
      status: "NEEDS_REVIEW",
      reason: `provider digits ${input.digits} ≠ canonical ${spec.digits} — contract may differ (e.g. fractional pricing)`,
    };
  }
  if (input.pointSize != null && input.pointSize > 0) {
    const point = input.pointSize;
    // Point must be a power-of-ten fraction near the pip (pip = 10 × point typically).
    const ok =
      Math.abs(Math.log10(spec.pipSize / point) - Math.round(Math.log10(spec.pipSize / point))) <
      1e-9;
    if (!ok || point > spec.pipSize)
      return {
        status: "NEEDS_REVIEW",
        reason: `point ${point} inconsistent with canonical pip ${spec.pipSize}`,
      };
  }
  return {
    status: "VALIDATED",
    reason: `matches ${input.canonical} spec (digits ${spec.digits}, pip ${spec.pipSize})`,
  };
}

export function getInstrumentSpec(symbol: string): InstrumentSpec | null {
  const m = mapBrokerSymbol(symbol);
  return m.canonical ? INSTRUMENT_SPECS[m.canonical] : null;
}
