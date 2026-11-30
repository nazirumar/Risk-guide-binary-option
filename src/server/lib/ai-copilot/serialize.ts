import { Prisma } from "@prisma/client";

import { redactSecrets } from "@/lib/ai-copilot/security";
import type {
  AnalysisSnapshot,
  CopilotConversationDTO,
  CopilotConversationDetailDTO,
  CopilotMessageDTO,
} from "@/lib/ai-copilot/contracts";

/** Convert mixed Prisma/Decimal/Date values into a safe JSON value. */
export function toJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return redactSecrets(value);
  if (typeof value === "number" || typeof value === "boolean") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return "[binary omitted]";
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (value instanceof Map) {
    return Object.fromEntries(
      Array.from(value.entries()).map(([k, v]) => [String(k), toJsonValue(v)]),
    );
  }
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    const ctor = (value as { constructor?: { name?: string } }).constructor?.name;
    if (ctor === "Decimal") return String(value);
    for (const [key, item] of Object.entries(value)) {
      output[key] = /key|secret|token|password|authorization/i.test(key)
        ? "[redacted]"
        : toJsonValue(item);
    }
    return output;
  }
  return null;
}

export function asJsonInput(value: unknown): Prisma.InputJsonValue {
  const json = toJsonValue(value);
  return (json && typeof json === "object" ? json : {}) as Prisma.InputJsonValue;
}

/** Explicit null for optional Json columns (Prisma requires JsonNull, not JS null). */
export function asNullableJsonInput(
  value: unknown,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput {
  return value == null ? Prisma.JsonNull : asJsonInput(value);
}

export function serializeAnalysis(value: unknown): AnalysisSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const snapshot = toJsonValue(value) as AnalysisSnapshot;
  const required: (keyof AnalysisSnapshot)[] = [
    "task",
    "mode",
    "source",
    "content",
    "evidence",
    "agentResults",
    "toolExecutions",
    "sharedContext",
    "dataFreshness",
    "createdAt",
  ];
  if (required.some((key) => snapshot[key] === undefined)) return null;
  return snapshot;
}

export type ConversationRow = {
  id: string;
  title: string;
  archived: boolean;
  createdAt: Date;
  updatedAt: Date;
  _count?: { messages: number };
};

export function serializeConversation(
  row: ConversationRow,
  messageCount?: number,
): CopilotConversationDTO {
  return {
    id: row.id,
    title: row.title,
    archived: row.archived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    messageCount: messageCount ?? row._count?.messages ?? 0,
  };
}

export type MessageRow = {
  id: string;
  role: string;
  content: string;
  source: string | null;
  task: string | null;
  mode: string | null;
  provider: string | null;
  model: string | null;
  sharedContext: unknown;
  analysis: unknown;
  createdAt: Date;
};

export function serializeMessage(row: MessageRow): CopilotMessageDTO {
  return {
    id: row.id,
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content,
    source: row.source ?? null,
    task: (row.task as CopilotMessageDTO["task"]) ?? null,
    mode: (row.mode as CopilotMessageDTO["mode"]) ?? null,
    provider: row.provider ?? null,
    model: row.model ?? null,
    sharedContext: row.sharedContext ?? null,
    analysis: serializeAnalysis(row.analysis),
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeConversationDetail(
  row: ConversationRow,
  messages: MessageRow[],
): CopilotConversationDetailDTO {
  return {
    ...serializeConversation(row, messages.length),
    messages: messages.map(serializeMessage),
  };
}
