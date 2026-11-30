import { describe, expect, it } from "vitest";

import { estimateTokens, estimateTokensForParts } from "@/lib/ai-copilot/tokens";
import { estimateCostUsd } from "@/lib/ai-copilot/cost";

describe("Copilot usage primitives", () => {
  it("estimates tokens conservatively without contacting a provider", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokensForParts("abcd", null, "efgh")).toBe(3);
  });

  it("uses disclosed fixed rates and never guesses unknown providers", () => {
    expect(estimateCostUsd(null, 1_000_000, 1_000_000).toString()).toBe("0");
    expect(estimateCostUsd("unknown", 1_000_000, 1_000_000).toString()).toBe("0");
    expect(estimateCostUsd("groq", 1_000_000, 1_000_000).toString()).toBe("1.38");
    expect(estimateCostUsd("anthropic", 0, 1_000_000).toString()).toBe("15");
  });
});
