import { describe, expect, it } from "vitest";

import { buildContextEnvelope } from "@/lib/ai-copilot/context";
import { createEvidence } from "@/lib/ai-copilot/evidence";

describe("Copilot context envelope", () => {
  const evidence = createEvidence({
    status: "FACT",
    source: "RiskGuard market data",
    kind: "Stored candle",
    explanation: "Completed candle supplied by the market data service.",
    value: "EURUSD H4 close 1.0842",
    instrument: "EURUSD",
    timeframe: "H4",
    timestamp: "2026-01-01T00:00:00.000Z",
  });

  it("includes only explicit fields and redacts secret-like values", () => {
    const result = buildContextEnvelope({
      mode: "STANDARD",
      selection: { instrument: "EURUSD", notes: "api_key: sk-abcdefghijklmnopqrstuvwxyz" },
      evidence: [evidence],
      history: [{ role: "user", content: "Explain the stored H4 close." }],
      toolExecutions: [{ name: "market.status", ok: true, durationMs: 12, evidenceCount: 1 }],
      preferences: { analysisStyle: "BALANCED", apiToken: "gsk_abcdefghijklmnopqrstuvwx" },
    });

    expect(result.contextText).toContain("EURUSD");
    expect(result.contextText).toContain(evidence.id);
    expect(result.contextText).toContain("market.status ok 12ms");
    expect(result.sharedContext.suppliedContext).toMatchObject({ instrument: "EURUSD" });
    expect(JSON.stringify(result.sharedContext)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(JSON.stringify(result.sharedContext)).not.toContain("gsk_abcdefghijklmnopqrstuvwx");
    expect(result.truncated).toBe(false);
  });

  it("trims prompt text in QUICK mode without hiding the disclosure payload", () => {
    const longEvidence = createEvidence({
      status: "UNKNOWN",
      source: "RiskGuard",
      kind: "Long note",
      explanation: "x".repeat(20_000),
    });
    const result = buildContextEnvelope({
      mode: "QUICK",
      evidence: [longEvidence],
      history: Array.from({ length: 8 }, (_, index) => ({
        role: "user" as const,
        content: `turn-${index}: ${"y".repeat(900)}`,
      })),
    });

    expect(result.contextText.length).toBeLessThanOrEqual(6_000);
    expect(result.truncated).toBe(true);
    expect((result.sharedContext.evidence as unknown[])[0]).toBeDefined();
  });
});
