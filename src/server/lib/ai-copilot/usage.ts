import { COPILOT_DEFAULT_MESSAGE_LIMIT } from "@/lib/ai-copilot/constants";
import { estimateCostUsd } from "@/lib/ai-copilot/cost";
import type { CopilotUsageDTO } from "@/lib/ai-copilot/contracts";
import { db } from "@/lib/db";
import { copilotProviderInfo } from "./settings";

export function utcDay(date = new Date()): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function dailyMessageLimit(): number {
  const raw = process.env.COPILOT_MAX_MESSAGES_PER_DAY;
  const parsed = raw ? Number.parseInt(raw, 10) : COPILOT_DEFAULT_MESSAGE_LIMIT;
  return Number.isFinite(parsed)
    ? Math.min(500, Math.max(1, parsed))
    : COPILOT_DEFAULT_MESSAGE_LIMIT;
}

export { estimateCostUsd } from "@/lib/ai-copilot/cost";

export async function getCopilotUsage(userId: string): Promise<CopilotUsageDTO> {
  const provider = copilotProviderInfo();
  const row = await db.copilotUsageDay.findUnique({
    where: { userId_day: { userId, day: utcDay() } },
  });
  return {
    messagesToday: row?.messages ?? 0,
    messageLimit: dailyMessageLimit(),
    tokensToday: (row?.promptTokens ?? 0) + (row?.completionTokens ?? 0),
    estimatedCostUsd: Number(row?.estimatedCostUsd?.toString() ?? "0"),
    provider: provider.provider,
    model: provider.model,
  };
}

/**
 * Atomically reserve one message for the day. A read-then-write quota check is
 * racy under concurrent requests; `updateMany` with `messages < limit` gives a
 * single conditional write. A failed or stopped turn still consumes its slot,
 * which is intentional abuse prevention.
 */
export async function reserveCopilotMessage(userId: string): Promise<void> {
  const day = utcDay();
  const limit = dailyMessageLimit();
  const reserve = () =>
    db.copilotUsageDay.updateMany({
      where: { userId, day, messages: { lt: limit } },
      data: { messages: { increment: 1 } },
    });

  if ((await reserve()).count > 0) return;
  try {
    await db.copilotUsageDay.create({ data: { userId, day, messages: 1 } });
    return;
  } catch {
    // Another request may have created the row between our update and create.
    if ((await reserve()).count > 0) return;
  }
  throw new Error(`Daily Copilot limit reached (${limit} messages).`);
}

/** Kept for read-only UI/quota displays; enforcement uses reserveCopilotMessage. */
export async function assertDailyQuota(userId: string): Promise<void> {
  const usage = await getCopilotUsage(userId);
  if (usage.messagesToday >= usage.messageLimit) {
    throw new Error(`Daily Copilot limit reached (${usage.messageLimit} messages).`);
  }
}

export async function recordCopilotUsage(input: {
  userId: string;
  provider: string | null;
  promptTokens: number;
  completionTokens: number;
}): Promise<void> {
  const day = utcDay();
  const cost = estimateCostUsd(
    input.provider,
    Math.max(0, input.promptTokens),
    Math.max(0, input.completionTokens),
  );
  await db.copilotUsageDay.upsert({
    where: { userId_day: { userId: input.userId, day } },
    create: {
      userId: input.userId,
      day,
      promptTokens: Math.max(0, input.promptTokens),
      completionTokens: Math.max(0, input.completionTokens),
      estimatedCostUsd: cost,
    },
    update: {
      promptTokens: { increment: Math.max(0, input.promptTokens) },
      completionTokens: { increment: Math.max(0, input.completionTokens) },
      estimatedCostUsd: { increment: cost },
    },
  });
}
