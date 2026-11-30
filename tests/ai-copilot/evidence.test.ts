import { describe, expect, it } from "vitest";

import {
  createEvidence,
  dedupeEvidence,
  evidenceIsStale,
  evidenceSummary,
  formatEvidenceForPrompt,
  unknownEvidence,
} from "@/lib/ai-copilot/evidence";

describe("Copilot evidence", () => {
  const fact = createEvidence({
    status: "FACT",
    source: "RiskGuard",
    kind: "Stored candle",
    explanation: "completed data",
    value: "EURUSD H4 close 1.0842",
    instrument: "EURUSD",
    timeframe: "H4",
    timestamp: "2026-01-01T00:00:00.000Z",
  });
  const unknown = unknownEvidence("Missing news", "Calendar is empty.", "RiskGuard news");

  it("labels status and produces a stable evidence id", () => {
    expect(fact.status).toBe("FACT");
    expect(fact.id).toContain("Stored candle");
    expect(unknown.status).toBe("UNKNOWN");
  });

  it("sorts facts before unknowns and deduplicates by id", () => {
    const result = dedupeEvidence([unknown, fact, { ...fact }]);
    expect(result).toHaveLength(2);
    expect(result[0].status).toBe("FACT");
    expect(result[1].status).toBe("UNKNOWN");
  });

  it("summarises all four evidence statuses", () => {
    expect(evidenceSummary([fact, unknown])).toEqual({
      FACT: 1,
      INTERPRETATION: 0,
      HYPOTHESIS: 0,
      UNKNOWN: 1,
    });
  });

  it("formats evidence with ids and labels for the prompt", () => {
    const text = formatEvidenceForPrompt([fact]);
    expect(text).toContain(`[${fact.id}]`);
    expect(text).toContain("FACT");
    expect(text).toContain("EURUSD H4 close 1.0842");
  });

  it("treats missing or old timestamps as stale", () => {
    const now = Date.parse("2026-01-02T00:00:00.000Z");
    expect(evidenceIsStale(fact, now, 60_000)).toBe(true);
    expect(evidenceIsStale(unknown, now, 60_000)).toBe(true);
  });
});
