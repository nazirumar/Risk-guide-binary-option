/**
 * Phase 10 — Alert notification dispatch (spec §10).
 *
 * In-app first; email/telegram only when the rule enables them AND the user's
 * stored credentials/links exist. EVERY attempt is recorded on
 * NotificationDelivery (SENT / FAILED / SKIPPED-with-reason) — the UI never
 * claims a delivery that a provider did not confirm. Quiet hours suppress
 * non-critical alerts; critical alerts bypass them unless the user opted out.
 * Secrets (SMTP/Telegram tokens) never leave the server.
 */
import { db } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { sendTelegramAlertAction } from "@/server/actions/telegram";
import type { Severity, MonitoringRuleKey } from "@/lib/monitoring/types";
import { SEVERITY_RANK } from "@/lib/monitoring/types";
import type { MonitoringConfigurationValues } from "@/lib/monitoring/rules";

export interface AlertNotificationPayload {
  userId: string;
  alertId: string;
  ruleKey: MonitoringRuleKey;
  severity: Severity;
  title: string;
  description: string;
  channels: { inApp: boolean; email: boolean; telegram: boolean };
}

/** Quiet-hours check in the user's timezone (§10). */
export function isInQuietHours(
  quietHours: { start: string; end: string; timezone: string } | null | undefined,
  now: Date,
): boolean {
  if (!quietHours) return false;
  const [startH, startM] = quietHours.start.split(":").map(Number);
  const [endH, endM] = quietHours.end.split(":").map(Number);
  // Convert "now" into the quiet-hours timezone using Intl (deterministic).
  let hour: number, minute: number;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: quietHours.timezone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
    minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  } catch {
    hour = now.getUTCHours();
    minute = now.getUTCMinutes();
  }
  const cur = hour * 60 + minute;
  const start = startH * 60 + startM;
  const end = endH * 60 + endM;
  if (start === end) return false;
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end; // overnight window
}

/**
 * Dispatch one alert's notifications. Returns the delivery outcomes for tests.
 */
export async function dispatchAlertNotifications(
  payload: AlertNotificationPayload,
  config: MonitoringConfigurationValues,
  now: Date = new Date(),
): Promise<{ channel: string; status: string; detail?: string }[]> {
  const outcomes: { channel: string; status: string; detail?: string }[] = [];

  const quiet = isInQuietHours(config.quietHours, now);
  const bypassQuiet = config.criticalBypassQuietHours && payload.severity === "CRITICAL";
  const suppressedByQuiet = quiet && !bypassQuiet;

  // ── In-app (always recorded; created directly — monitoring types are not in
  // the per-type prefs map, and the rule's channel flags govern delivery). ──
  if (payload.channels.inApp) {
    if (suppressedByQuiet) {
      outcomes.push(
        await recordDelivery(
          payload.userId,
          payload.alertId,
          "IN_APP",
          "SKIPPED",
          "quiet hours active",
        ),
      );
    } else {
      try {
        const notification = await db.notification.create({
          data: {
            userId: payload.userId,
            type: `MONITORING_${payload.ruleKey}`,
            title: `[${payload.severity}] ${payload.title}`,
            body: payload.description,
          },
        });
        outcomes.push(
          await recordDelivery(
            payload.userId,
            payload.alertId,
            "IN_APP",
            "SENT",
            undefined,
            notification.id,
          ),
        );
      } catch (err) {
        outcomes.push(
          await recordDelivery(
            payload.userId,
            payload.alertId,
            "IN_APP",
            "FAILED",
            err instanceof Error ? err.message.slice(0, 200) : "unknown error",
          ),
        );
      }
    }
  }

  // ── Email (only when a destination address exists; result recorded) ──
  if (payload.channels.email) {
    if (suppressedByQuiet) {
      outcomes.push(
        await recordDelivery(
          payload.userId,
          payload.alertId,
          "EMAIL",
          "SKIPPED",
          "quiet hours active",
        ),
      );
    } else {
      const user = await db.user.findUnique({
        where: { id: payload.userId },
        select: { email: true },
      });
      if (!user?.email) {
        outcomes.push(
          await recordDelivery(
            payload.userId,
            payload.alertId,
            "EMAIL",
            "SKIPPED",
            "no email address on file",
          ),
        );
      } else {
        try {
          const result = await sendEmail({
            to: user.email,
            subject: `RiskGuard [${payload.severity}] ${payload.title}`,
            html: `<p><b>${payload.severity}</b></p><p>${payload.description}</p>`,
            text: `${payload.severity}: ${payload.description}`,
          });
          outcomes.push(
            await recordDelivery(
              payload.userId,
              payload.alertId,
              "EMAIL",
              result?.messageId ? "SENT" : "FAILED",
              result?.messageId ? undefined : "provider returned no confirmation",
            ),
          );
        } catch (err) {
          outcomes.push(
            await recordDelivery(
              payload.userId,
              payload.alertId,
              "EMAIL",
              "FAILED",
              err instanceof Error ? err.message.slice(0, 200) : "provider error",
            ),
          );
        }
      }
    }
  }

  // ── Telegram (only when the user has a linked chat; result recorded) ──
  if (payload.channels.telegram) {
    if (suppressedByQuiet) {
      outcomes.push(
        await recordDelivery(
          payload.userId,
          payload.alertId,
          "TELEGRAM",
          "SKIPPED",
          "quiet hours active",
        ),
      );
    } else {
      try {
        const result = await sendTelegramAlertAction(
          payload.userId,
          `MONITORING_${payload.ruleKey}`,
          `[${payload.severity}] ${payload.title}`,
          payload.description,
        );
        const sent = result.ok && (result as { delivered?: boolean }).delivered !== false;
        outcomes.push(
          await recordDelivery(
            payload.userId,
            payload.alertId,
            "TELEGRAM",
            sent ? "SENT" : "FAILED",
            sent ? undefined : result.message,
          ),
        );
      } catch (err) {
        outcomes.push(
          await recordDelivery(
            payload.userId,
            payload.alertId,
            "TELEGRAM",
            "FAILED",
            err instanceof Error ? err.message.slice(0, 200) : "telegram error",
          ),
        );
      }
    }
  }

  return outcomes;
}

async function recordDelivery(
  userId: string,
  alertId: string,
  channel: string,
  status: string,
  detail?: string,
  notificationId?: string,
) {
  try {
    await db.notificationDelivery.create({
      data: { userId, alertId, channel, status, detail, notificationId },
    });
  } catch {
    // Delivery bookkeeping must never break alerting itself.
  }
  return { channel, status, detail };
}

/** Severity gate helper for callers choosing which alerts to dispatch. */
export function shouldDispatch(severity: Severity): boolean {
  return SEVERITY_RANK[severity] >= SEVERITY_RANK.INFO;
}
