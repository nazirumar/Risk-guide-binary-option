/**
 * Phase 7 — ICT/SMC-style setup labels (spec §8).
 *
 * A VOCABULARY of optional planning labels — never automated chart signals,
 * never a mandatory strategy. Traders document their own rules; the label
 * list below ships as SUGGESTIONS and every plan may carry any free-text
 * label up to the length limit.
 */

export interface SetupLabelSuggestion {
  label: string;
  /** Short explanation shown next to the suggestion chip. */
  hint: string;
  group: "BIAS" | "LIQUIDITY" | "POI" | "STRUCTURE" | "EXECUTION";
}

export const SETUP_LABEL_SUGGESTIONS: readonly SetupLabelSuggestion[] = [
  { label: "HTF bias", hint: "Higher-timeframe directional bias documented", group: "BIAS" },
  { label: "Liquidity sweep", hint: "Stop hunt / sweep before the entry", group: "LIQUIDITY" },
  { label: "PDH/PDL", hint: "Previous day high / low level", group: "LIQUIDITY" },
  { label: "PWH/PWL", hint: "Previous week high / low level", group: "LIQUIDITY" },
  { label: "Asia high/low", hint: "Asian session extreme", group: "LIQUIDITY" },
  { label: "London high/low", hint: "London session extreme", group: "LIQUIDITY" },
  { label: "Premium/discount", hint: "Fibonacci dealing range zone", group: "POI" },
  { label: "Order block", hint: "Last opposing candle before displacement", group: "POI" },
  { label: "Fair value gap", hint: "Three-candle imbalance", group: "POI" },
  { label: "Breaker block", hint: "Failed order block flipped", group: "POI" },
  { label: "MSS/CHOCH", hint: "Market structure shift / change of character", group: "STRUCTURE" },
  { label: "BOS", hint: "Break of structure continuation", group: "STRUCTURE" },
  { label: "Displacement", hint: "Impulsive energy move creating the POI", group: "STRUCTURE" },
  { label: "Entry confirmation", hint: "Lower-timeframe confirmation trigger", group: "EXECUTION" },
  { label: "Invalidation", hint: "Condition that voids the idea", group: "EXECUTION" },
];

export const SETUP_LABEL_MAX_LENGTH = 80;

/** Setup labels are free text — validate length only, never force a vocabulary. */
export function normalizeSetupLabel(raw: string): string {
  return raw.trim().slice(0, SETUP_LABEL_MAX_LENGTH);
}
