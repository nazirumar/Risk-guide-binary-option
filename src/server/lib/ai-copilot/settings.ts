import { getAIProvider } from "@/lib/ai/provider";
import { DEFAULT_COPILOT_SETTINGS, DEFAULT_ANALYSIS_TIMEFRAMES } from "@/lib/ai-copilot/constants";
import type { CopilotSettingsDTO } from "@/lib/ai-copilot/contracts";
import { copilotSettingsSchema } from "@/lib/ai-copilot/validation";
import { db } from "@/lib/db";
import { asJsonInput } from "./serialize";

/** Provider name/model only — never the key. */
export function copilotProviderInfo(): {
  provider: string | null;
  model: string | null;
  enabled: boolean;
} {
  const provider = getAIProvider();
  if (!provider) return { provider: null, model: null, enabled: false };
  const name = provider.name ?? "unknown";
  const model =
    name === "groq"
      ? (process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile")
      : name === "anthropic"
        ? (process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-5-20250929")
        : null;
  return { provider: name, model, enabled: true };
}

function parseStoredSettings(raw: unknown): Partial<CopilotSettingsDTO> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const parsed = copilotSettingsSchema.partial().safeParse(raw);
  return parsed.success ? (parsed.data as Partial<CopilotSettingsDTO>) : {};
}

export async function getCopilotSettings(userId: string): Promise<CopilotSettingsDTO> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { aiCopilotEnabled: true, aiCopilotSettings: true },
  });
  const stored = parseStoredSettings(user?.aiCopilotSettings);
  const provider = copilotProviderInfo();
  return {
    ...DEFAULT_COPILOT_SETTINGS,
    ...stored,
    enabled: user?.aiCopilotEnabled ?? false,
    provider: provider.provider,
    model: provider.model,
  };
}

/**
 * Consent is explicit: the workspace can be enabled for deterministic/fallback
 * use, but provider calls require `dataSharingConsent`.
 */
export async function updateCopilotSettings(
  userId: string,
  raw: unknown,
): Promise<CopilotSettingsDTO> {
  const parsed = copilotSettingsSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid Copilot settings.");
  const current = await getCopilotSettings(userId);
  const next: CopilotSettingsDTO = {
    ...parsed.data,
    provider: current.provider,
    model: current.model,
  };
  await db.user.update({
    where: { id: userId },
    data: {
      aiCopilotEnabled: next.enabled,
      aiCopilotSettings: asJsonInput({
        analysisStyle: next.analysisStyle,
        responseLength: next.responseLength,
        defaultInstrument: next.defaultInstrument,
        defaultTimeframes:
          next.defaultTimeframes.length > 0
            ? next.defaultTimeframes
            : [...DEFAULT_ANALYSIS_TIMEFRAMES],
        methodology: next.methodology,
        screenshotAnalysis: next.screenshotAnalysis,
        tradingCoach: next.tradingCoach,
        conversationHistory: next.conversationHistory,
        memoryEnabled: next.memoryEnabled,
        dataSharingConsent: next.dataSharingConsent,
      }),
    },
  });
  return next;
}

export function providerCallsAllowed(settings: CopilotSettingsDTO): boolean {
  return settings.enabled && settings.dataSharingConsent && settings.provider !== null;
}

export function timeframeList(settings: CopilotSettingsDTO): string[] {
  const unique = Array.from(new Set(settings.defaultTimeframes));
  return unique.length > 0 ? unique.slice(0, 5) : [...DEFAULT_ANALYSIS_TIMEFRAMES];
}
