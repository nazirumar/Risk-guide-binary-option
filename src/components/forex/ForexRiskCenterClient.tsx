"use client";

/**
 * Phase 4 — Forex Risk Center UI (spec §14).
 *
 * Accessibility: status is never communicated by color alone — every
 * indicator carries its numeric value, its limit and a text status label.
 * Live vs estimated vs historical data is distinguished via the disclosed
 * assumptions (shown verbatim at the bottom of each panel).
 */
import { useMemo, useState, useTransition } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveForexRiskProfileAction } from "@/server/actions/forex-risk";

type Overview = {
  accountId: string;
  currency: string;
  equity: number;
  balance: number;
  dailyPnl: number;
  dailyLossRemaining: number | null;
  dailyLossUsedPercent: number | null;
  totalOpenRisk: number | null;
  totalOpenRiskPercent: number | null;
  openPositionCount: number;
  usedMargin: number | null;
  freeMargin: number | null;
  marginUtilizationPercent: number | null;
  currentDrawdownPercent: number | null;
  maxHistoricalDrawdownPercent: number | null;
  consecutiveLosses: number;
  tradesToday: number;
  exposure: {
    byCurrency: {
      currency: string;
      netNative: number;
      grossNative: number;
      netInAccount: number | null;
      grossInAccount: number | null;
      valuationAvailable: boolean;
      valuationUnavailableReason?: string;
    }[];
    bySymbol: {
      symbol: string;
      dominantDirection: string;
      longBaseUnits: number;
      shortBaseUnits: number;
      grossBaseUnits: number;
    }[];
    byDirection: { LONG: number; SHORT: number };
    totalGrossInAccount: number | null;
    concentration: {
      currency: string | null;
      netInAccount: number | null;
      sharePercent: number | null;
    };
    assumptions: string[];
  } | null;
  drawdownDetail: {
    daily: {
      peak: number | null;
      current: number;
      drawdownPercent: number | null;
      peakAt: string | null;
    };
    weekly: {
      peak: number | null;
      current: number;
      drawdownPercent: number | null;
      peakAt: string | null;
    };
    monthly: {
      peak: number | null;
      current: number;
      drawdownPercent: number | null;
      peakAt: string | null;
    };
    account: {
      peak: number | null;
      current: number;
      drawdownPercent: number | null;
      peakAt: string | null;
    };
  } | null;
  positions:
    | {
        tradeId: string;
        symbol: string;
        direction: string;
        volumeLots: number;
        hasStopLoss: boolean;
        initialRisk: number | null;
        remainingRisk: number | null;
        unrealizedPnl: number | null;
        missingStopLoss: boolean;
      }[]
    | null;
  missingStopLossTradeIds: string[];
  recentEvents: {
    id: string;
    category: string;
    ruleCode: string;
    severity: string;
    decision: string;
    createdAt: string;
  }[];
  config: Record<string, unknown>;
  assumptions: string[];
};

type AccountOpt = { id: string; name: string; market: string | null; currency: string };

function money(v: number | null | undefined, currency: string, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${currency}`;
}

function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v.toFixed(digits)}%`;
}

