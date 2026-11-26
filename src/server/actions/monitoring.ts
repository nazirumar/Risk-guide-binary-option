"use server";

/**
 * Phase 10 — Monitoring & alert server actions (spec §5/§8/§11/§14).
 *
 * Every action verifies ownership (requireUser + account/user scoping).
 * Thresholds are validated per rule (§5); acknowledge never resolves (§11);
 * the manual run reuses the same cycle as the cron job (§12).
 */
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import {
  MONITORING_CONFIG_SCHEMA,
  MONITORING_RULE_THRESHOLD_SCHEMAS,
  DEFAULT_MONITORING_RULES,
  parseMonitoringRule,
} from "@/lib/monitoring/rules";
import { MONITORING_RULE_KEYS, type MonitoringRuleKey } from "@/lib/monitoring/types";
import { runMonitoringCycleForUser, pruneMonitoringHistory } from "@/server/lib/monitoring/cycle";
import { freshnessReport } from "@/server/lib/mt5/freshness";
import type { AlertStatus, Severity } from "@/lib/monitoring/types";

// ─── Configuration & rules (§5) ──────────────────────────────────────────────

export async function getMonitoringConfigurationAction() {
  const { userId } = await requireUser();
  const configRow = await db.monitoringConfiguration.findUnique({ where: { userId } });
  const rules = await db.monitoringRule.findMany({
    where: { userId },
    orderBy: { ruleKey: "asc" },
  });
  const stored = new Map(rules.map((r) => [r.ruleKey, r]));
  const effective = DEFAULT_MONITORING_RULES.map((d) => {
    const row = stored.get(d.ruleKey);
    return row
      ? {
          id: row.id,
          ruleKey: row.ruleKey as MonitoringRuleKey,
          enabled: row.enabled,
          severity: row.severity,
          cooldownMinutes: row.cooldownMinutes,
          channels: row.channels,
          scopeAccounts: row.scopeAccounts,
          threshold: row.threshold,
          isStored: true,
        }
      : { ...d, id: null, isStored: false };
  });
  return {
    ok: true as const,
    config: configRow
      ? {
          enabled: configRow.enabled,
          portfolioMonitoring: configRow.portfolioMonitoring,
          quietHours: configRow.quietHours,
          criticalBypassQuietHours: configRow.criticalBypassQuietHours,
          retentionDays: configRow.retentionDays,
        }
      : null,
    rules: effective,
  };
}

export async function updateMonitoringConfigurationAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = MONITORING_CONFIG_SCHEMA.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false as const,
      message: parsed.error.issues[0]?.message ?? "Invalid configuration.",
    };
  await db.monitoringConfiguration.upsert({
    where: { userId },
    create: {
      userId,
      ...parsed.data,
      quietHours:
        parsed.data.quietHours === null
          ? JSON.parse(JSON.stringify(null))
          : JSON.parse(JSON.stringify(parsed.data.quietHours)),
    },
    update: {
      ...parsed.data,
      quietHours:
        parsed.data.quietHours === null
          ? JSON.parse(JSON.stringify(null))
          : JSON.parse(JSON.stringify(parsed.data.quietHours)),
    },
  });
  await db.auditLog.create({
    data: {
      userId,
      action: "MONITORING_CONFIG_UPDATED",
      entity: "MonitoringConfiguration",
      entityId: userId,
    } as never,
  });
  revalidatePath("/app/forex/monitoring");
  return { ok: true as const, message: "Monitoring configuration saved." };
}

const ruleUpsertSchema = z.object({
  ruleKey: z.enum(MONITORING_RULE_KEYS),
  enabled: z.boolean(),
  severity: z.enum(["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"]),
  cooldownMinutes: z.number().int().min(0).max(14400),
  channels: z.object({ inApp: z.boolean(), email: z.boolean(), telegram: z.boolean() }),
  scopeAccounts: z.array(z.string().cuid()).max(20).nullable(),
  threshold: z.unknown(),
});

