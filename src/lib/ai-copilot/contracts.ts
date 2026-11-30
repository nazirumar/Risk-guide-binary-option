/**
 * Phase 18 — pure contracts for the AI Forex Copilot.
 *
 * These types are shared by browser, server, and tests. They must not contain
 * Prisma types, provider secrets, or raw database records.
 */

export const COPILOT_MODES = ["QUICK", "STANDARD", "DEEP"] as const;
export type CopilotMode = (typeof COPILOT_MODES)[number];

export const COPILOT_TASKS = [
  "GENERAL",
  "EXPLAIN_CONCEPT",
  "MARKET_ANALYSIS",
  "SETUP_REVIEW",
  "CANDIDATE_INVESTIGATION",
  "STRATEGY_REVIEW",
  "PORTFOLIO_REVIEW",
  "TRADING_REVIEW",
  "PLAN_ASSISTANT",
  "SCREENSHOT_ANALYSIS",
] as const;
export type CopilotTask = (typeof COPILOT_TASKS)[number];

export const COPILOT_AGENTS = [
  "CONTEXT",
  "STRUCTURE",
  "LIQUIDITY",
  "SETUP",
  "RISK",
  "NEWS",
  "STRATEGY",
  "SYNTHESIS",
] as const;
export type CopilotAgentId = (typeof COPILOT_AGENTS)[number];

export const EVIDENCE_STATUSES = ["FACT", "INTERPRETATION", "HYPOTHESIS", "UNKNOWN"] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

export const SETUP_ASSESSMENTS = [
  "STRONG SETUP",
  "VALID SETUP",
  "WAIT FOR CONFIRMATION",
  "WEAK SETUP",
  "INVALID SETUP",
  "NO TRADE",
  "INSUFFICIENT DATA",
] as const;
export type SetupAssessment = (typeof SETUP_ASSESSMENTS)[number];

export type MethodologyProfile = "ICT" | "SMC" | "CRT" | "PRICE_ACTION" | "TREND" | "CUSTOM";

export type ToolPermission =
  | "market:read"
  | "research:read"
  | "scanner:read"
  | "news:read"
  | "risk:read"
  | "risk:evaluate"
  | "strategy:read"
  | "journal:read"
  | "planner:read"
  | "planner:validate"
  | "knowledge:read";

export interface AIEvidence {
  id: string;
  status: EvidenceStatus;
  source: string;
  kind: string;
  instrument?: string | null;
  timeframe?: string | null;
  timestamp?: string | null;
  provider?: string | null;
  freshness?: string | null;
  value?: string | null;
  explanation: string;
  href?: string | null;
}

export interface ToolRequest {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  ok: boolean;
  name: string;
  data?: unknown;
  error?: string;
  evidence: AIEvidence[];
  durationMs: number;
  freshness?: string;
}

export interface ToolExecutionLog {
  name: string;
  ok: boolean;
  durationMs: number;
  error?: string;
  evidenceCount: number;
}

export interface AgentFinding {
  agent: CopilotAgentId;
  claim: string;
  status: EvidenceStatus;
  evidenceIds: string[];
}

export interface AgentResult {
  agent: CopilotAgentId;
  summary: string;
  findings: AgentFinding[];
  conflicts: string[];
  missingData: string[];
}

export interface AnalysisSnapshot {
  task: CopilotTask;
  mode: CopilotMode;
  instrument?: string | null;
  timeframe?: string | null;
  session?: string | null;
  provider?: string | null;
  model?: string | null;
  source: "ai" | "fallback";
  content: string;
  assessment?: SetupAssessment | null;
  evidence: AIEvidence[];
  agentResults: AgentResult[];
  toolExecutions: ToolExecutionLog[];
  sharedContext: Record<string, unknown>;
  dataFreshness: string;
  createdAt: string;
}

export interface CopilotContextSelection {
  instrument?: string | null;
  accountId?: string | null;
  timeframe?: string | null;
  session?: string | null;
  candidateId?: string | null;
  strategyId?: string | null;
  planId?: string | null;
  positionId?: string | null;
  backtestRunId?: string | null;
  replaySessionId?: string | null;
  methodology?: MethodologyProfile[];
  timeframes?: string[];
  notes?: string | null;
}

export interface CopilotMessageDTO {
  id: string;
  role: "user" | "assistant";
  content: string;
  source?: string | null;
  task?: CopilotTask | null;
  mode?: CopilotMode | null;
  provider?: string | null;
  model?: string | null;
  sharedContext?: unknown;
  analysis?: AnalysisSnapshot | null;
  createdAt: string;
}

export interface CopilotConversationDTO {
  id: string;
  title: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface CopilotConversationDetailDTO extends CopilotConversationDTO {
  messages: CopilotMessageDTO[];
}

export interface CopilotUsageDTO {
  messagesToday: number;
  messageLimit: number;
  tokensToday: number;
  estimatedCostUsd: number;
  provider: string | null;
  model: string | null;
}

export interface CopilotSettingsDTO {
  enabled: boolean;
  provider: string | null;
  model: string | null;
  analysisStyle: "CONCISE" | "BALANCED" | "DETAILED";
  responseLength: "SHORT" | "MEDIUM" | "LONG";
  defaultInstrument: string;
  defaultTimeframes: string[];
  methodology: MethodologyProfile[];
  screenshotAnalysis: boolean;
  tradingCoach: boolean;
  conversationHistory: boolean;
  memoryEnabled: boolean;
  dataSharingConsent: boolean;
}

export type CopilotStreamEvent =
  | { type: "status"; message: string }
  | { type: "tool"; name: string; ok: boolean }
  | { type: "evidence"; evidence: AIEvidence[] }
  | { type: "delta"; text: string }
  | {
      type: "analysis";
      analysis: AnalysisSnapshot;
      userMessage: CopilotMessageDTO;
      assistantMessage: CopilotMessageDTO;
      conversationId: string;
    }
  | { type: "error"; message: string }
  | { type: "done" };

export interface CopilotPreferences {
  methodology: MethodologyProfile[];
  instruments: string[];
  timeframes: string[];
  analysisStyle: CopilotSettingsDTO["analysisStyle"];
  explanationDetail: CopilotSettingsDTO["responseLength"];
  preferredSessions: string[];
}

export interface CopilotAttachmentDTO {
  id: string;
  mimeType: string;
  fileName: string;
  size: number;
  createdAt: string;
}

export function isCopilotMode(value: unknown): value is CopilotMode {
  return typeof value === "string" && (COPILOT_MODES as readonly string[]).includes(value);
}

export function isCopilotTask(value: unknown): value is CopilotTask {
  return typeof value === "string" && (COPILOT_TASKS as readonly string[]).includes(value);
}

export function isSetupAssessment(value: unknown): value is SetupAssessment {
  return typeof value === "string" && (SETUP_ASSESSMENTS as readonly string[]).includes(value);
}
