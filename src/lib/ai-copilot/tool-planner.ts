import type { CopilotContextSelection, CopilotTask } from "./contracts";
import { parseSetupProposal } from "./setup-proposal";
import type { CopilotToolName } from "./validation";

/**
 * Task-based, deterministic tool planning. The model never chooses tool names
 * or IDs; it can only ask for one of the exposed Copilot tasks. IDs come from
 * the authenticated user's context and are ownership-checked by the executor.
 */
export function planCopilotTools(
  task: CopilotTask,
  context: CopilotContextSelection,
): CopilotToolName[] {
  const tools = new Set<CopilotToolName>();
  const hasSymbol = Boolean(context.instrument);
  const hasTimeframe = Boolean(context.timeframe || (context.timeframes?.length ?? 0) > 0);

  switch (task) {
    case "MARKET_ANALYSIS":
      tools.add("knowledge.search");
      if (hasSymbol) {
        tools.add("market.status");
        tools.add("news.risk");
        if (hasTimeframe) tools.add("research.structure");
        if (hasTimeframe) tools.add("research.liquidity");
      }
      if (context.candidateId) tools.add("scanner.candidate");
      break;
    case "SETUP_REVIEW":
      tools.add("knowledge.search");
      tools.add("setup.latest");
      tools.add("risk.overview");
      if (hasSymbol && hasTimeframe) {
        tools.add("research.structure");
        tools.add("research.liquidity");
      }
      if (hasSymbol) tools.add("news.risk");
      break;
    case "CANDIDATE_INVESTIGATION":
      tools.add("scanner.dashboard");
      if (context.candidateId) tools.add("scanner.candidate");
      if (hasSymbol) tools.add("market.status");
      if (hasSymbol && hasTimeframe) tools.add("research.structure");
      if (hasSymbol && hasTimeframe) tools.add("research.liquidity");
      if (hasSymbol) tools.add("news.risk");
      break;
    case "STRATEGY_REVIEW":
      tools.add("strategy.list");
      tools.add("strategy.backtests");
      tools.add("knowledge.search");
      break;
    case "PORTFOLIO_REVIEW":
      tools.add("strategy.backtests");
      tools.add("risk.overview");
      tools.add("knowledge.search");
      break;
    case "TRADING_REVIEW":
      tools.add("journal.performance");
      tools.add("risk.overview");
      tools.add("knowledge.search");
      break;
    case "PLAN_ASSISTANT":
      tools.add("planner.dashboard");
      if (context.planId) tools.add("planner.plan");
      if (hasSymbol) {
        tools.add("market.status");
        tools.add("news.risk");
      }
      tools.add("knowledge.search");
      break;
    case "SCREENSHOT_ANALYSIS":
      if (context.notes) {
        // Notes are used only as a query string for the fixed knowledge index.
        tools.add("knowledge.search");
      }
      if (hasSymbol) tools.add("market.status");
      break;
    case "EXPLAIN_CONCEPT":
      tools.add("knowledge.search");
      break;
    case "GENERAL":
    default:
      tools.add("knowledge.search");
      break;
  }

  if (
    context.accountId &&
    (task === "SETUP_REVIEW" || task === "TRADING_REVIEW" || task === "PORTFOLIO_REVIEW")
  ) {
    tools.add("risk.overview");
  }
  // The only way an AI turn may supply prices/lots is an explicitly typed
  // proposal in the user's own notes. Ownership is still checked by the tool.
  if (
    context.accountId &&
    context.instrument &&
    task === "SETUP_REVIEW" &&
    parseSetupProposal(context.notes)
  ) {
    tools.add("risk.evaluate");
  }
  return Array.from(tools);
}