export async function updateMonitoringRuleAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = ruleUpsertSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid rule." };
  const { ruleKey, threshold: rawThreshold, ...rest } = parsed.data;
  const thresholdSchema = MONITORING_RULE_THRESHOLD_SCHEMAS[ruleKey as MonitoringRuleKey];
  const thresholdResult = thresholdSchema.safeParse(rawThreshold);
  if (!thresholdResult.success) {
    return {
      ok: false as const,
      message: thresholdResult.error.issues[0]?.message ?? "Invalid threshold.",
    };
  }
  const channels = JSON.parse(JSON.stringify(rest.channels)) as Prisma.InputJsonValue;
  const scopeAccounts = (
    rest.scopeAccounts === null ? Prisma.DbNull : JSON.parse(JSON.stringify(rest.scopeAccounts))
  ) as Prisma.InputJsonValue;
  const threshold = JSON.parse(JSON.stringify(thresholdResult.data)) as Prisma.InputJsonValue;
  const row = await db.monitoringRule.upsert({
    where: { userId_ruleKey: { userId, ruleKey } },
    create: {
      userId,
      ruleKey,
      threshold,
      channels,
      scopeAccounts,
      enabled: rest.enabled,
      severity: rest.severity,
      cooldownMinutes: rest.cooldownMinutes,
    },
    update: {
      threshold,
      channels,
      scopeAccounts,
      enabled: rest.enabled,
      severity: rest.severity,
      cooldownMinutes: rest.cooldownMinutes,
    },
  });
  await db.auditLog.create({
    data: {
      userId,
      action: "MONITORING_RULE_UPDATED",
      entity: "MonitoringRule",
      entityId: row.id,
    } as never,
  });
  revalidatePath("/app/forex/monitoring");
  return { ok: true as const, message: `Rule ${ruleKey} saved.` };
}

export async function resetMonitoringRulesAction() {
  const { userId } = await requireUser();
  await db.monitoringRule.deleteMany({ where: { userId } });
  revalidatePath("/app/forex/monitoring");
  return { ok: true as const, message: "Rules reset to defaults." };
}

// ─── Manual cycle run (§12 — same path as cron) ──────────────────────────────

export async function runMonitoringNowAction() {
  const { userId } = await requireUser();
  const limit = await rateLimit(`monitoring-run:${userId}`, 10, 600);
  if (!limit.success)
    return { ok: false as const, message: "Rate limit reached — the cron cycle runs anyway." };
  const outcome = await runMonitoringCycleForUser(userId);
  revalidatePath("/app/forex/monitoring");
  return outcome.ok
    ? {
        ok: true as const,
        message: `Cycle complete: ${outcome.accountsMonitored} account(s), ${outcome.alertsCreated} new alert(s), ${outcome.alertsResolved} resolved.`,
        outcome,
      }
    : { ok: false as const, message: `Cycle failed: ${outcome.error ?? "unknown error"}` };
}

// ─── Monitoring overview (§8 — never shows stale data as live) ───────────────

