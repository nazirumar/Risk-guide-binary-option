/**
 * Bounded, disclosed token estimation for Copilot usage/cost display.
 *
 * Providers do not currently return token counts through the shared interface,
 * so this is a conservative character-based approximation. It is never used
 * for billing, quota enforcement, or provider authentication.
 */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateTokensForParts(...parts: (string | null | undefined)[]): number {
  return estimateTokens(parts.filter(Boolean).join("\n"));
}
