/**
 * Phase 10 — Monitoring cycle orchestrator (spec §3/§4/§7/§12).
 *
 * One cycle per user:
 *   1. Load the MonitoringConfiguration + effective rules (defaults fill gaps).
 *   2. For every MT5 account: build the monitoring input from the Phase 6 sync
 *      rows, freshness from Phase 6, open-risk from the PHASE 4 engine
 *      (risk-from-mt5.ts) — never re-computed here.
 *   3. Run the account/position/portfolio/news monitors (pure).
 *   4. planAlertActions (pure) → persist creates/escalations/touches/retriggers/
 *      resolutions + MonitoringEvent rows (idempotent eventKey) + history.
 *   5. Dispatch notifications with delivery bookkeeping (§10).
 *   6. Upsert the per-account MonitoringSnapshot (the checkpoint — its
 *      updatedAt is the last successful cycle for that account).
 *   7. AgentRun kind="FOREX_MONITOR" records the job outcome (§12).
 *
 * Idempotency: re-running a cycle for unchanged data produces touches, not
 * duplicate alerts; duplicate event rows are skipped via eventKey.
 */
import { db } from "@/lib/db";
import { evaluateFreshness, freshnessReport } from "@/server/lib/mt5/freshness";
import { evaluateMt5AccountRisk } from "@/server/lib/mt5/risk-from-mt5";
import { CONSERVATIVE_STARTER_PROFILE } from "@/lib/forex-risk/risk-profile";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import { relevanceForInstrument } from "@/lib/calendar/impact-mapping";
import {
  DEFAULT_MONITORING_RULES,
  MONITORING_CONFIG_SCHEMA,
  parseMonitoringRule,
  type MonitoringConfigurationValues,
} from "@/lib/monitoring/rules";
import { monitorAccount } from "@/lib/monitoring/account-monitor";
import { monitorPositions } from "@/lib/monitoring/position-monitor";
import { monitorPortfolio } from "@/lib/monitoring/portfolio-monitor";
import { monitorNewsExposure } from "@/lib/monitoring/news-monitor";
import { planAlertActions } from "@/lib/monitoring/alert-engine";
import type {
  AccountMonitorInput,
  Detection,
  ExistingAlertRow,
  MonitoredPosition,
  MonitoringRuleKey,
  RuleEngineConfig,
} from "@/lib/monitoring/types";
import { dispatchAlertNotifications } from "./notify";

const utcDate = (d: Date) => d.toISOString().slice(0, 10);

function toMonitoredPositions(
  rows: {
    ticket: string;
    symbol: string;
    direction: string;
    volumeLots: { toString(): string };
    entryPrice: { toString(): string };
    currentPrice: { toString(): string } | null;
    stopLoss: { toString(): string } | null;
    takeProfit: { toString(): string } | null;
    profit: { toString(): string };
    swap: { toString(): string };
    commission: { toString(): string } | null;
    openTime: Date;
    syncedAt: Date;
  }[],
): MonitoredPosition[] {
  return rows.map((p) => ({
    ticket: p.ticket,
    symbol: p.symbol,
    // Phase 6 stores Mt5Position.direction as the ForexDirection enum (LONG/SHORT).
    direction: p.direction === "SHORT" ? "SELL" : "BUY",
    volumeLots: Number(p.volumeLots.toString()),
    entryPrice: Number(p.entryPrice.toString()),
    currentPrice: p.currentPrice != null ? Number(p.currentPrice.toString()) : null,
    stopLoss: p.stopLoss != null ? Number(p.stopLoss.toString()) : null,
    takeProfit: p.takeProfit != null ? Number(p.takeProfit.toString()) : null,
    profit:
      Number(p.profit.toString()) +
      Number(p.swap.toString()) +
      (p.commission != null ? Number(p.commission.toString()) : 0),
    swap: Number(p.swap.toString()),
    commission: p.commission != null ? Number(p.commission.toString()) : null,
    openTime: p.openTime.toISOString(),
    syncedAt: p.syncedAt.toISOString(),
  }));
}

