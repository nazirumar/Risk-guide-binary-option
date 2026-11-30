import { COPILOT_DISCLAIMER } from "./constants";
import { redactSecrets } from "./security";
import type {
  AIEvidence,
  AgentResult,
  AnalysisSnapshot,
  CopilotTask,
  SetupAssessment,
} from "./contracts";
import { assessmentLabel } from "./assessment";
import { dedupeEvidence, evidenceSummary } from "./evidence";

export function withDisclaimer(answer: string): string {
  const trimmed = answer.trim();
  if (!trimmed) return COPILOT_DISCLAIMER;
  return trimmed.includes(COPILOT_DISCLAIMER)
    ? trimmed
    : `${trimmed}\n\n---\n${COPILOT_DISCLAIMER}`;
}

function evidenceLine(evidence: AIEvidence): string {
  const meta = [evidence.instrument, evidence.timeframe, evidence.timestamp, evidence.freshness]
    .filter(Boolean)
    .join(" · ");
  return `- **${evidence.status}** · ${evidence.source} · ${evidence.kind}${meta ? ` · ${meta}` : ""}: ${evidence.value ?? evidence.explanation}`;
}

/**
 * Deterministic answer used when no provider is configured or provider calls
 * fail. It is intentionally factual and never guesses a directional bias.
 */
export function buildFallbackAnswer(input: {
  task: CopilotTask;
  question: string;
  evidence: AIEvidence[];
  agents: AgentResult[];
  assessment?: SetupAssessment | null;
  dataFreshness: string;
}): string {
  const evidence = dedupeEvidence(input.evidence);
  const summary = evidenceSummary(evidence);
  const parts: string[] = [];

  parts.push(`## Copilot response (deterministic fallback)`);
  parts.push(
    input.evidence.length === 0
      ? "No first-party system data was available for this question. Nothing has been inferred about current prices, structure, or news."
      : `I found ${evidence.length} evidence item(s): ${summary.FACT} fact, ${summary.INTERPRETATION} interpretation, ${summary.HYPOTHESIS} hypothesis, ${summary.UNKNOWN} unknown.`,
  );

  if (input.assessment) {
    parts.push(`**Setup assessment:** ${assessmentLabel(input.assessment)}.`);
  }

  if (input.task === "MARKET_ANALYSIS" || input.task === "SETUP_REVIEW") {
    parts.push(
      "I cannot assign a bullish or bearish bias without confirmed higher-timeframe data. Lower-timeframe signals are not treated as overrides.",
    );
  }

  if (evidence.length > 0) {
    parts.push(`## Evidence`);
    parts.push(...evidence.slice(0, 12).map(evidenceLine));
  }

  const missing = input.agents.flatMap((agent) => agent.missingData);
  if (missing.length > 0) {
    parts.push(`## Missing data`);
    parts.push(
      ...Array.from(new Set(missing))
        .slice(0, 8)
        .map((item) => `- ${item}`),
    );
  }

  const conflicts = input.agents.flatMap((agent) => agent.conflicts);
  if (conflicts.length > 0) {
    parts.push(`## Conflicts`);
    parts.push(
      ...Array.from(new Set(conflicts))
        .slice(0, 8)
        .map((item) => `- ${item}`),
    );
  }

  parts.push(`**Data status:** ${input.dataFreshness}.`);
  parts.push(
    "An AI provider is not available for a narrative answer. The deterministic evidence above is complete and unchanged.",
  );
  return withDisclaimer(parts.join("\n\n"));
}

export function buildAnalysisSnapshot(
  input: Omit<AnalysisSnapshot, "createdAt">,
): AnalysisSnapshot {
  return { ...input, createdAt: new Date().toISOString() };
}

export function sanitizeModelAnswer(answer: string): string {
  const safe = redactSecrets(answer ?? "");
  if (!safe.trim()) return COPILOT_DISCLAIMER;
  return withDisclaimer(safe);
}
