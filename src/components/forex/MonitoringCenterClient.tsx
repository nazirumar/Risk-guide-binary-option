"use client";

/**
 * Phase 10 — Forex Monitoring Center (spec §8).
 *
 * Sections: configuration & rules → account overview (with explicit freshness
 * badges — stale data is NEVER shown as live) → open positions (danger
 * indicators) → risk status → recent alerts (acknowledge inline) → connection
 * status → last cycle. Updates arrive via POLLING of the ownership-scoped
 * overview API every 15 s (documented transport fallback; reconnection-safe:
 * a failed poll leaves the last good state on screen with a warning).
 */
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  acknowledgeAlertAction,
  getMonitoringConfigurationAction,
  getMonitoringOverviewAction,
  runMonitoringNowAction,
  updateMonitoringConfigurationAction,
  updateMonitoringRuleAction,
} from "@/server/actions/monitoring";
import {
  MONITORING_RULE_LABELS,
  SEVERITIES,
  type MonitoringRuleKey,
  type Severity,
} from "@/lib/monitoring/types";

interface MonitoredPositionView {
  ticket: string;
  symbol: string;
  direction: string;
  volumeLots: number;
  entryPrice: number;
  currentPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number;
  openTime: string;
  syncedAt: string;
}
interface AccountView {
  accountId: string;
  connectionName: string;
  connectionStatus: string;
  agentVersion: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastHandshakeAt: string | null;
  freshness: string;
  freshnessLabel: string;
  ageSeconds: number | null;
  currency: string;
  balance: number;
  equity: number;
  marginUsed: number;
  freeMargin: number;
  marginLevel: number | null;
  snapshot: {
    floatingPnl: number;
    dailyBaselineEquity: number | null;
    dailyBaselineDate: string | null;
    dailyLossPercent: number | null;
    drawdownPercent: number | null;
    openRiskPercent: number | null;
    peakEquity: number;
    positionsCount: number;
    positionsWithoutSl: number;
    dataCapturedAt: string;
    freshness: string;
    isStale: boolean;
    updatedAt: string;
  } | null;
  positions: MonitoredPositionView[];
}
interface Overview {
  ok: boolean;
  monitoringEnabled: boolean;
  accounts: AccountView[];
  recentAlerts: {
    id: string;
    category: string;
    severity: string;
    title: string;
    status: string;
    positionRef: string | null;
    updatedAt: string;
    escalationLevel: number;
  }[];
  lastCycle: {
    status: string;
    startedAt: string;
    finishedAt: string | null;
    error: string | null;
  } | null;
}
interface RuleView {
  id: string | null;
  ruleKey: MonitoringRuleKey;
  enabled: boolean;
  severity: Severity;
  cooldownMinutes: number;
  channels: { inApp: boolean; email: boolean; telegram: boolean };
  threshold: Record<string, number | undefined>;
  isStored: boolean;
}

const SEVERITY_STYLE: Record<string, string> = {
  INFO: "border-border bg-muted text-muted-foreground",
  LOW: "border-sky-600/40 bg-sky-600/10 text-sky-700",
  MEDIUM: "border-amber-600/40 bg-amber-600/10 text-amber-700",
  HIGH: "border-orange-600/40 bg-orange-600/10 text-orange-700",
  CRITICAL: "border-red-600/40 bg-red-600/10 text-red-700",
};
const FRESHNESS_STYLE: Record<string, string> = {
  LIVE: "text-emerald-700",
  RECENT: "text-amber-700",
  STALE: "text-red-700 font-semibold",
  UNKNOWN: "text-muted-foreground",
};

const POLL_MS = 15_000;

