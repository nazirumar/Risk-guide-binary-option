import { COPILOT_SYSTEM_PROMPT } from "./constants";
import type { CopilotAgentId, CopilotTask } from "./contracts";
import { wrapUntrusted } from "./security";

const AGENT_DUTIES: Record<CopilotAgentId, string> = {
  CONTEXT:
    "Assess higher-timeframe context, trending versus ranging conditions, volatility, session, and directional bias. Do not let a lower timeframe override higher timeframe context.",
  STRUCTURE:
    "Separate confirmed BOS/MSS/CHOCH events from developing or potential structure. Never call an unconfirmed breakout confirmed.",
  LIQUIDITY:
    "Identify only liquidity levels supported by supplied data. State which levels are absent rather than estimating them.",
  SETUP:
    "Review entry model, FVG/order-block status, displacement, retest, rejection, confirmation, and invalidation. Report entering too early when evidence is missing.",
  RISK: "Explain account risk, exposure, RR, daily loss status, and warnings using authoritative engine output only. A hard block is final.",
  NEWS: "Use actual calendar rows and timezone-aware timestamps. Report blackout windows and missing calendar data honestly.",
  STRATEGY:
    "Compare the setup with actual configured strategy rules and available backtest/robustness evidence. Do not invent rules or statistics.",
  SYNTHESIS:
    "Combine supplied analyst outputs, remove duplicates, surface disagreements, prioritize verified evidence, and state what is missing. Never invent consensus.",
};

export function copilotSystemPrompt(): string {
  return COPILOT_SYSTEM_PROMPT;
}

export function agentSystemPrompt(agent: CopilotAgentId): string {
  return `${COPILOT_SYSTEM_PROMPT}\n\nYour assigned role is ${agent}. ${AGENT_DUTIES[agent]}`;
}

export function buildDirectPrompt(question: string, contextText: string): string {
  return [
    "Answer the user's question using the supplied context.",
    "Do not use outside market information.",
    "Keep the answer practical and code-free.",
    wrapUntrusted("context", contextText, 20_000),
    wrapUntrusted("user question", question, 4_000),
  ].join("\n\n");
}

export function buildAgentPrompt(
  agent: CopilotAgentId,
  task: CopilotTask,
  question: string,
  contextText: string,
): string {
  return [
    `Task: ${task}`,
    `Analyst: ${agent}`,
    AGENT_DUTIES[agent],
    "Return concise findings. Label claims as FACT, INTERPRETATION, HYPOTHESIS, or UNKNOWN.",
    "Do not restate private chain-of-thought. Provide only the result and supporting evidence ids.",
    wrapUntrusted("context", contextText, 20_000),
    wrapUntrusted("user question", question, 4_000),
  ].join("\n\n");
}

export function buildSynthesisPrompt(
  question: string,
  contextText: string,
  analystOutputs: string,
): string {
  return [
    "Produce the final research answer for the user.",
    "Use sections where helpful: Market Overview, Directional Context, Structure, Liquidity, Setup, Risk, News, Conclusion.",
    "Do not overstate certainty. Explicitly describe disagreement between analysts.",
    "Never claim a trade recommendation or execution.",
    wrapUntrusted("context", contextText, 20_000),
    wrapUntrusted("analyst outputs", analystOutputs, 20_000),
    wrapUntrusted("user question", question, 4_000),
  ].join("\n\n");
}

export function buildSetupReviewPrompt(question: string, contextText: string): string {
  return [
    "Produce a structured Trade Setup Review.",
    "Use only the controlled assessment labels supplied by the caller when an assessment is available.",
    "Include supporting evidence, conflicting evidence, missing confirmations, and invalidation conditions.",
    "Do not automatically recommend buy or sell.",
    wrapUntrusted("context", contextText, 20_000),
    wrapUntrusted("user setup details", question, 4_000),
  ].join("\n\n");
}
