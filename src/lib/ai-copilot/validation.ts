import { z } from "zod";

import {
  COPILOT_MODES,
  COPILOT_TASKS,
  EVIDENCE_STATUSES,
  FOREX_TIMEFRAMES,
  METHODOLOGY_PROFILES,
  SETUP_ASSESSMENTS,
} from "./constants";
import type {
  CopilotMode,
  CopilotTask,
  EvidenceStatus,
  MethodologyProfile,
  SetupAssessment,
} from "./contracts";

const instrument = z
  .string()
  .trim()
  .min(3)
  .max(24)
  .regex(/^[A-Z0-9._/-]+$/i, "Use a symbol such as EURUSD or EUR/USD.");

const timeframe = z.enum(FOREX_TIMEFRAMES);
const methodology = z.enum(
  METHODOLOGY_PROFILES.map((item) => item.id) as [MethodologyProfile, ...MethodologyProfile[]],
);

export const copilotContextSchema = z.object({
  instrument: instrument.optional().nullable(),
  accountId: z.string().trim().max(64).optional().nullable(),
  timeframe: timeframe.optional().nullable(),
  session: z.string().trim().max(40).optional().nullable(),
  candidateId: z.string().trim().max(64).optional().nullable(),
  strategyId: z.string().trim().max(64).optional().nullable(),
  planId: z.string().trim().max(64).optional().nullable(),
  positionId: z.string().trim().max(64).optional().nullable(),
  backtestRunId: z.string().trim().max(64).optional().nullable(),
  replaySessionId: z.string().trim().max(64).optional().nullable(),
  methodology: z.array(methodology).max(6).optional(),
  timeframes: z.array(timeframe).max(9).optional(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const copilotSendMessageSchema = z.object({
  conversationId: z.string().trim().max(64).optional().nullable(),
  content: z.string().trim().min(1, "Write a question first.").max(4000),
  mode: z.enum(COPILOT_MODES),
  task: z.enum(COPILOT_TASKS),
  context: copilotContextSchema.default({}),
  attachmentId: z.string().trim().max(64).optional().nullable(),
});

export type CopilotSendMessageInput = z.infer<typeof copilotSendMessageSchema>;

export const copilotConversationIdSchema = z.object({
  conversationId: z.string().trim().min(1).max(64),
});

export const copilotSettingsSchema = z.object({
  enabled: z.boolean(),
  analysisStyle: z.enum(["CONCISE", "BALANCED", "DETAILED"]),
  responseLength: z.enum(["SHORT", "MEDIUM", "LONG"]),
  defaultInstrument: instrument,
  defaultTimeframes: z.array(timeframe).min(1).max(9),
  methodology: z.array(methodology).min(1).max(6),
  screenshotAnalysis: z.boolean(),
  tradingCoach: z.boolean(),
  conversationHistory: z.boolean(),
  memoryEnabled: z.boolean(),
  dataSharingConsent: z.boolean(),
});

export const copilotMemorySchema = z.object({
  fact: z.string().trim().min(3).max(240),
});

export const copilotAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  size: z
    .number()
    .int()
    .positive()
    .max(2 * 1024 * 1024),
  base64: z.string().min(32).max(3_000_000),
});

const positiveInt = z.number().int().positive().max(2000);
const boundedLimit = z.number().int().min(1).max(50).default(10);
const decimalString = z
  .string()
  .trim()
  .regex(/^-?\d+(\.\d{1,10})?$/, "Use a decimal number.");

export const copilotToolArgsSchemas = {
  "market.status": z.object({
    symbol: instrument,
    timeframes: z.array(timeframe).max(9).optional(),
  }),
  "market.candles": z.object({ symbol: instrument, timeframe, limit: boundedLimit }),
  "market.conditions": z.object({ symbol: instrument.optional() }),
  "research.structure": z.object({ symbol: instrument, timeframe, limit: boundedLimit }),
  "research.liquidity": z.object({ symbol: instrument, timeframe, limit: boundedLimit }),
  "research.mtf": z.object({ symbol: instrument, timeframes: z.array(timeframe).min(2).max(5) }),
  "scanner.dashboard": z.object({}),
  "scanner.candidate": z.object({ candidateId: z.string().trim().min(1).max(64) }),
  "news.risk": z.object({ symbol: instrument }),
  "news.articles": z.object({ symbol: instrument.optional(), limit: boundedLimit }),
  "risk.overview": z.object({ accountId: z.string().trim().max(64).optional() }),
  "risk.evaluate": z.object({
    accountId: z.string().trim().min(1).max(64),
    symbol: instrument,
    direction: z.enum(["LONG", "SHORT"]),
    entryPrice: decimalString,
    stopLossPrice: decimalString.optional(),
    volumeLots: decimalString,
  }),
  "setup.latest": z.object({ symbol: instrument.optional(), limit: boundedLimit }),
  "strategy.list": z.object({ limit: boundedLimit }),
  "strategy.backtests": z.object({ limit: boundedLimit }),
  "journal.performance": z.object({ days: z.number().int().min(7).max(365).default(90) }),
  "planner.dashboard": z.object({}),
  "planner.plan": z.object({ planId: z.string().trim().min(1).max(64) }),
  "knowledge.search": z.object({ query: z.string().trim().min(2).max(120) }),
  "memory.list": z.object({}),
  "screenshot.analyze": z.object({
    attachmentId: z.string().trim().min(1).max(64),
    question: z.string().trim().max(500).optional(),
  }),
} as const;

export type CopilotToolName = keyof typeof copilotToolArgsSchemas;

export const COPILOT_TOOL_NAMES = Object.keys(copilotToolArgsSchemas) as CopilotToolName[];

export function isCopilotToolName(value: unknown): value is CopilotToolName {
  return typeof value === "string" && COPILOT_TOOL_NAMES.includes(value as CopilotToolName);
}

export function parseToolArgs(name: CopilotToolName, raw: Record<string, unknown>) {
  return copilotToolArgsSchemas[name].safeParse(raw);
}

export function parseMode(value: unknown): CopilotMode {
  return COPILOT_MODES.find((item) => item === value) ?? "STANDARD";
}

export function parseTask(value: unknown): CopilotTask {
  return COPILOT_TASKS.find((item) => item === value) ?? "GENERAL";
}

export function parseEvidenceStatus(value: unknown): EvidenceStatus {
  return EVIDENCE_STATUSES.find((item) => item === value) ?? "UNKNOWN";
}

export function parseSetupAssessment(value: unknown): SetupAssessment {
  return SETUP_ASSESSMENTS.find((item) => item === value) ?? "INSUFFICIENT DATA";
}

export const maxHistoryMessages = z.number().int().min(0).max(50).default(8);
export const safeLimit = z.number().int().min(1).max(50).default(10);
export const safePositiveInt = positiveInt;
