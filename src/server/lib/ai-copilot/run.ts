/**
 * Phase 18M — bounded, evidence-grounded Copilot turn runner.
 *
 * The orchestration is task-based: the caller chooses one of the declared
 * Copilot tasks, and a deterministic planner selects first-party tools. The
 * model never chooses tool names, IDs, accounts, or prices. Provider output is
 * optional; deterministic evidence always remains the source of truth.
 */
import { getAIProvider } from "@/lib/ai/provider";
import { deriveAgentResults } from "@/lib/ai-copilot/agents";
import { applyRiskBlock, assessmentFromSetupResult } from "@/lib/ai-copilot/assessment";
import {
  buildAnalysisSnapshot,
  buildFallbackAnswer,
  sanitizeModelAnswer,
} from "@/lib/ai-copilot/answer";
import { COPILOT_DISCLAIMER, COPILOT_MODE_LIMITS } from "@/lib/ai-copilot/constants";
import type {
  AgentResult,
  AIEvidence,
  AnalysisSnapshot,
  CopilotContextSelection,
  CopilotMessageDTO,
  CopilotSettingsDTO,
  CopilotStreamEvent,
  SetupAssessment,
  ToolExecutionLog,
  ToolResult,
} from "@/lib/ai-copilot/contracts";
import { buildContextEnvelope } from "@/lib/ai-copilot/context";
import { dedupeEvidence, evidenceSummary } from "@/lib/ai-copilot/evidence";
import {
  assertWorkflowBounds,
  enforceToolBudget,
  selectAgents,
} from "@/lib/ai-copilot/orchestration";
import {
  agentSystemPrompt,
  buildAgentPrompt,
  buildDirectPrompt,
  buildSetupReviewPrompt,
  buildSynthesisPrompt,
  copilotSystemPrompt,
} from "@/lib/ai-copilot/prompts";
import { redactSecrets } from "@/lib/ai-copilot/security";
import { parseSetupProposal } from "@/lib/ai-copilot/setup-proposal";
import type { CopilotSendMessageInput } from "@/lib/ai-copilot/validation";
import type { CopilotToolName } from "@/lib/ai-copilot/validation";
import { planCopilotTools } from "@/lib/ai-copilot/tool-planner";
import { estimateTokens } from "@/lib/ai-copilot/tokens";
import { db } from "@/lib/db";
import {
  createCopilotConversation,
  getCopilotConversation,
  saveCopilotAssistantMessage,
  saveCopilotUserMessage,
} from "./persistence";
import { getCopilotSettings, providerCallsAllowed } from "./settings";
import { asJsonInput } from "./serialize";
import { copilotPermissions, executeCopilotTool } from "./tools";
import { estimateCostUsd, recordCopilotUsage, reserveCopilotMessage } from "./usage";

export interface CopilotRunInput {
  userId: string;
  request: CopilotSendMessageInput;
  signal?: AbortSignal;
  onEvent?: (event: CopilotStreamEvent) => void;
}

export interface CopilotRunResult {
  conversationId: string;
  userMessage: CopilotMessageDTO;
  assistantMessage: CopilotMessageDTO;
  analysis: AnalysisSnapshot;
}

function ensureActive(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("Generation stopped.");
  error.name = "AbortError";
  throw error;
}

function safeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : "The request could not be completed.";
  return redactSecrets(raw).slice(0, 200);
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === "AbortError");
}

function dataFreshness(results: readonly ToolResult[], evidence: readonly AIEvidence[]): string {
  const values = results
    .map((item) => item.freshness)
    .filter((value): value is string => Boolean(value));
  if (evidence.some((item) => item.status === "UNKNOWN")) return "SOME DATA IS UNAVAILABLE";
  if (values.some((value) => value.includes("STALE") || value.includes("UNKNOWN"))) return "STALE";
  if (values.some((value) => value.includes("DELAYED"))) return "DELAYED";
  if (values.length > 0) return "FRESH";
  return "UNKNOWN";
}

