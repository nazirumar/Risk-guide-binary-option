import type { AIEvidence, EvidenceStatus } from "./contracts";
import { neutralizeInstructions } from "./security";

function evidenceId(evidence: Omit<AIEvidence, "id">): string {
  return `${evidence.kind}:${evidence.source}:${evidence.instrument ?? ""}:${evidence.timeframe ?? ""}:${evidence.timestamp ?? ""}`;
}

export function createEvidence(input: Omit<AIEvidence, "id">): AIEvidence {
  return {
    ...input,
    id: evidenceId(input),
    explanation: neutralizeInstructions(input.explanation, 600),
    value: input.value ? neutralizeInstructions(input.value, 400) : input.value,
  };
}

export function unknownEvidence(kind: string, explanation: string, source = "system"): AIEvidence {
  return createEvidence({ status: "UNKNOWN", source, kind, explanation });
}

export function sortEvidence(evidence: AIEvidence[]): AIEvidence[] {
  const rank: Record<EvidenceStatus, number> = {
    FACT: 0,
    INTERPRETATION: 1,
    HYPOTHESIS: 2,
    UNKNOWN: 3,
  };
  return [...evidence].sort((a, b) => rank[a.status] - rank[b.status] || a.id.localeCompare(b.id));
}

export function dedupeEvidence(evidence: AIEvidence[]): AIEvidence[] {
  const seen = new Set<string>();
  return sortEvidence(evidence).filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function evidenceIsStale(evidence: AIEvidence, nowMs: number, maxAgeMs: number): boolean {
  if (!evidence.timestamp) return true;
  const parsed = Date.parse(evidence.timestamp);
  return !Number.isFinite(parsed) || nowMs - parsed > maxAgeMs;
}

export function formatEvidenceForPrompt(evidence: AIEvidence[]): string {
  if (evidence.length === 0) return "No system evidence was supplied.";
  return dedupeEvidence(evidence)
    .map((item) => {
      const meta = [
        item.status,
        item.source,
        item.instrument ?? "",
        item.timeframe ?? "",
        item.timestamp ?? "",
        item.provider ?? "",
        item.freshness ?? "",
      ]
        .filter(Boolean)
        .join(" | ");
      return `[${item.id}] ${meta}\nvalue: ${item.value ?? "not supplied"}\nnote: ${item.explanation}`;
    })
    .join("\n\n");
}

export function evidenceSummary(evidence: AIEvidence[]): Record<EvidenceStatus, number> {
  const summary: Record<EvidenceStatus, number> = {
    FACT: 0,
    INTERPRETATION: 0,
    HYPOTHESIS: 0,
    UNKNOWN: 0,
  };
  for (const item of evidence) summary[item.status]++;
  return summary;
}
