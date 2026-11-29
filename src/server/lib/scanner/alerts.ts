import { db } from "@/lib/db";
import { SCANNER_CONFIG_LIMITS } from "@/lib/scanner/defaults";
import { alertDedupeKey } from "@/lib/scanner/identity";
import type { ScannerAlertKind, ScannerDecision } from "@/lib/scanner/types";
import { createNotificationIfAllowed } from "@/server/actions/notifications";
import { DEFAULT_PREFS, type NotificationPrefs } from "@/server/lib/notification-types";

/**
 * Phase 17 — opt-in scanner alerts.
 *
 * Alerts are NEVER on by default. Only in-app delivery is wired here; email
 * and Telegram are deliberately not dispatched by this phase. Every attempt is
 * audited in ScannerAlert with a stable dedupe key, cooldown and hourly cap.
 */
function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function alertKindFor(
  decision: ScannerDecision,
  status: string,
  riskOutcome: string,
): ScannerAlertKind | null {
  if (decision === "BLOCKED" && /BLOCK/i.test(riskOutcome)) return "RISK_BLOCKED";
  if (decision === "TRADE_CANDIDATE" || decision === "TRADE_CANDIDATE_WITH_WARNINGS") {
    return status === "READY" ? "CANDIDATE_READY" : "HIGH_QUALITY_CANDIDATE";
  }
  return null;
}

export async function maybeCreateScannerAlert(args: {
  userId: string;
  candidateId: string;
  candidateDedupeKey: string;
  symbol: string;
  decision: ScannerDecision;
  status: string;
  score: number;
  riskOutcome: string;
  config: Record<string, unknown>;
  now?: Date;
}): Promise<{ created: boolean; reason: string }> {
  const prefs = asObject(args.config.alertPrefs);
  if (prefs.enabled !== true) return { created: false, reason: "ALERTS_DISABLED" };

  const kind = alertKindFor(args.decision, args.status, args.riskOutcome);
  if (!kind) return { created: false, reason: "NO_ELIGIBLE_ALERT_KIND" };

  const minScore = typeof prefs.minScore === "number" ? prefs.minScore : 80;
  if (args.score < minScore) return { created: false, reason: "BELOW_ALERT_MIN_SCORE" };

  const kinds = Array.isArray(prefs.kinds) ? prefs.kinds : [];
  if (kinds.length > 0 && !kinds.includes(kind))
    return { created: false, reason: "KIND_NOT_SELECTED" };

  const channels = asObject(prefs.channels);
  if (channels.inApp !== true) return { created: false, reason: "IN_APP_CHANNEL_DISABLED" };

  const user = await db.user.findUnique({
    where: { id: args.userId },
    select: { notificationPrefs: true },
  });
  const notificationPrefs = (user?.notificationPrefs as NotificationPrefs | null) ?? DEFAULT_PREFS;
  if (notificationPrefs.SCANNER_ALERT?.inApp !== true) {
    return { created: false, reason: "GLOBAL_NOTIFICATION_PREF_DISABLED" };
  }

  const now = args.now ?? new Date();
  const cooldownMinutes =
    typeof prefs.cooldownMinutes === "number"
      ? Math.max(1, Math.min(prefs.cooldownMinutes, 1440))
      : SCANNER_CONFIG_LIMITS.alertCooldownMinutes;
  const maxPerHour =
    typeof prefs.maxPerHour === "number"
      ? Math.max(1, Math.min(prefs.maxPerHour, SCANNER_CONFIG_LIMITS.maxAlertsPerHour))
      : SCANNER_CONFIG_LIMITS.maxAlertsPerHour;

  const bucketMs = cooldownMinutes * 60_000;
  const dedupeKey = alertDedupeKey(kind, args.candidateDedupeKey, bucketMs, now.getTime());
  const existing = await db.scannerAlert.findUnique({ where: { dedupeKey } });
  if (existing) return { created: false, reason: "DEDUPED" };

  const since = new Date(now.getTime() - cooldownMinutes * 60_000);
  const recent = await db.scannerAlert.findFirst({
    where: { userId: args.userId, kind, createdAt: { gte: since } },
    select: { id: true },
  });
  if (recent) return { created: false, reason: "COOLDOWN" };

  const hourAgo = new Date(now.getTime() - 3_600_000);
  const hourlyCount = await db.scannerAlert.count({
    where: { userId: args.userId, createdAt: { gte: hourAgo } },
  });
  if (hourlyCount >= maxPerHour) return { created: false, reason: "HOURLY_CAP" };

  const payload = {
    symbol: args.symbol,
    score: args.score,
    decision: args.decision,
    status: args.status,
    candidateId: args.candidateId,
  };

  try {
    await db.scannerAlert.create({
      data: {
        userId: args.userId,
        candidateId: args.candidateId,
        kind,
        dedupeKey,
        channel: "IN_APP",
        status: "SENT",
        payload: payload as any,
        sentAt: now,
      },
    });
  } catch {
    return { created: false, reason: "DUPLICATE_OR_WRITE_FAILED" };
  }

  await createNotificationIfAllowed(
    args.userId,
    "SCANNER_ALERT",
    `Forex scanner: ${kind.replaceAll("_", " ").toLowerCase()}`,
    `${args.symbol} was marked ${args.decision} (score ${args.score}). Research only — no trade was placed.`,
  ).catch(() => undefined);

  return { created: true, reason: "SENT" };
}
