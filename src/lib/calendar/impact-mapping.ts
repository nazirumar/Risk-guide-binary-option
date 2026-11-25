/**
 * Phase 8 — Currency & instrument relevance mapping (spec §6).
 *
 * POTENTIAL relevance only — never direction, never magnitude. A 6-letter FX
 * symbol maps to its base + quote currencies; metals map to USD (the driver
 * of the classic USD-metal relationship, disclosed as an approximation);
 * anything the mapping cannot resolve is reported as UNKNOWN — never guessed.
 *
 * The default map is code-owned; callers may pass overrides (user-supplied
 * mapping) which take precedence — configurability without magic.
 */

export interface InstrumentRelevance {
  /** The instrument symbol this relevance describes. */
  symbol: string;
  /** Currencies whose events are considered potentially relevant. */
  currencies: string[];
  /** False when the mapper could not determine relevance (§6 disclosure). */
  known: boolean;
  /** Human-readable explanation shown in the UI. */
  rationale: string;
}

/**
 * Currency-relevance for a normalized forex symbol (EURUSD, USDJPY, XAUUSD, …).
 * Standard pairs: base + quote. Metals (XAU/XAG) and the classic commodity
 * pairs resolve to their known drivers; every other symbol is UNKNOWN.
 */
export function relevanceForInstrument(
  symbol: string,
  overrides?: Record<string, string[]>,
): InstrumentRelevance {
  const normalized = symbol.trim().toUpperCase();

  if (overrides && overrides[normalized]) {
    return {
      symbol: normalized,
      currencies: overrides[normalized].map((c) => c.toUpperCase()),
      known: true,
      rationale: "User-defined currency mapping (user settings take precedence).",
    };
  }

  // Metals FIRST: XAUUSD is 6 letters and would otherwise fall into the FX
  // pair branch, whose known-currency set correctly rejects "XAU" (§6).
  if (/^XAU|^GOLD/.test(normalized)) {
    return {
      symbol: normalized,
      currencies: ["USD"],
      known: true,
      rationale:
        "USD events are potentially relevant for gold (USD-driven approximation — not a prediction).",
    };
  }
  if (/^XAG|^SILVER/.test(normalized)) {
    return {
      symbol: normalized,
      currencies: ["USD"],
      known: true,
      rationale:
        "USD events are potentially relevant for silver (USD-driven approximation — not a prediction).",
    };
  }

  // FX pairs: exactly 6 A-Z letters.
  if (/^[A-Z]{6}$/.test(normalized)) {
    const base = normalized.slice(0, 3);
    const quote = normalized.slice(3, 6);
    if (isKnownCurrency(base) && isKnownCurrency(quote)) {
      return {
        symbol: normalized,
        currencies: [base, quote],
        known: true,
        rationale: `${base} and ${quote} events (base + quote currency of the pair).`,
      };
    }
    // 6 letters but not a recognized FX pair (e.g. a ticker that happens to be
    // 6 letters) — do NOT guess half a mapping.
    return {
      symbol: normalized,
      currencies: [],
      known: false,
      rationale: `${normalized} is not a recognized forex pair — relevance could not be determined.`,
    };
  }

  return {
    symbol: normalized,
    currencies: [],
    known: false,
    rationale: `No currency relevance rule for ${normalized} — relevance could not be determined.`,
  };
}

/** ISO currencies the mapper recognizes for FX-pair parsing. */
const KNOWN_CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD"]);

function isKnownCurrency(code: string): boolean {
  return KNOWN_CURRENCIES.has(code);
}

/**
 * Filter an event list down to the events relevant for a currency set.
 * Events with UNKNOWN impact stay included — the news engine handles impact
 * semantics; relevance here is purely currency-based (spec §6).
 */
export function filterEventsByCurrencies<T extends { currency: string }>(
  events: readonly T[],
  currencies: readonly string[],
): T[] {
  if (currencies.length === 0) return [];
  const set = new Set(currencies.map((c) => c.toUpperCase()));
  return events.filter((e) => set.has(e.currency.toUpperCase()));
}
