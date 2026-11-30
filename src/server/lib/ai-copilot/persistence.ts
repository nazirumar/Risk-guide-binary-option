import type {
  AIEvidence,
  AnalysisSnapshot,
  CopilotContextSelection,
  CopilotConversationDTO,
  CopilotConversationDetailDTO,
  CopilotMessageDTO,
  CopilotMode,
  CopilotTask,
} from "@/lib/ai-copilot/contracts";
import { sanitizeExternalText } from "@/lib/ai-copilot/security";
import { db } from "@/lib/db";
import {
  asJsonInput,
  asNullableJsonInput,
  serializeConversation,
  serializeConversationDetail,
  serializeMessage,
} from "./serialize";

export function copilotConversationTitle(text: string): string {
  const clean = sanitizeExternalText(text, 60).trim();
  return clean.length > 0 ? clean : "New analysis";
}

const messageSelect = {
  id: true,
  role: true,
  content: true,
  source: true,
  task: true,
  mode: true,
  provider: true,
  model: true,
  sharedContext: true,
  analysis: true,
  createdAt: true,
} as const;

export async function listCopilotConversations(userId: string): Promise<CopilotConversationDTO[]> {
  const rows = await db.copilotConversation.findMany({
    where: { userId, archived: false },
    orderBy: { updatedAt: "desc" },
    take: 50,
    select: {
      id: true,
      title: true,
      archived: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { messages: true } },
    },
  });
  return rows.map((row) => serializeConversation(row, row._count.messages));
}

export async function getCopilotConversation(
  userId: string,
  id: string,
): Promise<CopilotConversationDetailDTO | null> {
  const row = await db.copilotConversation.findFirst({
    where: { id, userId },
    select: {
      id: true,
      title: true,
      archived: true,
      createdAt: true,
      updatedAt: true,
      messages: { orderBy: { createdAt: "asc" }, take: 100, select: messageSelect },
    },
  });
  if (!row) return null;
  return serializeConversationDetail(row, row.messages);
}

export async function createCopilotConversation(
  userId: string,
  title: string,
  context?: CopilotContextSelection | null,
): Promise<CopilotConversationDTO> {
  const row = await db.copilotConversation.create({
    data: {
      userId,
      title: copilotConversationTitle(title),
      lastContext: context ? asJsonInput(context) : undefined,
    },
    select: {
      id: true,
      title: true,
      archived: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { messages: true } },
    },
  });
  return serializeConversation(row, 0);
}

export async function updateCopilotConversation(
  userId: string,
  id: string,
  patch: { title?: string; archived?: boolean; context?: CopilotContextSelection | null },
): Promise<CopilotConversationDTO | null> {
  const owned = await db.copilotConversation.findFirst({
    where: { id, userId },
    select: { id: true },
  });
  if (!owned) return null;
  const row = await db.copilotConversation.update({
    where: { id },
    data: {
      title: patch.title ? copilotConversationTitle(patch.title) : undefined,
      archived: patch.archived,
      lastContext: patch.context === undefined ? undefined : asNullableJsonInput(patch.context),
    },
    select: {
      id: true,
      title: true,
      archived: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { messages: true } },
    },
  });
  return serializeConversation(row, row._count.messages);
}

export async function deleteCopilotConversation(userId: string, id: string): Promise<boolean> {
  const result = await db.copilotConversation.deleteMany({ where: { id, userId } });
  return result.count > 0;
}

export async function saveCopilotUserMessage(input: {
  userId: string;
  conversationId: string;
  content: string;
  attachmentId?: string | null;
}): Promise<CopilotMessageDTO> {
  const row = await db.copilotMessage.create({
    data: {
      userId: input.userId,
      conversationId: input.conversationId,
      role: "user",
      content: sanitizeExternalText(input.content, 4_000),
      attachmentId: input.attachmentId ?? null,
    },
    select: messageSelect,
  });
  await db.copilotConversation.update({
    where: { id: input.conversationId },
    data: { updatedAt: new Date() },
  });
  return serializeMessage(row);
}

export async function saveCopilotAssistantMessage(input: {
  userId: string;
  conversationId: string;
  content: string;
  task: CopilotTask;
  mode: CopilotMode;
  source: "ai" | "fallback";
  provider: string | null;
  model: string | null;
  analysis: AnalysisSnapshot;
  sharedContext: Record<string, unknown>;
  evidence: AIEvidence[];
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: string;
}): Promise<CopilotMessageDTO> {
  const row = await db.copilotMessage.create({
    data: {
      userId: input.userId,
      conversationId: input.conversationId,
      role: "assistant",
      content: input.content,
      source: input.source,
      task: input.task,
      mode: input.mode,
      provider: input.provider,
      model: input.model,
      analysis: asJsonInput(input.analysis),
      sharedContext: asJsonInput(input.sharedContext),
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      estimatedCostUsd: input.estimatedCostUsd,
    },
    select: messageSelect,
  });
  await db.copilotConversation.update({
    where: { id: input.conversationId },
    data: { updatedAt: new Date() },
  });
  return serializeMessage(row);
}

export async function saveCopilotAttachment(input: {
  userId: string;
  fileName: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array;
}): Promise<{ id: string; mimeType: string; fileName: string; size: number }> {
  const row = await db.copilotAttachment.create({
    data: {
      userId: input.userId,
      fileName: sanitizeExternalText(input.fileName, 160),
      mimeType: input.mimeType,
      size: input.size,
      data: Buffer.from(input.bytes),
    },
    select: { id: true, mimeType: true, fileName: true, size: true },
  });
  return row;
}

export async function getCopilotAttachment(
  userId: string,
  id: string,
): Promise<{ id: string; mimeType: string; fileName: string; data: Uint8Array } | null> {
  const row = await db.copilotAttachment.findFirst({
    where: { id, userId },
    select: { id: true, mimeType: true, fileName: true, data: true },
  });
  return row ? { ...row, data: new Uint8Array(row.data) } : null;
}

export async function listCopilotMemories(userId: string): Promise<{ id: string; fact: string }[]> {
  const rows = await db.copilotMemory.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: { id: true, fact: true },
  });
  return rows;
}

export async function addCopilotMemory(userId: string, fact: string): Promise<void> {
  const clean = sanitizeExternalText(fact, 240);
  const count = await db.copilotMemory.count({ where: { userId } });
  if (count >= 25) {
    throw new Error("Memory is full. Clear old items before adding more.");
  }
  await db.copilotMemory.upsert({
    where: { userId_fact: { userId, fact: clean } },
    create: { userId, fact: clean },
    update: {},
  });
}

export async function clearCopilotMemories(userId: string): Promise<number> {
  const result = await db.copilotMemory.deleteMany({ where: { userId } });
  return result.count;
}