export function MonitoringCenterClient() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [rules, setRules] = useState<RuleView[]>([]);
  const [config, setConfig] = useState<{
    enabled: boolean;
    portfolioMonitoring: boolean;
    quietHours: { start: string; end: string; timezone: string } | null;
    criticalBypassQuietHours: boolean;
    retentionDays: number;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pollError, setPollError] = useState(false);
  const [openRule, setOpenRule] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const lastFetch = useRef<number>(0);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/forex/monitoring/overview", { cache: "no-store" });
      const json = (await res.json()) as Overview;
      setOverview(json);
      setPollError(false);
      lastFetch.current = Date.now();
    } catch {
      setPollError(true); // keep last good state; never fake liveness (§9)
    }
  }, []);

  const loadConfig = useCallback(async () => {
    const res = await getMonitoringConfigurationAction();
    if (res.ok) {
      setRules(res.rules as unknown as RuleView[]);
      setConfig(res.config as never);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadConfig();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load, loadConfig]);

  const runNow = () =>
    startTransition(async () => {
      const res = await runMonitoringNowAction();
      setMessage(res.ok ? res.message : res.message);
      if (res.ok) void load();
    });

  const ack = (id: string) =>
    startTransition(async () => {
      const res = await acknowledgeAlertAction(id);
      setMessage(res.message);
      void load();
    });

  const saveConfig = () =>
    startTransition(async () => {
      const res = await updateMonitoringConfigurationAction(config);
      setMessage(res.message);
    });

  const saveRule = (rule: RuleView) =>
    startTransition(async () => {
      const res = await updateMonitoringRuleAction(rule);
      setMessage(res.message);
      if (res.ok) void loadConfig();
    });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Forex Monitoring Center</h1>
        <span
          className={`rounded border px-2 py-0.5 text-xs ${overview?.monitoringEnabled ? "border-emerald-600/40 bg-emerald-600/10 text-emerald-700" : "border-border bg-muted text-muted-foreground"}`}
        >
          {overview?.monitoringEnabled ? "monitoring ON" : "monitoring OFF"}
        </span>
        {pollError && (
          <span className="rounded border border-red-600/40 bg-red-600/10 px-2 py-0.5 text-xs text-red-700">
            poll failed — showing last known state
          </span>
        )}
        <Button size="sm" variant="outline" onClick={runNow} disabled={pending}>
          Run cycle now
        </Button>
        <Link href="/app/forex/alerts" className="text-sm text-primary underline">
          Alert history →
        </Link>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      {overview?.lastCycle && (
        <p className="text-xs text-muted-foreground">
          Last cron cycle: {overview.lastCycle.status} · started{" "}
          {overview.lastCycle.startedAt.slice(0, 16).replace("T", " ")}Z
          {overview.lastCycle.error ? ` · error: ${overview.lastCycle.error}` : ""}
        </p>
      )}

      {/* Configuration */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Monitoring configuration</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {config ? (
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                />{" "}
                Enable monitoring
              </label>
              <label className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={config.portfolioMonitoring}
                  onChange={(e) => setConfig({ ...config, portfolioMonitoring: e.target.checked })}
                />{" "}
                Portfolio aggregation
              </label>
              <label className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={config.criticalBypassQuietHours}
                  onChange={(e) =>
                    setConfig({ ...config, criticalBypassQuietHours: e.target.checked })
                  }
                />{" "}
                Critical bypasses quiet hours
              </label>
              <div>
                <Label className="text-xs">Quiet hours</Label>
                <div className="flex items-center gap-1">
                  <Input
                    className="w-24"
                    value={config.quietHours?.start ?? ""}
                    placeholder="23:00"
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        quietHours: e.target.value
                          ? {
                              start: e.target.value,
                              end: config.quietHours?.end ?? "07:00",
                              timezone: config.quietHours?.timezone ?? "UTC",
                            }
                          : null,
                      })
                    }
                  />
                  <span>–</span>
                  <Input
                    className="w-24"
                    value={config.quietHours?.end ?? ""}
                    placeholder="07:00"
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        quietHours: e.target.value
                          ? {
                              start: config.quietHours?.start ?? "23:00",
                              end: e.target.value,
                              timezone: config.quietHours?.timezone ?? "UTC",
                            }
                          : null,
                      })
                    }
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">Retention (days)</Label>
                <Input
                  className="w-24"
                  value={String(config.retentionDays)}
                  onChange={(e) =>
                    setConfig({ ...config, retentionDays: Number(e.target.value) || 90 })
                  }
                />
              </div>
              <Button size="sm" variant="outline" onClick={saveConfig} disabled={pending}>
                Save
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Loading configuration…</p>
          )}
        </CardContent>
      </Card>

      {/* Rules */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Alert rules (configurable thresholds, severity, cooldown, channels)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1">
          {rules.map((r) => (
            <div key={r.ruleKey} className="rounded-md border border-border/60">
              <button
                className="flex w-full flex-wrap items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted/40"
                onClick={() => setOpenRule(openRule === r.ruleKey ? null : r.ruleKey)}
              >
                <span className="font-medium">{MONITORING_RULE_LABELS[r.ruleKey]}</span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-xs ${SEVERITY_STYLE[r.severity]}`}
                >
                  {r.severity}
                </span>
                <span
                  className={`ml-auto text-xs ${r.enabled ? "text-emerald-700" : "text-muted-foreground"}`}
                >
                  {r.enabled ? "enabled" : "disabled"}
                </span>
                <span className="text-xs text-muted-foreground">cooldown {r.cooldownMinutes}m</span>
              </button>
              {openRule === r.ruleKey && (
                <div className="space-y-2 border-t border-border/60 px-3 py-2 text-xs">
                  {Object.entries(r.threshold).map(([k, v]) => (
                    <div key={k} className="flex items-center gap-2">
                      <Label className="w-44">{k}</Label>
                      <Input
                        className="w-24"
                        value={String(v ?? "")}
                        onChange={(e) =>
                          setRules((rs) =>
                            rs.map((x) =>
                              x.ruleKey === r.ruleKey
                                ? {
                                    ...x,
                                    threshold: {
                                      ...x.threshold,
                                      [k]:
                                        e.target.value === "" ? undefined : Number(e.target.value),
                                    },
                                  }
                                : x,
                            ),
                          )
                        }
                      />
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    <Label className="text-xs">Severity</Label>
                    <select
                      aria-label="Rule severity"
                      className="rounded border border-input bg-transparent px-1 py-0.5"
                      value={r.severity}
                      onChange={(e) =>
                        setRules((rs) =>
                          rs.map((x) =>
                            x.ruleKey === r.ruleKey
                              ? { ...x, severity: e.target.value as Severity }
                              : x,
                          ),
                        )
                      }
                    >
                      {SEVERITIES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                    <Label className="text-xs">Cooldown (min)</Label>
                    <Input
                      className="w-16"
                      value={String(r.cooldownMinutes)}
                      onChange={(e) =>
                        setRules((rs) =>
                          rs.map((x) =>
                            x.ruleKey === r.ruleKey
                              ? { ...x, cooldownMinutes: Number(e.target.value) || 0 }
                              : x,
                          ),
                        )
                      }
                    />
                    {(["inApp", "email", "telegram"] as const).map((ch) => (
                      <label key={ch} className="flex items-center gap-1 text-xs">
                        <input
                          type="checkbox"
                          checked={r.channels[ch]}
                          onChange={(e) =>
                            setRules((rs) =>
                              rs.map((x) =>
                                x.ruleKey === r.ruleKey
                                  ? { ...x, channels: { ...x.channels, [ch]: e.target.checked } }
                                  : x,
                              ),
                            )
                          }
                        />{" "}
                        {ch}
                      </label>
                    ))}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => saveRule(r)}
                    disabled={pending}
                  >
                    Save rule
                  </Button>
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Accounts */}
      {(overview?.accounts.length ?? 0) === 0 ? (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">
            No active MT5 accounts. Connect one via the MT5 sync page to start monitoring.
          </CardContent>
        </Card>
      ) : (
        overview!.accounts.map((a) => {
          const s = a.snapshot;
          const dangerous = a.positions.filter((p) => p.stopLoss == null || p.profit < 0);
          return (
            <Card key={a.accountId}>
              <CardHeader className="pb-1">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  {a.connectionName}{" "}
                  <span className="text-xs text-muted-foreground">({a.currency})</span>
                  <span className={`text-xs ${FRESHNESS_STYLE[a.freshness] ?? ""}`}>
                    {a.freshness}
                    {a.ageSeconds != null ? ` · ${Math.round(a.ageSeconds)}s old` : ""}
                  </span>
                  {s?.isStale && (
                    <span className="rounded border border-red-600/40 bg-red-600/10 px-1.5 py-0.5 text-xs text-red-700">
                      STALE — not live
                    </span>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 md:grid-cols-4 lg:grid-cols-5">
                  <Metric label="Balance" value={a.balance.toFixed(2)} />
                  <Metric label="Equity" value={a.equity.toFixed(2)} />
                  <Metric
                    label="Floating P&L"
                    value={(
                      s?.floatingPnl ?? a.positions.reduce((x, p) => x + p.profit, 0)
                    ).toFixed(2)}
                    tone={(s?.floatingPnl ?? 0) < 0 ? "bad" : "good"}
                  />
                  <Metric label="Margin used" value={a.marginUsed.toFixed(2)} />
                  <Metric label="Free margin" value={a.freeMargin.toFixed(2)} />
                  <Metric
                    label="Margin level"
                    value={a.marginLevel != null ? `${a.marginLevel}%` : "—"}
                    tone={a.marginLevel != null && a.marginLevel < 200 ? "bad" : undefined}
                  />
                  <Metric
                    label="Daily P&L"
                    value={s?.dailyLossPercent != null ? `-${s.dailyLossPercent}%` : "—"}
                    tone={s?.dailyLossPercent != null && s.dailyLossPercent > 0 ? "bad" : undefined}
                  />
                  <Metric
                    label="Drawdown"
                    value={s?.drawdownPercent != null ? `${s.drawdownPercent}%` : "—"}
                    tone={s?.drawdownPercent != null && s.drawdownPercent > 5 ? "bad" : undefined}
                  />
                  <Metric
                    label="Open risk"
                    value={s?.openRiskPercent != null ? `${s.openRiskPercent}%` : "—"}
                    tone={s?.openRiskPercent != null && s.openRiskPercent > 6 ? "bad" : undefined}
                  />
                  <Metric
                    label="Open positions"
                    value={`${a.positions.length}${s?.positionsWithoutSl ? ` (${s.positionsWithoutSl} w/o SL)` : ""}`}
                    tone={s?.positionsWithoutSl ? "bad" : undefined}
                  />
                </div>

                {a.positions.length > 0 && (
                  <div className="overflow-x-auto rounded-md border border-border/60">
                    <table className="w-full min-w-160 text-xs">
                      <thead className="bg-muted/50 text-left">
                        <tr>
                          <th className="px-2 py-1">Symbol</th>
                          <th>Dir</th>
                          <th>Lots</th>
                          <th>Entry</th>
                          <th>Current</th>
                          <th>SL</th>
                          <th>TP</th>
                          <th>P&L</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {a.positions.map((p) => (
                          <tr key={p.ticket} className="border-t border-border/40">
                            <td className="px-2 py-1 font-medium">{p.symbol}</td>
                            <td>{p.direction}</td>
                            <td>{p.volumeLots}</td>
                            <td>{p.entryPrice}</td>
                            <td>{p.currentPrice ?? "—"}</td>
                            <td className={p.stopLoss == null ? "text-red-700 font-semibold" : ""}>
                              {p.stopLoss ?? "MISSING"}
                            </td>
                            <td>{p.takeProfit ?? "—"}</td>
                            <td className={p.profit < 0 ? "text-red-700" : "text-emerald-700"}>
                              {p.profit.toFixed(2)}
                            </td>
                            <td>
                              {p.stopLoss == null
                                ? "unprotected"
                                : dangerous.includes(p)
                                  ? "at risk"
                                  : "open"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <p className="text-xs text-muted-foreground">
                  Connection: {a.connectionStatus} · agent {a.agentVersion ?? "unknown"} · last sync{" "}
                  {a.lastSyncAt?.slice(0, 16).replace("T", " ") ?? "never"}Z
                  {a.lastSyncError ? ` · last error: ${a.lastSyncError}` : ""}
                </p>
              </CardContent>
            </Card>
          );
        })
      )}

      {/* Recent alerts */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Recent alerts</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {(overview?.recentAlerts.length ?? 0) === 0 && (
            <p className="text-xs text-muted-foreground">No alerts yet.</p>
          )}
          {overview?.recentAlerts.map((al) => (
            <div
              key={al.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-1.5 text-xs"
            >
              <span className={`rounded border px-1.5 py-0.5 ${SEVERITY_STYLE[al.severity] ?? ""}`}>
                {al.severity}
              </span>
              <span className="font-medium">{al.title}</span>
              {al.escalationLevel > 0 && (
                <span className="text-orange-700">×{al.escalationLevel} escalated</span>
              )}
              <span
                className={`ml-auto ${al.status === "RESOLVED" ? "text-muted-foreground line-through" : "text-amber-700"}`}
              >
                {al.status}
              </span>
              {al.status !== "RESOLVED" && (
                <Button size="sm" variant="ghost" onClick={() => ack(al.id)} disabled={pending}>
                  Acknowledge
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={`text-sm font-semibold tabular-nums ${tone === "bad" ? "text-red-700" : tone === "good" ? "text-emerald-700" : ""}`}
      >
        {value}
      </p>
    </div>
  );
}
