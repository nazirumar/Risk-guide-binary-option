import { describe, expect, it } from "vitest";

import {
  applyRiskBlock,
  assessmentFromSetupResult,
  assessmentLabel,
} from "@/lib/ai-copilot/assessment";
import { buildFallbackAnswer, sanitizeModelAnswer, withDisclaimer } from "@/lib/ai-copilot/answer";
import { COPILOT_DISCLAIMER } from "@/lib/ai-copilot/constants";
import { createEvidence } from "@/lib/ai-copilot/evidence";

describe("Copilot assessment and answer safety", () => {
  it("maps deterministic setup outcomes to controlled labels only", () => {
    expect(
      assessmentFromSetupResult({ outcome: "TRADE_CANDIDATE", classification: "EXCELLENT" }),
    ).toBe("STRONG SETUP");
    expect(
      assessmentFromSetupResult({
        outcome: "TRADE_CANDIDATE_WITH_WARNINGS",
        classification: "MODERATE",
      }),
    ).toBe("WAIT FOR CONFIRMATION");
    expect(assessmentFromSetupResult({ outcome: "INSUFFICIENT_DATA" })).toBe("INSUFFICIENT DATA");
    expect(assessmentFromSetupResult(null)).toBe("INSUFFICIENT DATA");
  });

  it("treats a deterministic risk BLOCK as final", () => {
    expect(applyRiskBlock("STRONG SETUP", "BLOCK")).toBe("NO TRADE");
    expect(assessmentLabel("NO TRADE")).toContain("hard block");
  });

  it("always appends the visible risk disclaimer", () => {
    expect(withDisclaimer("Analysis")).toContain(COPILOT_DISCLAIMER);
    expect(sanitizeModelAnswer("")).toBe(COPILOT_DISCLAIMER);
  });

  it("produces an evidence-only fallback without inventing a bias", () => {
    const evidence = createEvidence({
      status: "UNKNOWN",
      source: "RiskGuard",
      kind: "Stored news",
      explanation: "No calendar rows were available.",
    });
    const answer = buildFallbackAnswer({
      task: "MARKET_ANALYSIS",
      question: "Should I buy?",
      evidence: [evidence],
      agents: [],
      dataFreshness: "SOME DATA IS UNAVAILABLE",
    });
    expect(answer).toContain("deterministic fallback");
    expect(answer).toContain("UNKNOWN");
    expect(answer).toContain("cannot assign a bullish or bearish bias");
    expect(answer).toContain(COPILOT_DISCLAIMER);
  });
});
