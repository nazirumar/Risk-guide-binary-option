"use server";

/**
 * Phase 4 — Forex Risk Center server actions.
 * Validated + ownership-scoped + audited (§15): every update goes through
 * `saveForexRiskProfile` (Zod parse, ownership check, AuditLog row).
 */
import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/lib/require-user";
import { saveForexRiskProfile } from "@/server/lib/risk/forex-engine";

export interface SaveProfileActionState {
  ok: boolean;
  message: string;
  version?: number;
}

export async function saveForexRiskProfileAction(
  tradingAccountId: string,
  config: Record<string, unknown>,
): Promise<SaveProfileActionState> {
  const { userId } = await requireUser();
  const result = await saveForexRiskProfile(userId, tradingAccountId, config);
  if (result.ok) {
    revalidatePath("/app/forex-risk");
    revalidatePath("/app/forex-calculators");
  }
  return result;
}