export interface CycleOutcome {
  ok: boolean;
  userId: string;
  accountsMonitored: number;
  alertsCreated: number;
  alertsEscalated: number;
  alertsResolved: number;
  eventsRecorded: number;
  skipped?: "DISABLED" | "NO_ACCOUNTS";
  error?: string;
}

/** Run one full monitoring cycle for a single user. */
export async function runMonitoringCycleForUser(
  userId: string,
  now: Date = new Date(),
): Promise<CycleOutcome> {
  const accountsMonitored = 0;
  let alertsCreated = 0;
  let alertsEscalated = 0;
  let alertsResolved = 0;
  let eventsRecorded = 0;
  try {
    const configRow = await db.monitoringConfiguration.findUnique({ where: { userId } });
    const config: MonitoringConfigurationValues = MONITORING_CONFIG_SCHEMA.parse(configRow ?? {});
    if (!config.enabled) {
      return {
        ok: true,
        userId,
        accountsMonitored: 0,
        alertsCreated: 0,
        alertsEscalated: 0,
        alertsResolved: 0,
        eventsRecorded: 0,
        skipped: "DISABLED",
      };
    }

    // Effective rules: stored rows (validated) + defaults for missing keys.
    const storedRules = await db.monitoringRule.findMany({ where: { userId } });
    const ruleMap = new Map<string, ReturnType<typeof parseMonitoringRule>>();
    for (const r of storedRules) {
      try {
        const parsed = parseMonitoringRule(r);
        ruleMap.set(parsed.ruleKey, parsed);
      } catch {
        // Invalid stored rule falls back to its default rather than crashing cycles.
      }
    }
    for (const d of DEFAULT_MONITORING_RULES) {
      if (!ruleMap.has(d.ruleKey)) ruleMap.set(d.ruleKey, d);
    }
    const engineConfigs = new Map<string, RuleEngineConfig>();
    for (const [key, r] of ruleMap) {
      engineConfigs.set(key, {
        ruleKey: r.ruleKey as MonitoringRuleKey,
        enabled: r.enabled,
        severity: r.severity as RuleEngineConfig["severity"],
        cooldownMinutes: r.cooldownMinutes,
      });
    }

    const accounts = await db.mt5Account.findMany({
      where: { userId, accountStatus: "ACTIVE" },
      include: {
        connection: {
          select: {
            id: true,
            lastSyncAt: true,
            agentVersion: true,
            lastSyncError: true,
            lastHandshakeAt: true,
          },
        },
        positions: { where: { status: "OPEN" } },
      },
    });
    if (accounts.length === 0) {
      return {
        ok: true,
        userId,
        accountsMonitored: 0,
        alertsCreated: 0,
        alertsEscalated: 0,
        alertsResolved: 0,
        eventsRecorded: 0,
        skipped: "NO_ACCOUNTS",
      };
    }

    const today = utcDate(now);
    const existingUnresolved = await db.riskAlert.findMany({
      where: { userId, status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    });
    const existingRows: ExistingAlertRow[] = existingUnresolved.map((a) => ({
      id: a.id,
      dedupeKey: a.dedupeKey,
      status: a.status as ExistingAlertRow["status"],
      severity: a.severity as ExistingAlertRow["severity"],
      escalationLevel: a.escalationLevel,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
    }));

    const thresholds = new Map<string, unknown>();
    for (const [key, r] of ruleMap) thresholds.set(key, r.threshold);
    const stopProximityThreshold = thresholds.get("STOP_PROXIMITY") as { proximityPercent: number };
    const floatingLossThreshold = thresholds.get("FLOATING_LOSS") as {
      limitPercent: number;
      criticalPercent?: number;
    };
    const newsThreshold = thresholds.get("NEWS_EXPOSURE") as { windowMinutes: number };
    const connectionStaleThreshold = thresholds.get("CONNECTION_STALE") as { limitMinutes: number };
    const accountThresholds = {
      DAILY_LOSS: thresholds.get("DAILY_LOSS") as never,
      DRAWDOWN: thresholds.get("DRAWDOWN") as never,
      MARGIN_LEVEL: thresholds.get("MARGIN_LEVEL") as never,
      FREE_MARGIN: thresholds.get("FREE_MARGIN") as never,
      EQUITY_DECLINE: thresholds.get("EQUITY_DECLINE") as never,
      FLOATING_LOSS: floatingLossThreshold as never,
      OPEN_RISK: thresholds.get("OPEN_RISK") as never,
      MISSING_SL: {},
      STOP_PROXIMITY: stopProximityThreshold as never,
      NEWS_EXPOSURE: newsThreshold as never,
      CONNECTION_STALE: { limitMinutes: connectionStaleThreshold.limitMinutes },
      POSITION_CHANGE: {},
    };

    const allDetections: Detection[] = [];
    const resolvedTicketKeys: string[] = [];
    let monitored = 0;

    for (const account of accounts) {
      const prevSnapshot = await db.monitoringSnapshot.findUnique({
        where: { mt5AccountId: account.id },
      });
      const fr = freshnessReport(account.connection.lastSyncAt ?? account.lastSyncAt, now);
      const positions = toMonitoredPositions(account.positions);
      const equity = Number(account.equity.toString());
      const margin = Number(account.margin.toString());
      const marginLevelPct = margin > 0 ? (equity / margin) * 100 : null;

      // Phase 4 open-risk (the only source of open-risk numbers).
      let openRiskPercent: number | null = null;
      let openRiskAmount: number | null = null;
      try {
        const evalResult = await evaluateMt5AccountRisk(userId, account.id, {
          config: CONSERVATIVE_STARTER_PROFILE,
          rateProvider: buildReferenceRateProvider(),
          now,
        });
        if (evalResult?.openRisk && !evalResult.staleData) {
          openRiskPercent = evalResult.openRisk.totalOpenRiskPercent;
          openRiskAmount = evalResult.openRisk.totalOpenRisk;
        }
      } catch {
        // Provider failure never fabricates a risk number — left null (§12).
      }

      // Daily baseline: first cycle of a new UTC day freezes the baseline.
      let baselineEquity =
        prevSnapshot?.dailyBaselineEquity != null
          ? Number(prevSnapshot.dailyBaselineEquity.toString())
          : null;
      let baselineDate = prevSnapshot?.dailyBaselineDate ?? null;
      if (baselineDate !== today || baselineEquity == null) {
        baselineEquity = prevSnapshot != null ? Number(prevSnapshot.equity.toString()) : equity;
        baselineDate = today;
      }
      const peakEquity = Math.max(
        prevSnapshot ? Number(prevSnapshot.peakEquity.toString()) : 0,
        equity,
      );
      const dailyLossPct =
        baselineEquity != null && baselineEquity > 0 && equity < baselineEquity
          ? ((baselineEquity - equity) / baselineEquity) * 100
          : null;

      const input: AccountMonitorInput = {
        accountId: account.id,
        currency: account.currency,
        balance: Number(account.balance.toString()),
        equity,
        marginUsed: margin,
        freeMargin: Number(account.freeMargin.toString()),
        marginLevelPercent: marginLevelPct != null ? Math.round(marginLevelPct * 100) / 100 : null,
        openRiskPercent,
        dailyBaselineEquity: baselineEquity,
        dailyBaselineDate: baselineDate,
        peakEquity: peakEquity > 0 ? peakEquity : equity,
        positions,
        previous: prevSnapshot
          ? {
              equity: Number(prevSnapshot.equity.toString()),
              capturedAt: prevSnapshot.updatedAt.toISOString(),
            }
          : null,
        dataCapturedAt: (account.connection.lastSyncAt ?? account.lastSyncAt ?? now).toISOString(),
        freshness: fr.freshness,
      };

      const accountDetections = monitorAccount(input, accountThresholds);

      // Position diff against the previous snapshot's frozen positions.
      const prevPositions: MonitoredPosition[] = Array.isArray(prevSnapshot?.positionsJson)
        ? (prevSnapshot!.positionsJson as unknown as MonitoredPosition[])
        : [];
      const posResult = monitorPositions({
        accountId: account.id,
        currency: account.currency,
        equity,
        current: positions,
        previous: prevPositions,
        thresholds: {
          DAILY_LOSS: accountThresholds.DAILY_LOSS,
          DRAWDOWN: accountThresholds.DRAWDOWN,
          MARGIN_LEVEL: accountThresholds.MARGIN_LEVEL,
          FREE_MARGIN: accountThresholds.FREE_MARGIN,
          EQUITY_DECLINE: accountThresholds.EQUITY_DECLINE,
          FLOATING_LOSS: floatingLossThreshold,
          OPEN_RISK: accountThresholds.OPEN_RISK,
          MISSING_SL: {},
          STOP_PROXIMITY: stopProximityThreshold,
          NEWS_EXPOSURE: newsThreshold,
          CONNECTION_STALE: { limitMinutes: connectionStaleThreshold.limitMinutes },
          POSITION_CHANGE: {},
        },
        freshness: fr.freshness,
      });
      resolvedTicketKeys.push(...posResult.closedTickets);

      // News exposure from the Phase 8 calendar (never fabricated).
      const windowMin = newsThreshold.windowMinutes;
      const positionCurrencies = new Set<string>();
      for (const p of positions) {
        for (const c of relevanceForInstrument(p.symbol).currencies) positionCurrencies.add(c);
      }
      let newsDetections: Detection[] = [];
      if (positionCurrencies.size > 0) {
        const events = await db.economicEvent.findMany({
          where: {
            currency: { in: [...positionCurrencies] },
            scheduledAt: {
              gte: new Date(now.getTime() - 20 * 60_000),
              lte: new Date(now.getTime() + windowMin * 60_000),
            },
          },
          take: 50,
        });
        newsDetections = monitorNewsExposure({
          positions,
          events: events.map((e) => ({
            providerEventId: e.providerEventId,
            eventName: e.eventName,
            currency: e.currency,
            impact: e.impact as "HIGH" | "MEDIUM" | "LOW" | null,
            scheduledAt: e.scheduledAt.toISOString(),
          })),
          accountId: account.id,
          thresholds: { NEWS_EXPOSURE: { windowMinutes: windowMin } } as never,
          now,
        }).detections;
      }

      allDetections.push(...accountDetections, ...posResult.detections, ...newsDetections);

      // ── Upsert the monitoring checkpoint (§12): the NEXT cycle's diff, the
      // daily baseline and the equity peak all derive from this row.
      const floatingPnlSum = positions.reduce((acc, p) => acc + p.profit, 0);
      const drawdownPct =
        peakEquity > 0 && equity < peakEquity ? ((peakEquity - equity) / peakEquity) * 100 : null;
      await db.monitoringSnapshot.upsert({
        where: { mt5AccountId: account.id },
        create: {
          userId,
          mt5AccountId: account.id,
          connectionId: account.connection.id,
          currency: account.currency,
          balance: account.balance.toString(),
          equity: account.equity.toString(),
          floatingPnl: floatingPnlSum.toFixed(2),
          marginUsed: account.margin.toString(),
          freeMargin: account.freeMargin.toString(),
          marginLevel: account.marginLevel != null ? account.marginLevel.toString() : null,
          dailyBaselineEquity: baselineEquity != null ? baselineEquity.toFixed(2) : null,
          dailyBaselineDate: baselineDate,
          dailyLossPercent: dailyLossPct != null ? dailyLossPct.toFixed(4) : null,
          peakEquity: peakEquity.toFixed(2),
          drawdownPercent: drawdownPct != null ? drawdownPct.toFixed(4) : null,
          openRiskPercent: openRiskPercent != null ? openRiskPercent.toFixed(4) : null,
          positionsCount: positions.length,
          positionsWithoutSl: positions.filter((p) => p.stopLoss == null).length,
          positionsJson: JSON.parse(JSON.stringify(positions)),
          dataCapturedAt: input.dataCapturedAt,
          freshness: fr.freshness,
          isStale: fr.freshness === "STALE" || fr.freshness === "UNKNOWN",
          updatedAt: now,
        },
        update: {
          balance: account.balance.toString(),
          equity: account.equity.toString(),
          floatingPnl: floatingPnlSum.toFixed(2),
          marginUsed: account.margin.toString(),
          freeMargin: account.freeMargin.toString(),
          marginLevel: account.marginLevel != null ? account.marginLevel.toString() : null,
          dailyBaselineEquity: baselineEquity != null ? baselineEquity.toFixed(2) : null,
          dailyBaselineDate: baselineDate,
          dailyLossPercent: dailyLossPct != null ? dailyLossPct.toFixed(4) : null,
          peakEquity: peakEquity.toFixed(2),
          drawdownPercent: drawdownPct != null ? drawdownPct.toFixed(4) : null,
          openRiskPercent: openRiskPercent != null ? openRiskPercent.toFixed(4) : null,
          positionsCount: positions.length,
          positionsWithoutSl: positions.filter((p) => p.stopLoss == null).length,
          positionsJson: JSON.parse(JSON.stringify(positions)),
          dataCapturedAt: input.dataCapturedAt,
          freshness: fr.freshness,
          isStale: fr.freshness === "STALE" || fr.freshness === "UNKNOWN",
          updatedAt: now,
        },
      });
      monitored++;
    }

    // ── Portfolio aggregation (opt-in, §4C) ──
    if (config.portfolioMonitoring) {
      const provider = buildReferenceRateProvider();
      const currencies = [...new Set(accounts.map((a) => a.currency))];
      const baseCurrency = accounts[0].currency;
      const rates: Record<string, Record<string, number>> = {};
      for (const from of currencies) {
        rates[from] = {};
        for (const to of currencies) {
          if (from === to) {
            rates[from][to] = 1;
            continue;
          }
          const q = provider.getQuote(from, to);
          if (q) rates[from][to] = Number(q.rate.toString());
        }
      }
      const portfolio = monitorPortfolio({
        accounts: accounts.map((a) => ({
          accountId: a.id,
          currency: a.currency,
          equity: Number(a.equity.toString()),
          openRiskAmount: null,
          floatingPnl: a.positions.reduce(
            (s, p) => s + Number(p.profit.toString()) + Number(p.swap.toString()),
            0,
          ),
          positions: toMonitoredPositions(a.positions),
        })),
        baseCurrency,
        rates,
        thresholds: {
          DAILY_LOSS: accountThresholds.DAILY_LOSS,
          DRAWDOWN: accountThresholds.DRAWDOWN,
          MARGIN_LEVEL: accountThresholds.MARGIN_LEVEL,
          FREE_MARGIN: accountThresholds.FREE_MARGIN,
          EQUITY_DECLINE: accountThresholds.EQUITY_DECLINE,
          FLOATING_LOSS: floatingLossThreshold,
          OPEN_RISK: accountThresholds.OPEN_RISK,
          MISSING_SL: {},
          STOP_PROXIMITY: stopProximityThreshold,
          NEWS_EXPOSURE: newsThreshold,
          CONNECTION_STALE: { limitMinutes: connectionStaleThreshold.limitMinutes },
          POSITION_CHANGE: {},
        },
        now,
      });
      allDetections.push(...portfolio.detections);
    }

    // ── Alert engine (pure) → persistence (§7) ──
    const plan = planAlertActions({
      detections: allDetections,
      existing: existingRows,
      rules: engineConfigs,
      now,
    });

    for (const d of plan.creates) {
      const alert = await db.riskAlert.create({
        data: {
          userId,
          accountId: d.accountId ?? null,
          positionRef: d.positionTicket ?? null,
          category: d.category,
          severity: d.severity,
          title: d.title,
          description: d.description,
          ruleKey: d.ruleKey,
          observedValue: d.observedValue ? JSON.parse(JSON.stringify(d.observedValue)) : undefined,
          threshold: d.thresholdValue ? JSON.parse(JSON.stringify(d.thresholdValue)) : undefined,
          dataSource: d.dataSource,
          dedupeKey: d.dedupeKey,
          detectedAt: new Date(d.eventAt),
          eventAt: new Date(d.eventAt),
          lastSeenAt: now,
        },
      });
      await db.riskAlertHistory.create({
        data: {
          alertId: alert.id,
          userId,
          kind: "CREATED",
          detail: JSON.parse(
            JSON.stringify({
              observedValue: d.observedValue ?? null,
              threshold: d.thresholdValue ?? null,
            }),
          ),
        },
      });
      await recordEvent(userId, d, now);
      alertsCreated++;
      await dispatchFor(userId, config, alert.id, d);
    }

    for (const esc of plan.escalations) {
      const alert = await db.riskAlert.update({
        where: { id: esc.alertId },
        data: {
          severity: esc.to,
          escalationLevel: { increment: 1 },
          lastSeenAt: now,
          updatedAt: now,
          description: esc.detection.description,
          observedValue: esc.detection.observedValue
            ? JSON.parse(JSON.stringify(esc.detection.observedValue))
            : undefined,
        },
      });
      await db.riskAlertHistory.create({
        data: {
          alertId: esc.alertId,
          userId,
          kind: "ESCALATED",
          detail: JSON.parse(JSON.stringify({ from: esc.from, to: esc.to })),
        },
      });
      await recordEvent(userId, esc.detection, now);
      alertsEscalated++;
      await dispatchFor(userId, config, alert.id, esc.detection);
    }

    for (const t of plan.touches) {
      await db.riskAlert.update({
        where: { id: t.alertId },
        data: { lastSeenAt: now, updatedAt: now },
      });
      await db.riskAlertHistory.create({
        data: {
          alertId: t.alertId,
          userId,
          kind: "STILL_PRESENT",
          detail: JSON.parse(JSON.stringify({ observedValue: t.detection.observedValue ?? null })),
        },
      });
    }

    for (const r of plan.retriggers) {
      await db.riskAlert.update({
        where: { id: r.alertId },
        data: { lastSeenAt: now, updatedAt: now, description: r.detection.description },
      });
      await db.riskAlertHistory.create({
        data: { alertId: r.alertId, userId, kind: "RETRIGGERED" },
      });
      const alert = await db.riskAlert.findUniqueOrThrow({ where: { id: r.alertId } });
      await dispatchFor(userId, config, alert.id, {
        ...r.detection,
        severity: alert.severity as Detection["severity"],
      });
    }

    for (const r of plan.resolutions) {
      await db.riskAlert.update({
        where: { id: r.alertId },
        data: { status: "RESOLVED", resolvedAt: now, resolutionNote: r.note, updatedAt: now },
      });
      await db.riskAlertHistory.create({
        data: {
          alertId: r.alertId,
          userId,
          kind: "RESOLVED",
          detail: JSON.parse(JSON.stringify({ note: r.note, automatic: true })),
        },
      });
      alertsResolved++;
    }

    // Position-scoped risk alerts for CLOSED tickets resolve explicitly (§7).
    if (resolvedTicketKeys.length > 0) {
      const positionAlerts = await db.riskAlert.findMany({
        where: {
          userId,
          status: { in: ["OPEN", "ACKNOWLEDGED"] },
          positionRef: { in: resolvedTicketKeys },
          category: { in: ["POSITION_RISK", "POSITION_CHANGE"] },
        },
      });
      for (const a of positionAlerts) {
        if (plan.resolutions.some((r) => r.alertId === a.id)) continue;
        await db.riskAlert.update({
          where: { id: a.id },
          data: {
            status: "RESOLVED",
            resolvedAt: now,
            resolutionNote: "Position closed.",
            updatedAt: now,
          },
        });
        await db.riskAlertHistory.create({
          data: {
            alertId: a.id,
            userId,
            kind: "RESOLVED",
            detail: JSON.parse(JSON.stringify({ note: "Position closed.", automatic: true })),
          },
        });
        alertsResolved++;
      }
    }

    eventsRecorded += alertsCreated + alertsEscalated;

    return {
      ok: true,
      userId,
      accountsMonitored: monitored,
      alertsCreated,
      alertsEscalated,
      alertsResolved,
      eventsRecorded,
    };
  } catch (err) {
    return {
      ok: false,
      userId,
      accountsMonitored,
      alertsCreated,
      alertsEscalated,
      alertsResolved,
      eventsRecorded,
      error: err instanceof Error ? err.message.slice(0, 300) : "unknown error",
    };
  }
}

/** Idempotent MonitoringEvent write (§12 duplicate-update protection). */
async function recordEvent(userId: string, d: Detection, now: Date): Promise<void> {
  const eventKey = `${d.dedupeKey}:${new Date(d.eventAt).toISOString().slice(0, 16)}`;
  const exists = await db.monitoringEvent.findFirst({ where: { userId, eventKey } });
  if (exists) return;
  await db.monitoringEvent.create({
    data: {
      userId,
      mt5AccountId: d.accountId ?? null,
      kind: d.ruleKey,
      severity: d.severity,
      positionTicket: d.positionTicket ?? null,
      detail: JSON.parse(
        JSON.stringify({
          title: d.title,
          description: d.description,
          observedValue: d.observedValue ?? null,
          threshold: d.thresholdValue ?? null,
          dataSource: d.dataSource,
        }),
      ),
      detectedAt: now,
      eventKey,
    },
  });
}

async function dispatchFor(
  userId: string,
  config: MonitoringConfigurationValues,
  alertId: string,
  d: Detection,
): Promise<void> {
  // The rule's channel flags govern delivery (defaults in-app only).
  const rule = await db.monitoringRule
    .findUnique({ where: { userId_ruleKey: { userId, ruleKey: d.ruleKey } } })
    .catch(() => null);
  const channels = (rule?.channels as
    { inApp: boolean; email: boolean; telegram: boolean } | undefined) ?? {
    inApp: true,
    email: false,
    telegram: false,
  };
  try {
    await dispatchAlertNotifications(
      {
        userId,
        alertId,
        ruleKey: d.ruleKey,
        severity: d.severity,
        title: d.title,
        description: d.description,
        channels,
      },
      config,
    );
    await db.riskAlertHistory.create({
      data: {
        alertId,
        userId,
        kind: "NOTIFIED",
        detail: JSON.parse(JSON.stringify({ severity: d.severity })),
      },
    });
  } catch (err) {
    await db.riskAlertHistory.create({
      data: {
        alertId,
        userId,
        kind: "NOTIFICATION_FAILED",
        detail: JSON.parse(
          JSON.stringify({ error: err instanceof Error ? err.message.slice(0, 200) : "unknown" }),
        ),
      },
    });
  }
}

/** Run cycles for ALL users with monitoring enabled (cron entry, §12). */
export async function runAllMonitoringCycles(
  now: Date = new Date(),
): Promise<{ runId: string; outcomes: CycleOutcome[] }> {
  const run = await db.agentRun.create({
    data: { kind: "FOREX_MONITOR", provider: "monitoring", status: "RUNNING", startedAt: now },
  });
  const configs = await db.monitoringConfiguration.findMany({
    where: { enabled: true },
    select: { userId: true },
  });
  const outcomes: CycleOutcome[] = [];
  for (const c of configs) {
    outcomes.push(await runMonitoringCycleForUser(c.userId, now));
  }
  await db.agentRun.update({
    where: { id: run.id },
    data: {
      status: outcomes.every((o) => o.ok) ? "SUCCEEDED" : "PARTIAL",
      itemsFound: outcomes.length,
      itemsStored: outcomes.reduce(
        (s, o) => s + o.alertsCreated + o.alertsEscalated + o.alertsResolved,
        0,
      ),
      error: outcomes.find((o) => !o.ok)?.error ?? null,
      finishedAt: new Date(),
    },
  });
  return { runId: run.id, outcomes };
}

/** Retention sweep (§13): resolved alerts + events older than the window. */
export async function pruneMonitoringHistory(
  now: Date = new Date(),
): Promise<{ alertsPruned: number; eventsPruned: number }> {
  const configs = await db.monitoringConfiguration.findMany({
    select: { userId: true, retentionDays: true },
  });
  let alertsPruned = 0;
  let eventsPruned = 0;
  for (const c of configs) {
    const cutoff = new Date(now.getTime() - c.retentionDays * 86_400_000);
    alertsPruned += (
      await db.riskAlert.deleteMany({
        where: { userId: c.userId, status: "RESOLVED", resolvedAt: { lt: cutoff } },
      })
    ).count;
    eventsPruned += (
      await db.monitoringEvent.deleteMany({
        where: { userId: c.userId, detectedAt: { lt: cutoff } },
      })
    ).count;
  }
  return { alertsPruned, eventsPruned };
}
