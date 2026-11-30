import type { AgentResult, CopilotAgentId, CopilotTask, ToolResult } from "./contracts";
import { dedupeEvidence } from "./evidence";

const AGENT_TOOLS: Record<CopilotAgentId, string[]> = {
  CONTEXT: ["market.status", "market.candles", "market.conditions", "research.mtf"],
  STRUCTURE: ["research.structure"],
  LIQUIDITY: ["research.liquidity"],
  SETUP: ["setup.latest", "scanner.candidate"],
  RISK: ["risk.overview", "risk.evaluate"],
  NEWS: ["news.risk", "news.articles"],
  STRATEGY: ["strategy.list", "strategy.backtests"],
  SYNTHESIS: [],
};

const AGENT_NO_DATA: Record<CopilotAgentId, string> = {
  CONTEXT: "No stored market context was available.",
  STRUCTURE: "No completed-candle structure analysis was available.",
  LIQUIDITY: "No deterministic liquidity analysis was available.",
  SETUP: "No deterministic setup evaluation was available.",
  RISK: "No authoritative risk-engine output was available.",
  NEWS: "No stored news calendar or article data was available.",
  STRATEGY: "No owned strategy or backtest data was available.",
  SYNTHESIS: "No analyst findings were available to reconcile.",
};

/**
 * Deterministic analyst modules. Each selected agent receives only its
 * allowlisted tool outputs and produces bounded findings; the synthesis agent
 * receives the collected findings. No agent can invoke a tool itself.
 */
export function deriveAgentResults(
  selectedAgents: readonly CopilotAgentId[],
  task: CopilotTask,
  toolResults: readonly ToolResult[],
): AgentResult[] {
  const allEvidence = dedupeEvidence(toolResults.flatMap((item) => item.evidence));
  return selectedAgents.map((agent) => {
    if (agent === "SYNTHESIS") {
      const available = allEvidence.filter((item) => item.status === "FACT");
      const unavailable = allEvidence.filter((item) => item.status === "UNKNOWN");
      return {
        agent,
        summary:
          available.length === 0
            ? "No verified evidence is available; the answer will remain an insufficient-data report."
            : `Reconciled ${available.length} verified evidence item(s) across ${task.toLowerCase()} analysts.`,
        findings: available.slice(0, 8).map((item) => ({
          agent,
          claim: `${item.kind}: ${item.value ?? item.explanation}`,
          status: item.status,
          evidenceIds: [item.id],
        })),
        conflicts:
          unavailable.length > 0
            ? ["Some requested data was unavailable and is not treated as evidence."]
            : [],
        missingData: unavailable.slice(0, 5).map((item) => `${item.kind}: ${item.explanation}`),
      };
    }

    const relevant = toolResults.filter((item) => AGENT_TOOLS[agent].includes(item.name));
    const findings = relevant
      .flatMap((item) => item.evidence)
      .filter((item) => item.status !== "UNKNOWN")
      .slice(0, 6)
      .map((item) => ({
        agent,
        claim: `${item.kind}: ${item.value ?? item.explanation}`,
        status: item.status,
        evidenceIds: [item.id],
      }));
    const missing = relevant
      .filter((item) => !item.ok)
      .map((item) => `${item.name}: ${item.error ?? "data unavailable"}`)
      .concat(
        relevant
          .flatMap((item) => item.evidence)
          .filter((item) => item.status === "UNKNOWN")
          .slice(0, 4)
          .map((item) => `${item.kind}: ${item.explanation}`),
      );

    // Cross-agent conflicts are checked against the full evidence set, not just
    // this analyst's allowlist; a RISK analyst must still see a SETUP label.
    const risk = toolResults.find(
      (item) => item.name === "risk.evaluate" || item.name === "risk.overview",
    );
    const setup = toolResults.find(
      (item) => item.name === "setup.latest" || item.name === "scanner.candidate",
    );
    const conflicts: string[] = [];
    const riskData = risk?.data as
      { decision?: { outcome?: string }; outcome?: string } | undefined;
    const setupData = setup?.data as
      { evaluations?: { outcome?: string }[]; candidate?: { decision?: string } } | undefined;
    const riskOutcome = riskData?.decision?.outcome ?? riskData?.outcome;
    const setupOutcome = setupData?.evaluations?.[0]?.outcome ?? setupData?.candidate?.decision;
    if (
      riskOutcome === "BLOCK" &&
      setupOutcome &&
      setupOutcome !== "NO_TRADE" &&
      setupOutcome !== "INSUFFICIENT_DATA"
    ) {
      conflicts.push(
        "Risk engine BLOCK conflicts with a setup-level candidate label; the hard block is authoritative.",
      );
    }

    return {
      agent,
      summary:
        findings.length > 0
          ? `${agent} produced ${findings.length} bounded finding(s) from first-party tools.`
          : AGENT_NO_DATA[agent],
      findings,
      conflicts: Array.from(new Set(conflicts)),
      missingData: Array.from(new Set(missing)).slice(0, 6),
    };
  });
}
