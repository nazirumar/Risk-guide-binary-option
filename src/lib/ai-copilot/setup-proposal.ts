/**
 * Parse an explicitly typed setup from the user's own notes. This is the only
 * way the Copilot may supply prices/lots to the deterministic risk evaluator.
 * If any required value is missing, no proposal is produced and the answer
 * remains INSUFFICIENT DATA.
 */
export interface ParsedSetupProposal {
  direction: "LONG" | "SHORT";
  entryPrice: string;
  stopLossPrice?: string;
  volumeLots: string;
}

const NUMBER = "([0-9]+(?:\\.[0-9]{1,10})?)";

export function parseSetupProposal(notes: string | null | undefined): ParsedSetupProposal | null {
  if (!notes) return null;
  const direction = /\b(LONG|SHORT)\b/i.exec(notes)?.[1]?.toUpperCase();
  const entry =
    new RegExp(`\\b(?:entry|price)\\s*(?:at|@)?\\s*${NUMBER}`, "i").exec(notes)?.[1] ??
    new RegExp(`(?:^|\\s)(?:at|@)\\s*${NUMBER}`, "i").exec(notes)?.[1];
  const stop = new RegExp(`\\b(?:sl|stop(?:\\s*loss)?)\\s*(?:at|@)?\\s*${NUMBER}`, "i").exec(
    notes,
  )?.[1];
  // Prefer the label-before-number form ("volume 0.05") so a preceding stop
  // price is not mistaken for the volume in shorthand notes.
  const lots =
    new RegExp(`\\b(?:lots?|vol(?:ume)?)\\s*${NUMBER}`, "i").exec(notes)?.[1] ??
    new RegExp(`${NUMBER}\\s*(?:lots?|vol(?:ume)?)\\b`, "i").exec(notes)?.[1];

  if (!direction || !entry || !lots) return null;
  return {
    direction: direction === "SHORT" ? "SHORT" : "LONG",
    entryPrice: entry,
    stopLossPrice: stop,
    volumeLots: lots,
  };
}
