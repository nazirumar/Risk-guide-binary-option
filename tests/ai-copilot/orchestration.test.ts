import { describe, expect, it } from "vitest";

import {
  assertWorkflowBounds,
  enforceToolBudget,
  needsMultiAgentWorkflow,
  selectAgents,
} from "@/lib/ai-copilot/orchestration";
import { planCopilotTools } from "@/lib/ai-copilot/tool-planner";
import type { CopilotContextSelection } from "@/lib/ai-copilot/contracts";

describe("Copilot task orchestration", () => {
  const context: CopilotContextSelection = {
    instrument: "EURUSD",
    timeframe: "H4",
    timeframes: ["D1", "H4"],
    accountId: "acc_1",
    candidateId: "cand_1",
  };

  it("selects bounded agent sets per mode and always includes synthesis when needed", () => {
    expect(selectAgents("GENERAL", "QUICK")).toEqual([]);
    const deep = selectAgents("SETUP_REVIEW", "DEEP");
    expect(deep).toContain("SYNTHESIS");
    expect(deep.length).toBeLessThanOrEqual(8);
    expect(needsMultiAgentWorkflow("MARKET_ANALYSIS", "STANDARD")).toBe(true);
  });

  it("enforces mode tool budgets", () => {
    expect(enforceToolBudget("QUICK", 20)).toBe(3);
    expect(enforceToolBudget("STANDARD", 20)).toBe(10);
    expect(enforceToolBudget("DEEP", 20)).toBe(18);
  });

  it("rejects agent, tool, and elapsed-time overruns", () => {
    expect(() =>
      assertWorkflowBounds({ mode: "QUICK", agentCount: 2, toolCallCount: 1, elapsedMs: 100 }),
    ).toThrow(/Agent/);
    expect(() =>
      assertWorkflowBounds({ mode: "QUICK", agentCount: 1, toolCallCount: 4, elapsedMs: 100 }),
    ).toThrow(/Tool/);
    expect(() =>
      assertWorkflowBounds({ mode: "QUICK", agentCount: 1, toolCallCount: 1, elapsedMs: 60_000 }),
    ).toThrow(/time/);
  });

  it("plans only first-party tools and gates risk evaluation on a typed proposal", () => {
    const tools = planCopilotTools("SETUP_REVIEW", context);
    expect(tools).toContain("setup.latest");
    expect(tools).toContain("risk.overview");
    expect(tools).not.toContain("broker.placeOrder");
    expect(tools).not.toContain("risk.evaluate");

    const withProposal = planCopilotTools("SETUP_REVIEW", {
      ...context,
      notes: "LONG EURUSD entry 1.0842 SL 1.0820 0.10 lots",
    });
    expect(withProposal).toContain("risk.evaluate");
  });
});
