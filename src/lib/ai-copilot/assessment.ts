import type { SetupAssessment } from "./contracts";
import { parseSetupAssessment } from "./validation";

/**
 * Map deterministic setup-intel output to the Copilot's controlled assessment
 * vocabulary. The model never chooses this label. Unknown shapes resolve to
 * INSUFFICIENT DATA so a missing score can never become a trade recommendation.
 */
export function assessmentFromSetupResult(raw: unknown): SetupAssessment {
  if (!raw || typeof raw !== "object") return "INSUFFICIENT DATA";
  const result = raw as Record<string, unknown>;
  const outcome = typeof result.outcome === "string" ? result.outcome : "";
  const classification = typeof result.classification === "string" ? result.classification : "";

  if (outcome === "INSUFFICIENT_DATA") return "INSUFFICIENT DATA";
  if (classification === "INVALID" || outcome === "NO_TRADE") return "NO TRADE";
  if (classification === "WEAK") return "WEAK SETUP";
  if (outcome === "TRADE_CANDIDATE_WITH_WARNINGS") return "WAIT FOR CONFIRMATION";
  if (outcome === "TRADE_CANDIDATE") {
    return classification === "EXCELLENT" || classification === "STRONG"
      ? "STRONG SETUP"
      : "VALID SETUP";
  }
  return "INSUFFICIENT DATA";
}

/** A risk BLOCK is terminal and always maps to NO TRADE. */
export function applyRiskBlock(assessment: SetupAssessment, riskOutcome: unknown): SetupAssessment {
  if (riskOutcome === "BLOCK") return "NO TRADE";
  if (riskOutcome === "INSUFFICIENT_DATA" && assessment === "STRONG SETUP") {
    return "WAIT FOR CONFIRMATION";
  }
  return parseSetupAssessment(assessment);
}

export function assessmentLabel(assessment: SetupAssessment): string {
  const labels: Record<SetupAssessment, string> = {
    "STRONG SETUP": "Strong setup (deterministic score)",
    "VALID SETUP": "Valid setup (deterministic score)",
    "WAIT FOR CONFIRMATION": "Wait for confirmation",
    "WEAK SETUP": "Weak setup",
    "INVALID SETUP": "Invalid setup",
    "NO TRADE": "No trade — hard block or invalid conditions",
    "INSUFFICIENT DATA": "Insufficient data",
  };
  return labels[assessment];
}