/** Indicator row: value + limit + textual status (never color-only). */
function Indicator({
  label,
  value,
  limit,
  status,
}: {
  label: string;
  value: string;
  limit: string;
  status: "OK" | "WARNING" | "BREACHED" | "NO LIMIT SET" | "NO DATA";
}) {
  const badge =
    status === "BREACHED"
      ? "bg-destructive/15 text-destructive border-destructive/40"
      : status === "WARNING"
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/40"
        : status === "NO LIMIT SET" || status === "NO DATA"
          ? "bg-muted text-muted-foreground border-border"
          : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/40";
  return (
    <div className="flex items-center justify-between gap-3 border-b py-2 last:border-b-0">
      <div className="min-w-0">
        <p className="text-sm">{label}</p>
        <p className="text-xs text-muted-foreground">Limit: {limit}</p>
      </div>
      <div className="text-right">
        <p className="text-sm font-medium tabular-nums">{value}</p>
        <span
          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge}`}
        >
          {status}
        </span>
      </div>
    </div>
  );
}

function statusFor(
  usedPercent: number | null,
  limitPercent: number | null,
  breachAt = 100,
): "OK" | "WARNING" | "BREACHED" | "NO LIMIT SET" | "NO DATA" {
  if (usedPercent === null || !Number.isFinite(usedPercent)) return "NO DATA";
  if (limitPercent === null) return "NO LIMIT SET";
  if (usedPercent >= limitPercent) return "BREACHED";
  if (usedPercent >= limitPercent * 0.8) return "WARNING";
  return "OK";
}

const numField = "h-9";

export function ForexRiskCenterClient({
  accounts,
  selectedAccountId,
  overview,
}: {
  accounts: AccountOpt[];
  selectedAccountId: string | null;
  overview: Overview | null;
}) {
  const [saving, startSaving] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const ccy = overview?.currency ?? "USD";
  const config = (overview?.config ?? {}) as Record<string, unknown>;

  // Config form state — initialized from the server-loaded profile.
  const [form, setForm] = useState<Record<string, string>>(() => {
    const f: Record<string, string> = {};
    for (const k of [
      "maxRiskPerTradePercent",
      "maxFixedCashRisk",
      "maxLots",
      "minStopLossPips",
      "maxDailyLossPercent",
      "maxDailyLossAmount",
      "maxTradesPerDay",
      "maxConsecutiveLosses",
      "dailyProfitLockPercent",
      "maxTotalOpenRiskPercent",
      "maxTotalOpenRiskAmount",
      "maxOpenPositions",
      "maxAggregateExposure",
      "maxMarginUtilizationPercent",
      "minFreeMargin",
      "maxDailyDrawdownPercent",
      "maxWeeklyDrawdownPercent",
      "maxMonthlyDrawdownPercent",
      "maxDrawdownPercent",
      "maxNetCurrencyExposurePercent",
      "correlationThreshold",
      "cooldownMinutes",
      "lockoutMinutes",
      "lossStreakRiskReductionPercent",
    ]) {
      const v = config[k];
      f[k] = v === null || v === undefined ? "" : String(v);
    }
    return f;
  });
  const [requireStopLoss, setRequireStopLoss] = useState<boolean>(
    Boolean(config.requireStopLoss ?? true),
  );

  function save() {
    if (!selectedAccountId) return;
    setMessage(null);
    startSaving(async () => {
      const payload: Record<string, unknown> = { requireStopLoss };
      for (const [k, v] of Object.entries(form)) {
        payload[k] = v.trim() === "" ? null : Number(v);
      }
      const res = await saveForexRiskProfileAction(selectedAccountId, payload);
      setMessage(res.ok ? `Saved (config v${res.version}).` : res.message);
    });
  }

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const val = (k: string) => form[k] ?? "";

  const hasForexAccount = accounts.some((a) => a.market === "FOREX");
  const events = useMemo(() => overview?.recentEvents ?? [], [overview]);

  return (
    <div className="space-y-6">
      {/* Account selector */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">Trading account</Label>
          <select
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={selectedAccountId ?? ""}
            onChange={(e) => (window.location.href = `/app/forex-risk?account=${e.target.value}`)}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.market ?? "legacy"} · {a.currency}
              </option>
            ))}
          </select>
        </div>
        <div className="text-sm text-muted-foreground sm:col-span-2 sm:self-end">
          {overview ? (
            <p>
              Equity{" "}
              <strong className="text-foreground tabular-nums">
                {money(overview.equity, ccy)}
              </strong>{" "}
              · Balance{" "}
              <strong className="text-foreground tabular-nums">
                {money(overview.balance, ccy)}
              </strong>{" "}
              · Daily P&L{" "}
              <strong className="text-foreground tabular-nums">
                {money(overview.dailyPnl, ccy)}
              </strong>{" "}
              ({overview.tradesToday} trades today)
            </p>
          ) : (
            <p>
              {hasForexAccount
                ? "Loading overview…"
                : "Create a FOREX-market account to see the risk center."}
            </p>
          )}
        </div>
      </div>

      {!overview ? null : (
        <>
          {/* Risk indicators */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Risk indicators</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-x-8 md:grid-cols-2">
              <div>
                <Indicator
                  label="Daily loss used"
                  value={pct(overview.dailyLossUsedPercent)}
                  limit={pct(num(config.maxDailyLossPercent))}
                  status={statusFor(overview.dailyLossUsedPercent, num(config.maxDailyLossPercent))}
                />
                <Indicator
                  label="Open-risk utilization"
                  value={pct(overview.totalOpenRiskPercent)}
                  limit={pct(num(config.maxTotalOpenRiskPercent))}
                  status={statusFor(
                    overview.totalOpenRiskPercent,
                    num(config.maxTotalOpenRiskPercent),
                  )}
                />
                <Indicator
                  label="Margin utilization"
                  value={pct(overview.marginUtilizationPercent)}
                  limit={pct(num(config.maxMarginUtilizationPercent))}
                  status={statusFor(
                    overview.marginUtilizationPercent,
                    num(config.maxMarginUtilizationPercent),
                  )}
                />
                <Indicator
                  label="Consecutive losses"
                  value={`${overview.consecutiveLosses}`}
                  limit={`${config.maxConsecutiveLosses ?? "no limit"}`}
                  status={
                    config.maxConsecutiveLosses === null ||
                    config.maxConsecutiveLosses === undefined
                      ? "NO LIMIT SET"
                      : overview.consecutiveLosses >= Number(config.maxConsecutiveLosses)
                        ? "BREACHED"
                        : overview.consecutiveLosses >= Number(config.maxConsecutiveLosses) - 1
                          ? "WARNING"
                          : "OK"
                  }
                />
              </div>
              <div>
                <Indicator
                  label="Account drawdown (peak→current)"
                  value={pct(overview.currentDrawdownPercent)}
                  limit={pct(num(config.maxDrawdownPercent))}
                  status={statusFor(
                    overview.currentDrawdownPercent,
                    num(config.maxDrawdownPercent),
                  )}
                />
                <Indicator
                  label="Daily drawdown"
                  value={pct(overview.drawdownDetail?.daily.drawdownPercent ?? null)}
                  limit={pct(num(config.maxDailyDrawdownPercent))}
                  status={statusFor(
                    overview.drawdownDetail?.daily.drawdownPercent ?? null,
                    num(config.maxDailyDrawdownPercent),
                  )}
                />
                <Indicator
                  label="Weekly drawdown"
                  value={pct(overview.drawdownDetail?.weekly.drawdownPercent ?? null)}
                  limit={pct(num(config.maxWeeklyDrawdownPercent))}
                  status={statusFor(
                    overview.drawdownDetail?.weekly.drawdownPercent ?? null,
                    num(config.maxWeeklyDrawdownPercent),
                  )}
                />
                <Indicator
                  label="Monthly drawdown"
                  value={pct(overview.drawdownDetail?.monthly.drawdownPercent ?? null)}
                  limit={pct(num(config.maxMonthlyDrawdownPercent))}
                  status={statusFor(
                    overview.drawdownDetail?.monthly.drawdownPercent ?? null,
                    num(config.maxMonthlyDrawdownPercent),
                  )}
                />
              </div>
              <div className="mt-3 md:col-span-2">
                <Indicator
                  label="Free margin"
                  value={money(overview.freeMargin, ccy)}
                  limit={money(num(config.minFreeMargin), ccy)}
                  status={
                    overview.freeMargin === null
                      ? "NO DATA"
                      : num(config.minFreeMargin) !== null &&
                          overview.freeMargin < (num(config.minFreeMargin) as number)
                        ? "BREACHED"
                        : "OK"
                  }
                />
                <Indicator
                  label="Daily loss budget remaining"
                  value={money(overview.dailyLossRemaining, ccy)}
                  limit={
                    config.maxDailyLossAmount !== null
                      ? money(num(config.maxDailyLossAmount), ccy)
                      : "percent-based"
                  }
                  status={
                    overview.dailyLossRemaining === null
                      ? "NO LIMIT SET"
                      : overview.dailyLossRemaining <= 0
                        ? "BREACHED"
                        : "OK"
                  }
                />
              </div>
            </CardContent>
          </Card>

          {/* Open risk + positions */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Open risk by position</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="mb-2 text-sm">
                Total open risk{" "}
                <strong className="tabular-nums">{money(overview.totalOpenRisk, ccy)}</strong> (
                {pct(overview.totalOpenRiskPercent)} of equity) across {overview.openPositionCount}{" "}
                position(s).
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-1.5 pr-3">Symbol</th>
                      <th className="py-1.5 pr-3">Dir</th>
                      <th className="py-1.5 pr-3">Lots</th>
                      <th className="py-1.5 pr-3">Stop</th>
                      <th className="py-1.5 pr-3">Initial risk</th>
                      <th className="py-1.5 pr-3">Remaining risk</th>
                      <th className="py-1.5">Floating P&L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview.positions ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-3 text-muted-foreground">
                          No open positions.
                        </td>
                      </tr>
                    ) : (
                      (overview.positions ?? []).map((p) => (
                        <tr key={p.tradeId} className="border-b last:border-b-0">
                          <td className="py-1.5 pr-3">{p.symbol}</td>
                          <td className="py-1.5 pr-3">{p.direction === "LONG" ? "BUY" : "SELL"}</td>
                          <td className="py-1.5 pr-3 tabular-nums">{p.volumeLots}</td>
                          <td className="py-1.5 pr-3">
                            {p.hasStopLoss ? (
                              "set"
                            ) : (
                              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 text-xs text-amber-700 dark:text-amber-400">
                                MISSING
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 pr-3 tabular-nums">{money(p.initialRisk, ccy)}</td>
                          <td className="py-1.5 pr-3 tabular-nums">
                            {money(p.remainingRisk, ccy)}
                          </td>
                          <td className="py-1.5 tabular-nums">{money(p.unrealizedPnl, ccy)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Exposure */}
          {overview.exposure ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Currency exposure</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-xs text-muted-foreground">
                        <th className="py-1.5 pr-3">Currency</th>
                        <th className="py-1.5 pr-3">Net (native)</th>
                        <th className="py-1.5 pr-3">Gross (native)</th>
                        <th className="py-1.5 pr-3">Net ({ccy})</th>
                        <th className="py-1.5">Gross ({ccy})</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.exposure.byCurrency.map((c) => (
                        <tr key={c.currency} className="border-b last:border-b-0">
                          <td className="py-1.5 pr-3">{c.currency}</td>
                          <td className="py-1.5 pr-3 tabular-nums">
                            {c.netNative.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                          </td>
                          <td className="py-1.5 pr-3 tabular-nums">
                            {c.grossNative.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                          </td>
                          <td className="py-1.5 pr-3 tabular-nums">
                            {c.valuationAvailable ? (
                              money(c.netInAccount, ccy)
                            ) : (
                              <span className="text-xs text-muted-foreground">unavailable</span>
                            )}
                          </td>
                          <td className="py-1.5 tabular-nums">
                            {c.valuationAvailable ? (
                              money(c.grossInAccount, ccy)
                            ) : (
                              <span className="text-xs text-muted-foreground">unavailable</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-muted-foreground">
                  Direction split (base units): LONG{" "}
                  {overview.exposure.byDirection.LONG.toLocaleString("en-US", {
                    maximumFractionDigits: 0,
                  })}{" "}
                  · SHORT{" "}
                  {overview.exposure.byDirection.SHORT.toLocaleString("en-US", {
                    maximumFractionDigits: 0,
                  })}{" "}
                  · Total gross{" "}
                  {overview.exposure.totalGrossInAccount !== null
                    ? money(overview.exposure.totalGrossInAccount, ccy)
                    : "unavailable (missing conversion for some currency)"}
                </p>
                {overview.exposure.concentration.currency ? (
                  <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
                    Concentration: {overview.exposure.concentration.currency} net exposure is{" "}
                    {pct(overview.exposure.concentration.sharePercent)} of total gross exposure
                    (limit {pct(num(config.maxNetCurrencyExposurePercent))}).
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {/* Risk events */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent risk events</CardTitle>
            </CardHeader>
            <CardContent>
              {events.length === 0 ? (
                <p className="text-sm text-muted-foreground">No risk events recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-xs text-muted-foreground">
                        <th className="py-1.5 pr-3">When</th>
                        <th className="py-1.5 pr-3">Category</th>
                        <th className="py-1.5 pr-3">Rule</th>
                        <th className="py-1.5 pr-3">Severity</th>
                        <th className="py-1.5">Decision</th>
                      </tr>
                    </thead>
                    <tbody>
                      {events.map((e) => (
                        <tr key={e.id} className="border-b last:border-b-0">
                          <td className="py-1.5 pr-3 tabular-nums">
                            {new Date(e.createdAt).toLocaleString("en-GB", {
                              timeZone: "UTC",
                              hour12: false,
                            })}{" "}
                            UTC
                          </td>
                          <td className="py-1.5 pr-3">{e.category}</td>
                          <td className="py-1.5 pr-3">{e.ruleCode}</td>
                          <td className="py-1.5 pr-3">{e.severity}</td>
                          <td className="py-1.5">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-xs ${e.decision === "BLOCK" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"}`}
                            >
                              {e.decision === "BLOCK"
                                ? "BLOCKED"
                                : e.decision === "ALLOW_WITH_WARNING"
                                  ? "WARNED"
                                  : e.decision}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {/* Configuration editor */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Risk configuration</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Blank = rule disabled. Values apply to the selected account only. The shipped
            conservative starter is an EXAMPLE — adjust every threshold to your broker, market and
            risk tolerance.
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {(
              [
                [
                  "Per-trade",
                  ["maxRiskPerTradePercent", "maxFixedCashRisk", "maxLots", "minStopLossPips"],
                ],
                [
                  "Daily",
                  [
                    "maxDailyLossPercent",
                    "maxDailyLossAmount",
                    "maxTradesPerDay",
                    "maxConsecutiveLosses",
                    "dailyProfitLockPercent",
                  ],
                ],
                [
                  "Portfolio",
                  [
                    "maxTotalOpenRiskPercent",
                    "maxTotalOpenRiskAmount",
                    "maxOpenPositions",
                    "maxAggregateExposure",
                    "maxMarginUtilizationPercent",
                    "minFreeMargin",
                  ],
                ],
                [
                  "Drawdown",
                  [
                    "maxDailyDrawdownPercent",
                    "maxWeeklyDrawdownPercent",
                    "maxMonthlyDrawdownPercent",
                    "maxDrawdownPercent",
                  ],
                ],
                [
                  "Exposure & discipline",
                  [
                    "maxNetCurrencyExposurePercent",
                    "correlationThreshold",
                    "cooldownMinutes",
                    "lockoutMinutes",
                    "lossStreakRiskReductionPercent",
                  ],
                ],
              ] as [string, string[]][]
            ).map(([group, fields]) => (
              <div key={group} className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">{group}</p>
                {fields.map((f) => (
                  <div key={f} className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">{f}</Label>
                    <Input
                      className={numField}
                      inputMode="decimal"
                      value={val(f)}
                      onChange={set(f)}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={requireStopLoss}
              onChange={(e) => setRequireStopLoss(e.target.checked)}
              className="size-4"
            />
            Require a stop-loss before approving a trade
          </label>
          <div className="flex items-center gap-3">
            <Button onClick={save} disabled={saving || !selectedAccountId}>
              {saving ? "Saving…" : "Save configuration"}
            </Button>
            {message ? <span className="text-sm text-muted-foreground">{message}</span> : null}
          </div>
        </CardContent>
      </Card>

      {/* Data-quality disclosures */}
      {overview && overview.assumptions.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Assumptions & data quality</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-inside list-disc space-y-1 text-xs text-muted-foreground">
              {overview.assumptions.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
