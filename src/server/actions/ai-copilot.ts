"use server";

/**
 * Phase 18M — AI Forex Copilot server actions.
 *
 * Every action calls requireUser() and scopes rows by that userId. The model
 * never sees a userId, provider key, email, name, or another user's data.
 */
import { revalidatePath } from "next/cache";

import {
  copilotAttachmentSchema,
  copilotConversationIdSchema,
  copilotMemorySchema,
  copilotSendMessageSchema,
  copilotSettingsSchema,
  copilotContextSchema,
} from "@/lib/ai-copilot/validation";
import type {
  AnalysisSnapshot,
  CopilotMessageDTO,
  CopilotSettingsDTO,
  CopilotUsageDTO,
} from "@/lib/ai-copilot/contracts";
import { redactSecrets } from "@/lib/ai-copilot/security";
import { db } from "@/lib/db";
import { rateLimitCopilotMessage, rateLimitCopilotUpload } from "@/lib/rate-limit";
import { requireUser } from "@/server/lib/require-user";
import {
  addCopilotMemory,
  clearCopilotMemories,
  createCopilotConversation,
  deleteCopilotConversation,
  getCopilotAttachment,
  getCopilotConversation,
  listCopilotConversations,
  listCopilotMemories,
  saveCopilotAttachment,
  updateCopilotConversation,
} from "@/server/lib/ai-copilot/persistence";
import { getCopilotSettings, updateCopilotSettings } from "@/server/lib/ai-copilot/settings";
import { getCopilotUsage } from "@/server/lib/ai-copilot/usage";
import { asJsonInput } from "@/server/lib/ai-copilot/serialize";
import { runCopilotTurn } from "@/server/lib/ai-copilot/run";

export type CopilotActionResult<T = undefined> = {
  ok: boolean;
  message: string;
  data?: T;
};

export type CopilotWorkspaceData = {
  settings: CopilotSettingsDTO;
  usage: CopilotUsageDTO;
  conversations: Awaited<ReturnType<typeof listCopilotConversations>>;
  memories: { id: string; fact: string }[];
};

async function audit(
  userId: string,
  action: string,
  entityId: string,
  meta: Record<string, unknown> = {},
) {
  await db.auditLog.create({
    data: { userId, action, entity: "Copilot", entityId, meta: asJsonInput(meta) },
  });
}

function revalidateCopilot() {
  revalidatePath("/app/forex/ai-copilot");
}

export async function getCopilotWorkspaceAction(): Promise<
  CopilotActionResult<CopilotWorkspaceData>
> {
  const { userId } = await requireUser();
  const [settings, usage, conversations, memories] = await Promise.all([
    getCopilotSettings(userId),
    getCopilotUsage(userId),
    listCopilotConversations(userId),
    listCopilotMemories(userId),
  ]);
  return { ok: true, message: "ok", data: { settings, usage, conversations, memories } };
}

export async function updateCopilotSettingsAction(
  raw: unknown,
): Promise<CopilotActionResult<CopilotSettingsDTO>> {
  const { userId } = await requireUser();
  const parsed = copilotSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid settings." };
  }
  const settings = await updateCopilotSettings(userId, parsed.data);
  await audit(userId, "COPILOT_SETTINGS_UPDATED", userId, {
    enabled: settings.enabled,
    dataSharingConsent: settings.dataSharingConsent,
    memoryEnabled: settings.memoryEnabled,
    tradingCoach: settings.tradingCoach,
  });
  revalidateCopilot();
  return { ok: true, message: "Copilot settings saved.", data: settings };
}

export async function createCopilotConversationAction(
  title?: string,
): Promise<CopilotActionResult<Awaited<ReturnType<typeof createCopilotConversation>>>> {
  const { userId } = await requireUser();
  const row = await createCopilotConversation(userId, title ?? "New analysis");
  await audit(userId, "COPILOT_CONVERSATION_CREATED", row.id, {});
  revalidateCopilot();
  return { ok: true, message: "Conversation created.", data: row };
}

export async function getCopilotConversationAction(
  conversationId: string,
): Promise<CopilotActionResult<Awaited<ReturnType<typeof getCopilotConversation>>>> {
  const { userId } = await requireUser();
  const parsed = copilotConversationIdSchema.safeParse({ conversationId });
  if (!parsed.success) return { ok: false, message: "Invalid conversation id." };
  const row = await getCopilotConversation(userId, parsed.data.conversationId);
  if (!row) return { ok: false, message: "Conversation not found." };
  return { ok: true, message: "ok", data: row };
}

export async function renameCopilotConversationAction(
  conversationId: string,
  title: string,
): Promise<CopilotActionResult> {
  const { userId } = await requireUser();
  const row = await updateCopilotConversation(userId, conversationId, { title });
  if (!row) return { ok: false, message: "Conversation not found." };
  await audit(userId, "COPILOT_CONVERSATION_RENAMED", conversationId, {});
  revalidateCopilot();
  return { ok: true, message: "Conversation renamed." };
}

