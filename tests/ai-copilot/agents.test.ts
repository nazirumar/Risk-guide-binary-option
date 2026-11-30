import { describe, expect, it } from "vitest";

import { deriveAgentResults } from "@/lib/ai-copilot/agents";
import { createEvidence } from "@/lib/ai-copilot/evidence";
import type { ToolResult } from "@/lib/ai-copilot/contracts";

function result(name: string, evidence: ToolResult["evidence"], data?: unknown): ToolResult {
  return { name, ok: true, evidence, data, durationMs: 4 };
}

describe("Copilot deterministic analysts", () => {
  const structureEvidence = createEvidence({
    status: "FACT",
    source: "RiskGuard research",
    kind: "Structure",
    explanation: "Confirmed BOS from completed candles.",
    value: "BOS confirmed on H4",
    instrument: "EURUSD",
    timeframe: "H4",
  });
  const unknownNews = createEvidence({
    status: "UNKNOWN",
    source: "RiskGuard calendar",
    kind: "News risk",
    explanation: "No calendar rows were available.",
  });

  it("gives each analyst only its allowlisted tool evidence", () => {
    const results = deriveAgentResults(["STRUCTURE", "NEWS"], "MARKET_ANALYSIS", [
      result("research.structure", [structureEvidence]),
      result("news.risk", [unknownNews]),
    ]);
    const structure = results.find((item) => item.agent === "STRUCTURE");
    const news = results.find((item) => item.agent === "NEWS");

    expect(structure?.findings).toHaveLength(1);
    expect(structure?.findings[0].claim).toContain("BOS confirmed");
    expect(news?.findings).toHaveLength(0);
    expect(news?.missingData.join(" ")).toContain("No calendar rows");
  });

  it("reconciles verified and missing evidence in synthesis", () => {
    const [synthesis] = deriveAgentResults(["SYNTHESIS"], "MARKET_ANALYSIS", [
      result("research.structure", [structureEvidence]),
      result("news.risk", [unknownNews]),
    ]);
    expect(synthesis.findings).toHaveLength(1);
    expect(synthesis.conflicts.join(" ")).toContain("unavailable");
    expect(synthesis.missingData).toHaveLength(1);
  });

  it("reports a hard risk block as authoritative even with a setup candidate label", () => {
    const [risk] = deriveAgentResults(["RISK"], "SETUP_REVIEW", [
      result("risk.evaluate", [], { decision: { outcome: "BLOCK" } }),
      result("setup.latest", [], { evaluations: [{ outcome: "TRADE_CANDIDATE" }] }),
    ]);
    expect(risk.conflicts.join(" ")).toContain("hard block is authoritative");
  });
});