function toolArguments(
  name: CopilotToolName,
  input: CopilotSendMessageInput,
  settings: CopilotSettingsDTO,
): Record<string, unknown> {
  const selection = input.context ?? {};
  const symbol = selection.instrument ?? settings.defaultInstrument;
  const timeframes = selection.timeframes?.length
    ? selection.timeframes
    : settings.defaultTimeframes;
  const timeframe = selection.timeframe ?? timeframes[0] ?? "H4";
  const limit = input.mode === "QUICK" ? 8 : input.mode === "DEEP" ? 20 : 12;

  switch (name) {
    case "market.status":
      return { symbol, timeframes };
    case "market.candles":
      return { symbol, timeframe, limit };
    case "market.conditions":
      return { symbol };
    case "research.structure":
    case "research.liquidity":
      return { symbol, timeframe, limit };
    case "research.mtf":
      return { symbol, timeframes };
    case "scanner.dashboard":
      return {};
    case "scanner.candidate":
      return { candidateId: selection.candidateId };
    case "news.risk":
      return { symbol };
    case "news.articles":
      return { symbol, limit };
    case "risk.overview":
      return { accountId: selection.accountId ?? undefined };
    case "risk.evaluate": {
      const proposal = parseSetupProposal(selection.notes);
      if (!proposal || !selection.accountId) return {};
      return {
        accountId: selection.accountId,
        symbol,
        ...proposal,
      };
    }
    case "setup.latest":
      return { symbol, limit };
    case "strategy.list":
      return { limit };
    case "strategy.backtests":
      return { limit };
    case "journal.performance":
      return { days: input.mode === "DEEP" ? 180 : 90 };
    case "planner.dashboard":
      return {};
    case "planner.plan":
      return { planId: selection.planId };
    case "knowledge.search":
      return { query: input.content.slice(0, 120) };
    case "memory.list":
      return {};
    case "screenshot.analyze":
      return { attachmentId: input.attachmentId, question: input.content.slice(0, 500) };
    default:
      return {};
  }
}

function formatAgentResult(agent: AgentResult): string {
  const parts = [agent.summary];
  if (agent.findings.length > 0) {
    parts.push(
      ...agent.findings.slice(0, 6).map((finding) => `${finding.status}: ${finding.claim}`),
    );
  }
  if (agent.conflicts.length > 0) parts.push(`Conflicts: ${agent.conflicts.join("; ")}`);
  if (agent.missingData.length > 0) parts.push(`Missing: ${agent.missingData.join("; ")}`);
  return `${agent.agent}\n${parts.join("\n")}`.slice(0, 1_800);
}

function appendEvidenceSummary(content: string, evidence: readonly AIEvidence[]): string {
  const summary = evidenceSummary([...evidence]);
  const line = `**Evidence status:** FACT ${summary.FACT} · INTERPRETATION ${summary.INTERPRETATION} · HYPOTHESIS ${summary.HYPOTHESIS} · UNKNOWN ${summary.UNKNOWN}.`;
  if (content.includes("**Evidence status:**")) return content;
  return `${content.trim()}\n\n${line}`;
}

function emitTextChunks(text: string, onDelta?: (text: string) => void): void {
  if (!onDelta || !text) return;
  for (let index = 0; index < text.length; index += 240) {
    onDelta(text.slice(index, index + 240));
  }
}

function assessmentFor(
  task: CopilotSendMessageInput["task"],
  results: readonly ToolResult[],
): SetupAssessment | null {
  if (task !== "SETUP_REVIEW" && task !== "CANDIDATE_INVESTIGATION") return null;
  const setup = results.find((item) => item.name === "setup.latest");
  const data = setup?.data as
    { evaluations?: { outcome?: string; classification?: string }[] } | string | undefined;
  const parsed =
    typeof data === "string"
      ? (() => {
          try {
            return JSON.parse(data) as {
              evaluations?: { outcome?: string; classification?: string }[];
            };
          } catch {
            return null;
          }
        })()
      : data;
  let assessment = assessmentFromSetupResult(parsed?.evaluations?.[0] ?? null);

  const risk = results.find((item) => item.name === "risk.evaluate");
  if (risk) {
    const riskData = risk.data as { decision?: { outcome?: string } } | string | undefined;
    const decision =
      typeof riskData === "string"
        ? (() => {
            try {
              return (JSON.parse(riskData) as { decision?: { outcome?: string } }).decision;
            } catch {
              return undefined;
            }
          })()
        : riskData?.decision;
    assessment = applyRiskBlock(assessment, decision?.outcome);
  }
  return assessment;
}

async function auditMessage(
  userId: string,
  action: string,
  meta: Record<string, unknown>,
): Promise<void> {
  await db.auditLog.create({
    data: { userId, action, entity: "CopilotMessage", entityId: action, meta: asJsonInput(meta) },
  });
}