export async function getMonitoringOverviewAction() {
  const { userId } = await requireUser();
  const configRow = await db.monitoringConfiguration.findUnique({ where: { userId } });
  const accounts = await db.mt5Account.findMany({
    where: { userId, accountStatus: "ACTIVE" },
    include: {
      connection: {
        select: {
          id: true,
          name: true,
          agentVersion: true,
          lastSyncAt: true,
          lastSyncError: true,
          lastHandshakeAt: true,
          status: true,
        },
      },
      positions: { where: { status: "OPEN" }, orderBy: { openTime: "asc" } },
    },
    orderBy: { createdAt: "asc" },
  });

  const snapshots = await db.monitoringSnapshot.findMany({ where: { userId } });
  const snapshotByAccount = new Map(snapshots.map((s) => [s.mt5AccountId, s]));
  const now = new Date();

  const accountViews = accounts.map((a) => {
    const snap = snapshotByAccount.get(a.id);
    const fr = freshnessReport(a.connection.lastSyncAt ?? a.lastSyncAt, now);
    return {
      accountId: a.id,
      connectionName: a.connection.name,
      connectionStatus: a.connection.status,
      agentVersion: a.connection.agentVersion,
      lastSyncAt: (a.connection.lastSyncAt ?? a.lastSyncAt)?.toISOString() ?? null,
      lastSyncError: a.connection.lastSyncError,
      lastHandshakeAt: a.connection.lastHandshakeAt?.toISOString() ?? null,
      freshness: fr.freshness,
      freshnessLabel: fr.label,
      ageSeconds: fr.ageSeconds,
      currency: a.currency,
      balance: Number(a.balance.toString()),
      equity: Number(a.equity.toString()),
      marginUsed: Number(a.margin.toString()),
      freeMargin: Number(a.freeMargin.toString()),
      marginLevel: a.marginLevel != null ? Number(a.marginLevel.toString()) : null,
      snapshot: snap
        ? {
            floatingPnl: Number(snap.floatingPnl.toString()),
            dailyBaselineEquity:
              snap.dailyBaselineEquity != null ? Number(snap.dailyBaselineEquity.toString()) : null,
            dailyBaselineDate: snap.dailyBaselineDate,
            dailyLossPercent:
              snap.dailyLossPercent != null ? Number(snap.dailyLossPercent.toString()) : null,
            drawdownPercent:
              snap.drawdownPercent != null ? Number(snap.drawdownPercent.toString()) : null,
            openRiskPercent:
              snap.openRiskPercent != null ? Number(snap.openRiskPercent.toString()) : null,
            peakEquity: Number(snap.peakEquity.toString()),
            positionsCount: snap.positionsCount,
            positionsWithoutSl: snap.positionsWithoutSl,
            dataCapturedAt: snap.dataCapturedAt.toISOString(),
            freshness: snap.freshness,
            isStale: snap.isStale,
            updatedAt: snap.updatedAt.toISOString(),
          }
        : null,
      positions: a.positions.map((p) => ({
        ticket: p.ticket,
        symbol: p.symbol,
        direction: p.direction as string,
        volumeLots: Number(p.volumeLots.toString()),
        entryPrice: Number(p.entryPrice.toString()),
        currentPrice: p.currentPrice != null ? Number(p.currentPrice.toString()) : null,
        stopLoss: p.stopLoss != null ? Number(p.stopLoss.toString()) : null,
        takeProfit: p.takeProfit != null ? Number(p.takeProfit.toString()) : null,
        profit:
          Number(p.profit.toString()) +
          Number(p.swap.toString()) +
          (p.commission != null ? Number(p.commission.toString()) : 0),
        openTime: p.openTime.toISOString(),
        syncedAt: p.syncedAt.toISOString(),
      })),
    };
  });

  const recentAlerts = await db.riskAlert.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: 10,
    select: {
      id: true,
      category: true,
      severity: true,
      title: true,
      status: true,
      accountId: true,
      positionRef: true,
      updatedAt: true,
      detectedAt: true,
      escalationLevel: true,
    },
  });

  const lastJob = await db.agentRun.findFirst({
    where: { kind: "FOREX_MONITOR" },
    orderBy: { startedAt: "desc" },
  });

  return {
    ok: true as const,
    monitoringEnabled: configRow?.enabled ?? false,
    accounts: accountViews,
    recentAlerts: recentAlerts.map((a) => ({
      ...a,
      updatedAt: a.updatedAt.toISOString(),
      detectedAt: a.detectedAt.toISOString(),
    })),
    lastCycle: lastJob
      ? {
          status: lastJob.status,
          startedAt: lastJob.startedAt.toISOString(),
          finishedAt: lastJob.finishedAt?.toISOString() ?? null,
          error: lastJob.error,
        }
      : null,
  };
}

// ─── Alert history & lifecycle (§11) ─────────────────────────────────────────

