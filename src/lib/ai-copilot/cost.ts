import Decimal from "decimal.js";

import { COPILOT_APPROX_COST_PER_MILLION } from "./constants";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

/**
 * Rough, disclosed estimate only — never billed from this value. Uses fixed,
 * reviewable per-million rates from constants; unknown providers cost 0 in the
 * display rather than guessing a price.
 */
export function estimateCostUsd(
  provider: string | null,
  inputTokens: number,
  outputTokens: number,
): Decimal {
  const rates = provider ? COPILOT_APPROX_COST_PER_MILLION[provider] : undefined;
  if (!rates) return new Decimal(0);
  return new Decimal(inputTokens)
    .mul(rates.input)
    .add(new Decimal(outputTokens).mul(rates.output))
    .div(1_000_000);
}