export async function runCopilotTurn(input: CopilotRunInput): Promise<CopilotRunResult> {
  const startedAt = Date.now();
  const { userId, request, signal, onEvent } = input;
  const settings = await getCopilotSettings(userId);
  if (!settings.enabled) {
    throw new Error("Enable the AI Forex Copilot in settings first.");
  }
  ensureActive(signal);
  await reserveCopilotMessage(userId);

  const context: CopilotContextSelection = request.context ?? {};
  const existing = request.conversationId
    ? await getCopilotConversation(userId, request.conversationId)
    : null;
  if (request.conversationId && !existing) {
    throw new Error("Conversation not found.");
  }

  const conversation =
    existing ?? (await createCopilotConversation(userId, request.content, context));

  const modeBudget = COPILOT_MODE_LIMITS[request.mode];
  const priorMessages = existing?.messages ?? [];
  const history = settings.conversationHistory
    ? priorMessages
        .filter((item) => item.role === "user" || item.role === "assistant")
        .slice(-modeBudget.maxHistoryMessages)
        .map((item) => ({ role: item.role, content: item.content }))
    : [];

  const plan = planCopilotTools(request.task, context);
  // Explicit user-selected context gets priority inside the mode budget.
  const explicitTools: CopilotToolName[] = [];
  if (request.task === "SCREENSHOT_ANALYSIS" && request.attachmentId) {
    explicitTools.push("screenshot.analyze");
  }
  if (settings.memoryEnabled) explicitTools.push("memory.list");
  const ordered = [...explicitTools, ...plan];
  const toolNames = Array.from(new Set(ordered)).slice(
    0,
    enforceToolBudget(request.mode, ordered.length),
  );
  const permissions = copilotPermissions(settings, context);
  const results: ToolResult[] = [];

  onEvent?.({ type: "status", message: "Reading first-party evidence…" });
  for (const name of toolNames) {
    ensureActive(signal);
    const result = await executeCopilotTool(
      { userId, settings, signal },
      { name, arguments: toolArguments(name, request, settings) },
      permissions,
    );
    results.push(result);
    onEvent?.({ type: "tool", name, ok: result.ok });
  }

  const evidence = dedupeEvidence(results.flatMap((item) => item.evidence));
  onEvent?.({ type: "evidence", evidence });
  const selectedAgents = selectAgents(request.task, request.mode);
  const agents = deriveAgentResults(selectedAgents, request.task, results);
  const toolExecutions: ToolExecutionLog[] = results.map((item) => ({
    name: item.name,
    ok: item.ok,
    durationMs: item.durationMs,
    error: item.error ? redactSecrets(item.error).slice(0, 300) : undefined,
    evidenceCount: item.evidence.length,
  }));
  const envelope = buildContextEnvelope({
    mode: request.mode,
    selection: context,
    evidence,
    history,
    toolExecutions,
    preferences: {
      analysisStyle: settings.analysisStyle,
      responseLength: settings.responseLength,
      methodology: context.methodology ?? settings.methodology,
    },
  });
  const assessment = assessmentFor(request.task, results);
  const freshness = dataFreshness(results, evidence);
  const elapsedMs = Date.now() - startedAt;
  assertWorkflowBounds({
    mode: request.mode,
    agentCount: agents.length,
    toolCallCount: results.length,
    elapsedMs,
  });

  const fallback = (note?: string): string => {
    const base = buildFallbackAnswer({
      task: request.task,
      question: request.content,
      evidence,
      agents,
      assessment,
      dataFreshness: freshness,
    });
    if (!note) return base;
    return base.replace(COPILOT_DISCLAIMER, `${note}\n\n---\n${COPILOT_DISCLAIMER}`);
  };

  let answer = fallback();
  let source: "ai" | "fallback" = "fallback";
  let providerName: string | null = null;
  let promptTokens = 0;
  let completionTokens = 0;

  const provider = providerCallsAllowed(settings) ? getAIProvider() : null;
  if (provider) {
    providerName = provider.name ?? "unknown";
    // One shared wall-clock deadline for every provider call in this turn.
    const deadline = startedAt + modeBudget.timeoutMs;
    const remainingTimeout = () => Math.max(0, deadline - Date.now());
    const analystOutputs = agents.map(formatAgentResult).join("\n\n");
    const maxAgentCalls = request.mode === "DEEP" ? 4 : request.mode === "STANDARD" ? 2 : 0;
    const narrated: string[] = [];

    for (const agent of agents
      .filter((item) => item.agent !== "SYNTHESIS")
      .slice(0, maxAgentCalls)) {
      ensureActive(signal);
      onEvent?.({ type: "status", message: `${agent.agent} analyst reviewing evidence…` });
      const system = agentSystemPrompt(agent.agent);
      const prompt = buildAgentPrompt(
        agent.agent,
        request.task,
        request.content,
        envelope.contextText,
      );
      promptTokens += estimateTokens(`${system}\n${prompt}`);
      try {
        const timeoutMs = remainingTimeout();
        if (timeoutMs <= 0) throw new Error("Analysis time budget exhausted.");
        const text = await provider.complete(prompt, system, {
          maxTokens: Math.min(500, modeBudget.maxTokens),
          temperature: 0.2,
          timeoutMs,
          signal,
        });
        completionTokens += estimateTokens(text);
        narrated.push(`${agent.agent}\n${redactSecrets(text).slice(0, 1_200)}`);
      } catch (error) {
        if (isAbort(error, signal)) throw error;
        narrated.push(`Deterministic result: ${formatAgentResult(agent)}`);
      }
    }

    const combinedOutputs = [analystOutputs, ...narrated].join("\n\n").slice(0, 12_000);
    const system = copilotSystemPrompt();
    const prompt =
      request.task === "SETUP_REVIEW"
        ? buildSetupReviewPrompt(request.content, envelope.contextText)
        : agents.length > 0
          ? buildSynthesisPrompt(request.content, envelope.contextText, combinedOutputs)
          : buildDirectPrompt(request.content, envelope.contextText);

    try {
      ensureActive(signal);
      const timeoutMs = remainingTimeout();
      if (timeoutMs <= 0) throw new Error("Analysis time budget exhausted.");
      onEvent?.({ type: "status", message: "Writing evidence-grounded answer…" });
      promptTokens += estimateTokens(`${system}\n${prompt}`);
      let generated = "";
      if (provider.streamComplete) {
        generated = await provider.streamComplete(
          prompt,
          system,
          {
            maxTokens: modeBudget.maxTokens,
            temperature: 0.2,
            timeoutMs,
            signal,
          },
          (chunk) => {
            generated += chunk;
            const safeChunk = redactSecrets(chunk);
            if (safeChunk) onEvent?.({ type: "delta", text: safeChunk });
          },
        );
      } else {
        generated = await provider.complete(prompt, system, {
          maxTokens: modeBudget.maxTokens,
          temperature: 0.2,
          timeoutMs,
          signal,
        });
        emitTextChunks(redactSecrets(generated), (chunk) =>
          onEvent?.({ type: "delta", text: chunk }),
        );
      }
      if (!generated.trim()) throw new Error("The provider returned no text.");
      answer = sanitizeModelAnswer(appendEvidenceSummary(generated, evidence));
      source = "ai";
      completionTokens += estimateTokens(generated);
    } catch (error) {
      if (isAbort(error, signal)) throw error;
      answer = fallback(
        `Provider analysis was unavailable (${safeError(error)}); deterministic evidence is unchanged.`,
      );
    }
  }

  ensureActive(signal);
  // Persist the turn only after it completes, so stop/error cannot leave an
  // orphan user bubble with no answer in the conversation history.
  const userMessage = await saveCopilotUserMessage({
    userId,
    conversationId: conversation.id,
    content: request.content,
    attachmentId: request.attachmentId ?? null,
  });
  const cost = estimateCostUsd(
    source === "ai" ? providerName : null,
    promptTokens,
    completionTokens,
  );
  const analysis = buildAnalysisSnapshot({
    task: request.task,
    mode: request.mode,
    instrument: context.instrument ?? settings.defaultInstrument,
    timeframe: context.timeframe ?? context.timeframes?.[0] ?? null,
    session: context.session ?? null,
    provider: source === "ai" ? providerName : null,
    model: source === "ai" ? settings.model : null,
    source,
    content: answer,
    assessment,
    evidence,
    agentResults: agents,
    toolExecutions,
    sharedContext: envelope.sharedContext,
    dataFreshness: freshness,
  });

  const assistantMessage = await saveCopilotAssistantMessage({
    userId,
    conversationId: conversation.id,
    content: answer,
    task: request.task,
    mode: request.mode,
    source,
    provider: source === "ai" ? providerName : null,
    model: source === "ai" ? settings.model : null,
    analysis,
    sharedContext: envelope.sharedContext,
    evidence,
    promptTokens,
    completionTokens,
    estimatedCostUsd: cost.toString(),
  });
  await recordCopilotUsage({
    userId,
    provider: source === "ai" ? providerName : null,
    promptTokens,
    completionTokens,
  });
  await auditMessage(userId, "COPILOT_MESSAGE_COMPLETED", {
    conversationId: conversation.id,
    task: request.task,
    mode: request.mode,
    source,
    provider: providerName,
    evidenceCount: evidence.length,
    toolCount: results.length,
  });
  onEvent?.({
    type: "analysis",
    analysis,
    userMessage,
    assistantMessage,
    conversationId: conversation.id,
  });

  return { conversationId: conversation.id, userMessage, assistantMessage, analysis };
}
