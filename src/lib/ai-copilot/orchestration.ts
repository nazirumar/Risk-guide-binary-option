import { COPILOT_MODE_LIMITS } from "./constants";
import type { CopilotAgentId, CopilotMode, CopilotTask } from "./contracts";

const TASK_AGENTS: Record<CopilotTask, CopilotAgentId[]> = {
  GENERAL: [],
  EXPLAIN_CONCEPT: [],
  MARKET_ANALYSIS: ["CONTEXT", "STRUCTURE", "LIQUIDITY", "NEWS", "SYNTHESIS"],
  SETUP_REVIEW: ["CONTEXT", "STRUCTURE", "LIQUIDITY", "SETUP", "RISK", "NEWS", "SYNTHESIS"],
  CANDIDATE_INVESTIGATION: [
    "CONTEXT",
    "STRUCTURE",
    "LIQUIDITY",
    "SETUP",
    "RISK",
    "NEWS",
    "SYNTHESIS",
  ],
  STRATEGY_REVIEW: ["STRATEGY", "RISK", "SYNTHESIS"],
  PORTFOLIO_REVIEW: ["RISK", "CONTEXT", "STRATEGY", "SYNTHESIS"],
  TRADING_REVIEW: ["RISK", "STRATEGY", "SYNTHESIS"],
  PLAN_ASSISTANT: ["CONTEXT", "STRUCTURE", "SETUP", "RISK", "NEWS", "SYNTHESIS"],
  SCREENSHOT_ANALYSIS: ["CONTEXT", "STRUCTURE", "LIQUIDITY", "SETUP", "SYNTHESIS"],
};

/** Select the smallest useful agent set for a task and mode. */
export function selectAgents(task: CopilotTask, mode: CopilotMode): CopilotAgentId[] {
  const limit = COPILOT_MODE_LIMITS[mode].maxAgents;
  const candidates = TASK_AGENTS[task];
  if (limit <= 1) {
    return mode === "QUICK" && task !== "GENERAL" && task !== "EXPLAIN_CONCEPT"
      ? ["SYNTHESIS"]
      : [];
  }
  const selected = candidates.slice(0, limit);
  if (candidates.length > limit && !selected.includes("SYNTHESIS")) {
    selected[selected.length - 1] = "SYNTHESIS";
  }
  return selected;
}

export function needsMultiAgentWorkflow(task: CopilotTask, mode: CopilotMode): boolean {
  return selectAgents(task, mode).length > 0;
}

export function resourceBudget(mode: CopilotMode) {
  return COPILOT_MODE_LIMITS[mode];
}

export function enforceToolBudget(mode: CopilotMode, requested: number): number {
  return Math.max(0, Math.min(requested, resourceBudget(mode).maxToolCalls));
}

export function assertWorkflowBounds(input: {
  mode: CopilotMode;
  agentCount: number;
  toolCallCount: number;
  elapsedMs: number;
}): void {
  const budget = resourceBudget(input.mode);
  if (input.agentCount > budget.maxAgents) throw new Error("Agent iteration limit exceeded.");
  if (input.toolCallCount > budget.maxToolCalls) throw new Error("Tool-call limit exceeded.");
  if (input.elapsedMs > budget.timeoutMs)
    throw new Error("Analysis execution time limit exceeded.");
}

export function quickActionUsesAgents(task: CopilotTask): boolean {
  return TASK_AGENTS[task].length > 0;
}
