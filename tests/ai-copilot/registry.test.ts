import { describe, expect, it } from "vitest";

import {
  COPILOT_TOOL_DEFINITIONS,
  getToolDefinition,
  serializeToolOutput,
  toolRequiresPermission,
} from "@/lib/ai-copilot/tools/registry";
import { COPILOT_TOOL_NAMES } from "@/lib/ai-copilot/validation";
import { COPILOT_MODE_LIMITS } from "@/lib/ai-copilot/constants";

describe("Copilot tool registry", () => {
  it("exposes exactly the validated allowlist", () => {
    expect(Object.keys(COPILOT_TOOL_DEFINITIONS).sort()).toEqual([...COPILOT_TOOL_NAMES].sort());
    expect(getToolDefinition("broker.placeOrder")).toBeNull();
    expect(Object.values(COPILOT_TOOL_DEFINITIONS).every((tool) => tool.timeoutMs > 0)).toBe(true);
    expect(COPILOT_MODE_LIMITS.DEEP.maxToolCalls).toBeGreaterThan(
      COPILOT_MODE_LIMITS.QUICK.maxToolCalls,
    );
  });

  it("uses Zod schemas for every tool and gates the risk evaluator separately", () => {
    expect(
      COPILOT_TOOL_DEFINITIONS["market.candles"].schema.safeParse({
        symbol: "EURUSD",
        timeframe: "H4",
        limit: 12,
      }).success,
    ).toBe(true);
    expect(
      COPILOT_TOOL_DEFINITIONS["market.candles"].schema.safeParse({
        symbol: "EURUSD",
        timeframe: "H4",
        limit: 999,
      }).success,
    ).toBe(false);
    expect(toolRequiresPermission("risk.evaluate", ["risk:read"])).toBe(false);
    expect(toolRequiresPermission("risk.evaluate", ["risk:read", "risk:evaluate"])).toBe(true);
    expect(COPILOT_TOOL_DEFINITIONS["risk.evaluate"].mutatesState).toBe(true);
  });

  it("serializes Decimal/Date/BigInt safely and truncates large output", () => {
    const serialized = serializeToolOutput(
      { date: new Date("2026-01-01T00:00:00.000Z"), big: 10n, bytes: Buffer.from("abc") },
      1_000,
    );
    expect(serialized).toContain("2026-01-01T00:00:00.000Z");
    expect(serialized).toContain('"big": "10"');
    expect(serialized).toContain("[binary omitted]");
    expect(serializeToolOutput({ value: "x".repeat(500) }, 100)).toContain("[truncated]");
  });
});
