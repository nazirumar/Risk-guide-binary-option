import { COPILOT_MODE_LIMITS } from "./constants";
import type {
  AIEvidence,
  CopilotContextSelection,
  CopilotMode,
  ToolExecutionLog,
} from "./contracts";
import { dedupeEvidence, formatEvidenceForPrompt } from "./evidence";
import { neutralizeInstructions, redactObject } from "./security";

export interface CopilotHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ContextEnvelopeInput {
  mode: CopilotMode;
  selection?: CopilotContextSelection | null;
  evidence?: AIEvidence[];
  history?: CopilotHistoryTurn[];
  toolExecutions?: ToolExecutionLog[];
  preferences?: Record<string, unknown> | null;
}

export interface ContextEnvelope {
  sharedContext: Record<string, unknown>;
  contextText: string;
  truncated: boolean;
  evidenceCount: number;
}

/**
 * Build the exact payload that will be disclosed to the user and sent to the
 * model. Email, name, and unrelated account fields are intentionally absent.
 */
export function buildContextEnvelope(input: ContextEnvelopeInput): ContextEnvelope {
  const limit = COPILOT_MODE_LIMITS[input.mode].maxContextChars;
  const evidence = dedupeEvidence(input.evidence ?? []);
  const selection = input.selection ?? {};
  const sharedSelection = redactObject({
    instrument: selection.instrument ?? null,
    accountId: selection.accountId ?? null,
    timeframe: selection.timeframe ?? null,
    timeframes: selection.timeframes ?? [],
    session: selection.session ?? null,
    candidateId: selection.candidateId ?? null,
    strategyId: selection.strategyId ?? null,
    planId: selection.planId ?? null,
    positionId: selection.positionId ?? null,
    backtestRunId: selection.backtestRunId ?? null,
    replaySessionId: selection.replaySessionId ?? null,
    methodology: selection.methodology ?? [],
    notes: selection.notes ? neutralizeInstructions(selection.notes, 500) : null,
  });

  const sharedContext = {
    mode: input.mode,
    suppliedContext: sharedSelection,
    preferences: input.preferences ? redactObject(input.preferences) : null,
    evidence: evidence.map((item) => redactObject(item)),
    toolExecutions: (input.toolExecutions ?? []).map((item) => redactObject(item)),
    recentHistory: (input.history ?? []).map((item) => ({
      role: item.role,
      content: neutralizeInstructions(item.content, 1_000),
    })),
  };

  const sections = [
    `MODE: ${input.mode}`,
    `SUPPLIED CONTEXT:\n${JSON.stringify(sharedSelection, null, 2)}`,
    `EVIDENCE:\n${formatEvidenceForPrompt(evidence)}`,
    `TOOL ACTIVITY:\n${(input.toolExecutions ?? [])
      .map((item) => `${item.name} ${item.ok ? "ok" : "failed"} ${item.durationMs}ms`)
      .join("\n")}`,
    `RECENT CONVERSATION:\n${(input.history ?? [])
      .map((item) => `${item.role}: ${neutralizeInstructions(item.content, 1_000)}`)
      .join("\n")}`,
  ];

  const fullText = sections.join("\n\n");
  if (fullText.length <= limit) {
    return {
      sharedContext,
      contextText: fullText,
      truncated: false,
      evidenceCount: evidence.length,
    };
  }

  // Keep the original disclosure complete, but trim only the prompt text.
  const priority = [
    `MODE: ${input.mode}`,
    `SUPPLIED CONTEXT:\n${JSON.stringify(sharedSelection, null, 2)}`,
    `EVIDENCE:\n${formatEvidenceForPrompt(evidence)}`,
  ];
  let contextText = priority.join("\n\n");
  let truncated = true;
  if (contextText.length > limit) {
    contextText = contextText.slice(0, limit);
  } else {
    const remaining = limit - contextText.length;
    const historyText = sections.slice(3).join("\n\n");
    if (historyText.length > remaining) {
      contextText += `\n\n${historyText.slice(0, Math.max(0, remaining - 24))}\n[trimmed]`;
    } else {
      contextText += `\n\n${historyText}`;
      truncated = false;
    }
  }
  return { sharedContext, contextText, truncated, evidenceCount: evidence.length };
}