const alertFilterSchema = z.object({
  search: z.string().max(100).optional(),
  severity: z.enum(["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  category: z.string().max(30).optional(),
  accountId: z.string().cuid().optional(),
  symbol: z.string().max(30).optional(),
  acknowledged: z.enum(["yes", "no"]).optional(),
  resolved: z.enum(["yes", "no"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

export async function getAlertHistoryAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = alertFilterSchema.safeParse(raw ?? {});
  if (!parsed.success) return { ok: false as const, message: "Invalid filters." };
  const f = parsed.data;
  const page = f.page ?? 1;
  const pageSize = f.pageSize ?? 25;
  const where: Record<string, unknown> = { userId };
  if (f.severity) where.severity = f.severity;
  if (f.category) where.category = f.category;
  if (f.accountId) where.accountId = f.accountId;
  if (f.symbol) where.title = { contains: f.symbol };
  if (f.acknowledged === "yes") where.acknowledgedAt = { not: null };
  if (f.acknowledged === "no") where.acknowledgedAt = null;
  if (f.resolved === "yes") where.status = "RESOLVED";
  if (f.resolved === "no") where.status = { in: ["OPEN", "ACKNOWLEDGED"] };
  if (f.search)
    where.OR = [{ title: { contains: f.search } }, { description: { contains: f.search } }];
  if (f.from || f.to) {
    const detectedAt: Record<string, Date> = {};
    if (f.from && !Number.isNaN(new Date(f.from).getTime())) detectedAt.gte = new Date(f.from);
    if (f.to && !Number.isNaN(new Date(f.to).getTime())) detectedAt.lte = new Date(f.to);
    if (Object.keys(detectedAt).length > 0) where.detectedAt = detectedAt;
  }
  const [rows, total] = await Promise.all([
    db.riskAlert.findMany({
      where: where as never,
      orderBy: { detectedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.riskAlert.count({ where: where as never }),
  ]);
  return {
    ok: true as const,
    total,
    page,
    pageSize,
    alerts: rows.map((a) => ({
      id: a.id,
      category: a.category,
      severity: a.severity,
      title: a.title,
      description: a.description,
      ruleKey: a.ruleKey,
      status: a.status,
      accountId: a.accountId,
      positionRef: a.positionRef,
      escalationLevel: a.escalationLevel,
      observedValue: a.observedValue,
      threshold: a.threshold,
      dataSource: a.dataSource,
      detectedAt: a.detectedAt.toISOString(),
      eventAt: a.eventAt.toISOString(),
      acknowledgedAt: a.acknowledgedAt?.toISOString() ?? null,
      resolvedAt: a.resolvedAt?.toISOString() ?? null,
      resolutionNote: a.resolutionNote,
      lastSeenAt: a.lastSeenAt.toISOString(),
    })),
  };
}

export async function getAlertDetailAction(rawId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(rawId);
  if (!id.success) return { ok: false as const, message: "Invalid alert id." };
  const alert = await db.riskAlert.findFirst({ where: { id: id.data, userId } });
  if (!alert) return { ok: false as const, message: "Alert not found (or not yours)." };
  const history = await db.riskAlertHistory.findMany({
    where: { alertId: alert.id },
    orderBy: { createdAt: "asc" },
  });
  const deliveries = await db.notificationDelivery.findMany({
    where: { alertId: alert.id },
    orderBy: { createdAt: "asc" },
  });
  return {
    ok: true as const,
    alert: {
      ...alert,
      detectedAt: alert.detectedAt.toISOString(),
      eventAt: alert.eventAt.toISOString(),
      acknowledgedAt: alert.acknowledgedAt?.toISOString() ?? null,
      resolvedAt: alert.resolvedAt?.toISOString() ?? null,
      lastSeenAt: alert.lastSeenAt.toISOString(),
      createdAt: alert.createdAt.toISOString(),
      updatedAt: alert.updatedAt.toISOString(),
    },
    history: history.map((h) => ({
      id: h.id,
      kind: h.kind,
      detail: h.detail,
      createdAt: h.createdAt.toISOString(),
    })),
    deliveries: deliveries.map((d) => ({
      id: d.id,
      channel: d.channel,
      status: d.status,
      detail: d.detail,
      createdAt: d.createdAt.toISOString(),
    })),
  };
}

/** Acknowledge — does NOT resolve the underlying condition (§11). */
export async function acknowledgeAlertAction(rawId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(rawId);
  if (!id.success) return { ok: false as const, message: "Invalid alert id." };
  const alert = await db.riskAlert.findFirst({ where: { id: id.data, userId } });
  if (!alert) return { ok: false as const, message: "Alert not found (or not yours)." };
  if (alert.status === "RESOLVED")
    return { ok: false as const, message: "Alert already resolved." };
  await db.riskAlert.update({
    where: { id: alert.id },
    data: { status: "ACKNOWLEDGED", acknowledgedAt: new Date(), updatedAt: new Date() },
  });
  await db.riskAlertHistory.create({
    data: {
      alertId: alert.id,
      userId,
      kind: "ACKNOWLEDGED",
      detail: JSON.parse(
        JSON.stringify({
          note: "Acknowledged by the user — the underlying condition is NOT resolved by this.",
        }),
      ),
    },
  });
  revalidatePath("/app/forex/monitoring");
  revalidatePath("/app/forex/alerts");
  return { ok: true as const, message: "Alert acknowledged (condition stays open)." };
}

export async function resolveAlertAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ id: z.string().cuid(), note: z.string().max(500).optional() })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const alert = await db.riskAlert.findFirst({ where: { id: parsed.data.id, userId } });
  if (!alert) return { ok: false as const, message: "Alert not found (or not yours)." };
  await db.riskAlert.update({
    where: { id: alert.id },
    data: {
      status: "RESOLVED",
      resolvedAt: new Date(),
      resolutionNote: parsed.data.note ?? "Resolved manually by the user.",
      updatedAt: new Date(),
    },
  });
  await db.riskAlertHistory.create({
    data: {
      alertId: alert.id,
      userId,
      kind: "RESOLVED",
      detail: JSON.parse(
        JSON.stringify({
          note: parsed.data.note ?? "Resolved manually by the user.",
          automatic: false,
        }),
      ),
    },
  });
  revalidatePath("/app/forex/monitoring");
  revalidatePath("/app/forex/alerts");
  return { ok: true as const, message: "Alert resolved." };
}

/** Retention sweep — exposed for the cron route and manual housekeeping. */
export async function pruneMonitoringHistoryAction() {
  const { userId } = await requireUser();
  void userId;
  const result = await pruneMonitoringHistory();
  return { ok: true as const, ...result };
}

export type { AlertStatus, Severity };
