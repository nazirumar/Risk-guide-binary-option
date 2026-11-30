import type { z } from "zod";

import type { ToolPermission } from "../contracts";
import { redactSecrets } from "../security";
import type { CopilotToolName } from "../validation";
import { copilotToolArgsSchemas } from "../validation";

export interface CopilotToolDefinition {
  name: CopilotToolName;
  description: string;
  permission: ToolPermission;
  /** Bounded wall-clock limit for one tool execution. */
  timeoutMs: number;
  /** Max serialized characters returned to prompt context. */
  maxOutputChars: number;
  /** True only for the risk-evaluation tool; always audit explicitly. */
  mutatesState?: boolean;
  schema: z.ZodType;
}

function define(
  name: CopilotToolName,
  description: string,
  permission: ToolPermission,
  options: Partial<CopilotToolDefinition> = {},
): CopilotToolDefinition {
  return {
    name,
    description,
    permission,
    timeoutMs: options.timeoutMs ?? 8_000,
    maxOutputChars: options.maxOutputChars ?? 6_000,
    mutatesState: options.mutatesState ?? false,
    schema: copilotToolArgsSchemas[name],
  };
}

/**
 * The complete allowlist. A request outside this map is rejected before any
 * parsing or execution. There are deliberately no SQL, shell, Python, browser,
 * arbitrary-fetch, broker, or mutation tools.
 */
export const COPILOT_TOOL_DEFINITIONS: Record<CopilotToolName, CopilotToolDefinition> = {
  "market.status": define(
    "market.status",
    "Read stored instrument specification, recent completed candles and freshness for selected timeframes.",
    "market:read",
  ),
  "market.candles": define(
    "market.candles",
    "Read a bounded window of completed candles from RiskGuard's stored market data.",
    "market:read",
    { maxOutputChars: 4_000 },
  ),
  "market.conditions": define(
    "market.conditions",
    "Read the worker-computed market condition/status rows for an instrument.",
    "market:read",
  ),
  "research.structure": define(
    "research.structure",
    "Run the deterministic market-structure analyser as of the last completed candle.",
    "research:read",
  ),
  "research.liquidity": define(
    "research.liquidity",
    "Run deterministic liquidity, order-block and FVG detection on completed candles.",
    "research:read",
  ),
  "research.mtf": define(
    "research.mtf",
    "Aggregate stored candles across selected timeframes without future-data leakage.",
    "research:read",
  ),
  "scanner.dashboard": define(
    "scanner.dashboard",
    "Read the authenticated user's scanner overview and configuration.",
    "scanner:read",
  ),
  "scanner.candidate": define(
    "scanner.candidate",
    "Read one owned scanner candidate with its stored evidence and lifecycle.",
    "scanner:read",
  ),
  "news.risk": define(
    "news.risk",
    "Evaluate stored economic-calendar news risk for an instrument.",
    "news:read",
  ),
  "news.articles": define(
    "news.articles",
    "Read a bounded list of stored, classified market news articles.",
    "news:read",
  ),
  "risk.overview": define(
    "risk.overview",
    "Read the authoritative forex risk overview for an owned account.",
    "risk:read",
  ),
  "risk.evaluate": define(
    "risk.evaluate",
    "Run the authoritative deterministic forex risk evaluator on a hypothetical proposal. Writes a risk evaluation audit row.",
    "risk:evaluate",
    { timeoutMs: 12_000, mutatesState: true },
  ),
  "setup.latest": define(
    "setup.latest",
    "Read the user's owned setup-intelligence evaluations and deterministic scores.",
    "risk:read",
  ),
  "strategy.list": define(
    "strategy.list",
    "List the user's owned strategy definitions and builder strategies.",
    "strategy:read",
  ),
  "strategy.backtests": define(
    "strategy.backtests",
    "List the user's completed backtest runs and summary analytics.",
    "strategy:read",
  ),
  "journal.performance": define(
    "journal.performance",
    "Compute bounded performance aggregates from the user's own recorded trades.",
    "journal:read",
    { timeoutMs: 12_000 },
  ),
  "planner.dashboard": define(
    "planner.dashboard",
    "Read the user's trade-plan overview and checklist state.",
    "planner:read",
  ),
  "planner.plan": define(
    "planner.plan",
    "Read one owned trade plan with its calc snapshot and history.",
    "planner:read",
  ),
  "knowledge.search": define(
    "knowledge.search",
    "Search the fixed RiskGuard methodology and safety knowledge index.",
    "knowledge:read",
    { timeoutMs: 2_000, maxOutputChars: 3_000 },
  ),
  "memory.list": define(
    "memory.list",
    "List the user's explicitly saved Copilot memory items.",
    "knowledge:read",
    { timeoutMs: 2_000 },
  ),
  "screenshot.analyze": define(
    "screenshot.analyze",
    "Analyse an authenticated uploaded chart image when the provider supports vision.",
    "research:read",
    { timeoutMs: 20_000, maxOutputChars: 4_000 },
  ),
};

export function getToolDefinition(name: string): CopilotToolDefinition | null {
  return Object.prototype.hasOwnProperty.call(COPILOT_TOOL_DEFINITIONS, name)
    ? COPILOT_TOOL_DEFINITIONS[name as CopilotToolName]
    : null;
}

export function allToolNames(): CopilotToolName[] {
  return Object.keys(COPILOT_TOOL_DEFINITIONS) as CopilotToolName[];
}

export function toolRequiresPermission(name: CopilotToolName, granted: readonly ToolPermission[]) {
  return granted.includes(COPILOT_TOOL_DEFINITIONS[name].permission);
}

export function serializeToolOutput(value: unknown, maxChars: number): string {
  let text: string;
  try {
    text = JSON.stringify(value, jsonReplacer, 2) ?? "null";
  } catch {
    text = "[unserializable tool output]";
  }
  const safe = redactSecrets(text);
  return safe.length > maxChars ? `${safe.slice(0, maxChars)}\n[truncated]` : safe;
}

function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  if (typeof value === "object" && value !== null) {
    const ctor = (value as { constructor?: { name?: string } }).constructor?.name;
    if (ctor === "Decimal") return String(value);
    if (ctor === "Buffer") return "[binary omitted]";
    if (value instanceof Uint8Array) return "[binary omitted]";
    // Buffer.toJSON() runs before the replacer, so a Node Buffer arrives here
    // as { type: "Buffer", data: number[] }. Never copy those bytes to a prompt.
    const maybeBuffer = value as { type?: unknown; data?: unknown };
    if (maybeBuffer.type === "Buffer" && Array.isArray(maybeBuffer.data)) return "[binary omitted]";
  }
  return value;
}