export async function archiveCopilotConversationAction(
  conversationId: string,
  archived: boolean,
): Promise<CopilotActionResult> {
  const { userId } = await requireUser();
  const row = await updateCopilotConversation(userId, conversationId, { archived });
  if (!row) return { ok: false, message: "Conversation not found." };
  await audit(userId, "COPILOT_CONVERSATION_ARCHIVED", conversationId, { archived });
  revalidateCopilot();
  return { ok: true, message: archived ? "Conversation archived." : "Conversation restored." };
}

export async function deleteCopilotConversationAction(
  conversationId: string,
): Promise<CopilotActionResult> {
  const { userId } = await requireUser();
  const removed = await deleteCopilotConversation(userId, conversationId);
  if (!removed) return { ok: false, message: "Conversation not found." };
  await audit(userId, "COPILOT_CONVERSATION_DELETED", conversationId, {});
  revalidateCopilot();
  return { ok: true, message: "Conversation deleted." };
}

export async function addCopilotMemoryAction(fact: string): Promise<CopilotActionResult> {
  const { userId } = await requireUser();
  const settings = await getCopilotSettings(userId);
  if (!settings.memoryEnabled)
    return { ok: false, message: "Enable memory in Copilot settings first." };
  const parsed = copilotMemorySchema.safeParse({ fact });
  if (!parsed.success) return { ok: false, message: "Memory must be 3–240 characters." };
  await addCopilotMemory(userId, parsed.data.fact);
  await audit(userId, "COPILOT_MEMORY_ADDED", userId, { fact: parsed.data.fact });
  revalidateCopilot();
  return { ok: true, message: "Memory saved." };
}

export async function clearCopilotMemoriesAction(): Promise<
  CopilotActionResult<{ cleared: number }>
> {
  const { userId } = await requireUser();
  const cleared = await clearCopilotMemories(userId);
  await audit(userId, "COPILOT_MEMORY_CLEARED", userId, { cleared });
  revalidateCopilot();
  return { ok: true, message: "Memory cleared.", data: { cleared } };
}

export async function uploadCopilotScreenshotAction(
  raw: unknown,
): Promise<CopilotActionResult<{ id: string; mimeType: string; fileName: string; size: number }>> {
  const { userId } = await requireUser();
  const settings = await getCopilotSettings(userId);
  if (!settings.enabled || !settings.screenshotAnalysis) {
    return {
      ok: false,
      message: "Enable the Copilot and chart screenshot analysis in settings first.",
    };
  }
  const parsed = copilotAttachmentSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid image." };
  }
  const burst = await rateLimitCopilotUpload(userId);
  if (!burst.success) return { ok: false, message: "Too many uploads. Try again shortly." };
  let bytes: Uint8Array;
  try {
    bytes = Buffer.from(parsed.data.base64, "base64");
  } catch {
    return { ok: false, message: "Could not read the image." };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > parsed.data.size + 64) {
    return { ok: false, message: "Image size does not match the upload." };
  }
  const row = await saveCopilotAttachment({
    userId,
    fileName: parsed.data.fileName,
    mimeType: parsed.data.mimeType,
    size: parsed.data.size,
    bytes,
  });
  await audit(userId, "COPILOT_SCREENSHOT_UPLOADED", row.id, {
    mimeType: row.mimeType,
    size: row.size,
  });
  revalidateCopilot();
  return { ok: true, message: "Screenshot uploaded.", data: row };
}

export async function getCopilotAttachmentAction(
  attachmentId: string,
): Promise<CopilotActionResult<{ mimeType: string; base64: string }>> {
  const { userId } = await requireUser();
  const row = await getCopilotAttachment(userId, attachmentId);
  if (!row) return { ok: false, message: "Image not found." };
  return {
    ok: true,
    message: "ok",
    data: { mimeType: row.mimeType, base64: Buffer.from(row.data).toString("base64") },
  };
}

export async function sendCopilotMessageAction(raw: unknown): Promise<
  CopilotActionResult<{
    conversationId: string;
    userMessage: CopilotMessageDTO;
    assistantMessage: CopilotMessageDTO;
    analysis: AnalysisSnapshot;
  }>
> {
  const { userId } = await requireUser();
  const parsed = copilotSendMessageSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid message." };
  }
  const context = copilotContextSchema.safeParse(parsed.data.context ?? {});
  if (!context.success) return { ok: false, message: "Invalid context selection." };

  const burst = await rateLimitCopilotMessage(userId);
  if (!burst.success)
    return { ok: false, message: "Too many Copilot messages. Try again shortly." };

  try {
    const result = await runCopilotTurn({
      userId,
      request: { ...parsed.data, context: context.data },
    });
    revalidateCopilot();
    return { ok: true, message: "ok", data: result };
  } catch (error) {
    return {
      ok: false,
      message: redactSecrets(
        error instanceof Error ? error.message : "The Copilot could not complete the request.",
      ).slice(0, 200),
    };
  }
}
