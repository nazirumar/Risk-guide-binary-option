"use client";

/**
 * Phase 5 — Forex analytics dashboard client (§13/§14).
 * Every number carries its sample size; low-sample rows are flagged
 * (n < 5) instead of being presented as verdicts. Insights shown only when
 * the data supports them; otherwise the reason is stated.
 */
import {
  AreaChart,
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type BreakdownRowT = {
  key: string;
  label: string;
  sampleSize: number;
  wins: number;
  losses: number;
  winRate: number | null;
  netPnl: number;
  avgR: number | null;
  expectancy: number | null;
  profitFactor: number | null;
  avgHoldingMinutes: number | null;
  lowSample: boolean;
};

type Bundle = {
  metrics: {
    sampleSize: number;
    openPositions: number;
    wins: number;
    losses: number;
    breakEven: number;
    winRate: number | null;
    grossProfit: number;
    grossLoss: number;
    netProfit: number;
    avgWin: number | null;
    avgLoss: number | null;
    largestWin: number | null;
    largestLoss: number | null;
    profitFactor: number | null;
    profitFactorInfinite: boolean;
    expectancyPerTrade: number | null;
    averageR: number | null;
    totalR: number | null;
    maxDrawdown: number | null;
    maxDrawdownPercent: number | null;
    recoveryFactor: number | null;
    avgRiskPct: number | null;
    avgHoldingMinutes: number | null;
    longestWinStreak: number;
    longestLossStreak: number;
    tradesPerActiveDay: number | null;
    notes: string[];
  };
  bySymbol: BreakdownRowT[];
  byDirection: BreakdownRowT[];
  byStrategy: BreakdownRowT[];
  bySetupType: BreakdownRowT[];
  byTimeframe: BreakdownRowT[];
  bySession: BreakdownRowT[];
  byWeekday: BreakdownRowT[];
  byMonth: BreakdownRowT[];
  byHolding: BreakdownRowT[];
  byRisk: BreakdownRowT[];
  byRR: BreakdownRowT[];
  byQuality: BreakdownRowT[];
  equity: {
    points: { balance: number; cumulativePnl: number; at: string; tradeId: string }[];
    peakBalance: number;
    currentBalance: number;
    maxDrawdown: number;
    maxDrawdownPercent: number | null;
    currentDrawdown: number;
    dailyPnl: { day: string; pnl: number; trades: number }[];
    equityIsRealizedOnly: boolean;
    notes: string[];
  };
  sessionsDetailed: {
    session: string;
    label: string;
    trades: number;
    wins: number;
    losses: number;
    winRate: number | null;
    netPnl: number;
    avgR: number | null;
    expectancy: number | null;
    avgHoldingMinutes: number | null;
    lowSample: boolean;
  }[];
  quality: {
    avgScore: number | null;
    avgSetupQuality: number | null;
    avgExecutionQuality: number | null;
    avgDiscipline: number | null;
    planAdherenceRate: number | null;
    violationCounts: Record<string, number>;
    qualityVsOutcome: {
      highQualityWinners: number;
      highQualityLosers: number;
      lowQualityWinners: number;
      lowQualityLosers: number;
    };
    recurringPatterns: { violation: string; count: number; netPnlWhenPresent: number | null }[];
    notes: string[];
  };
  insights: {
    insights: { kind: string; title: string; detail: string; sampleSize: number }[];
    notes: string[];
  };
  currency: string;
  assumptions: string[];
};

type Portfolio = {
  portfolio: {
    targetCurrency: string;
    accounts: {
      accountId: string;
      accountName: string;
      currency: string;
      sampleSize: number;
      netPnl: number;
      winRate: number | null;
      maxDrawdown: number | null;
      netPnlInTarget: number | null;
      conversionUnavailable?: string;
    }[];
    combined: {
      netPnl: number | null;
      grossProfit: number | null;
      grossLoss: number | null;
      tradeCount: number | null;
      totalLots: number | null;
    };
    nativeBuckets: { currency: string; netPnl: number; accounts: string[] }[];
    notes: string[];
  };
  binaryIsolationNote: string;
};

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
      {sub ? <p className="text-[11px] text-muted-foreground">{sub}</p> : null}
    </div>
  );
}

function BreakdownTable({
  rows,
  currency,
  title,
}: {
  rows: BreakdownRowT[];
  currency: string;
  title: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div
          className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
          role="region"
          aria-label="Scrollable analytics table"
          tabIndex={0}
        >
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-1 pr-2">Group</th>
                <th className="py-1 pr-2">n</th>
                <th className="py-1 pr-2">W/L</th>
                <th className="py-1 pr-2">Win %</th>
                <th className="py-1 pr-2">Net P&L</th>
                <th className="py-1 pr-2">Avg R</th>
                <th className="py-1 pr-2">PF</th>
                <th className="py-1">Avg hold</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-2 text-muted-foreground">
                    No closed trades in this dimension yet.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr
                    key={r.key}
                    className={`border-b last:border-b-0 ${r.lowSample ? "opacity-70" : ""}`}
                  >
                    <td className="py-1 pr-2 font-medium">
                      {r.label}
                      {r.lowSample ? (
                        <span className="ml-1 rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[9px] text-amber-700 dark:text-amber-400">
                          LOW n
                        </span>
                      ) : null}
                    </td>
                    <td className="py-1 pr-2 tabular-nums">{r.sampleSize}</td>
                    <td className="py-1 pr-2 tabular-nums">
                      {r.wins}/{r.losses}
                    </td>
                    <td className="py-1 pr-2 tabular-nums">{r.winRate?.toFixed(1) ?? "—"}%</td>
                    <td
                      className={`py-1 pr-2 tabular-nums ${r.netPnl > 0 ? "text-emerald-600 dark:text-emerald-400" : r.netPnl < 0 ? "text-destructive" : ""}`}
                    >
                      {r.netPnl.toFixed(2)} {currency}
                    </td>
                    <td className="py-1 pr-2 tabular-nums">{r.avgR?.toFixed(2) ?? "—"}</td>
                    <td className="py-1 pr-2 tabular-nums">
                      {r.profitFactor?.toFixed(2) ?? (r.netPnl > 0 ? "∞" : "—")}
                    </td>
                    <td className="py-1 tabular-nums">
                      {r.avgHoldingMinutes ? `${Math.round(r.avgHoldingMinutes)}m` : "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

export function ForexAnalyticsClient({
  accounts,
  selectedAccountId,
  bundle,
  portfolio,
}: {
  accounts: { id: string; name: string; currency: string }[];
  selectedAccountId: string | null;
  bundle: Bundle | null;
  portfolio: Portfolio | null;
}) {
  if (!bundle) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          {accounts.length === 0
            ? "Create a FOREX-market account to see analytics."
            : "No analytics for this account yet."}
        </CardContent>
      </Card>
    );
  }
  const m = bundle.metrics;
  const ccy = bundle.currency;
  const equityData = bundle.equity.points.map((p) => ({
    label: new Date(p.at).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    balance: p.balance,
    cum: p.cumulativePnl,
  }));
  const dailyData = bundle.equity.dailyPnl.map((d) => ({ label: d.day.slice(5), pnl: d.pnl }));
  const monthlyData = bundle.byMonth.map((r) => ({
    label: r.label,
    pnl: r.netPnl,
    n: r.sampleSize,
  }));
  const winLossData = [
    { name: "Wins", value: m.wins, fill: "#10b981" },
    { name: "Losses", value: m.losses, fill: "#ef4444" },
    { name: "Break-even", value: m.breakEven, fill: "#94a3b8" },
  ].filter((d) => d.value > 0);

  return (
    <div className="space-y-6">
      {/* Account selector */}
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={selectedAccountId ?? ""}
          onChange={(e) =>
            (window.location.href = `/app/forex-analytics?account=${e.target.value}`)
          }
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {a.currency}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          {m.sampleSize} closed · {m.openPositions} open · currency {ccy}
        </span>
      </div>

      {/* Overview */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        <Stat label="Net P&L" value={`${m.netProfit.toFixed(2)} ${ccy}`} />
        <Stat
          label="Win rate"
          value={m.winRate !== null ? `${m.winRate.toFixed(1)}%` : "—"}
          sub={`${m.wins}W/${m.losses}L${m.breakEven ? `/${m.breakEven}BE` : ""}`}
        />
        <Stat
          label="Profit factor"
          value={
            m.profitFactor !== null ? m.profitFactor.toFixed(2) : m.profitFactorInfinite ? "∞" : "—"
          }
        />
        <Stat
          label="Expectancy"
          value={m.expectancyPerTrade !== null ? `${m.expectancyPerTrade.toFixed(2)} ${ccy}` : "—"}
        />
        <Stat
          label="Total trades"
          value={String(m.sampleSize)}
          sub={`${m.tradesPerActiveDay?.toFixed(1) ?? "—"}/active day`}
        />
        <Stat
          label="Average R"
          value={m.averageR !== null ? m.averageR.toFixed(2) : "—"}
          sub={m.totalR !== null ? `Σ ${m.totalR.toFixed(1)}R` : undefined}
        />
        <Stat
          label="Max drawdown"
          value={`${m.maxDrawdown?.toFixed(2) ?? "—"} ${ccy}`}
          sub={m.maxDrawdownPercent !== null ? `${m.maxDrawdownPercent.toFixed(1)}%` : undefined}
        />
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Equity curve (closed trades only)</CardTitle>
          </CardHeader>
          <CardContent>
            {equityData.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No closed trades yet.
              </p>
            ) : (
              <ResponsiveContainer width="100%" height={220}>
                <AreaChart data={equityData} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} width={54} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--popover)",
                      border: "1px solid var(--border)",
                      fontSize: 12,
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="balance"
                    stroke="#3b82f6"
                    fill="#3b82f6"
                    fillOpacity={0.15}
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
            <p className="mt-1 text-[11px] text-muted-foreground">
              Peak {bundle.equity.peakBalance.toFixed(2)} · current{" "}
              {bundle.equity.currentBalance.toFixed(2)} · drawdown{" "}
              {bundle.equity.currentDrawdown.toFixed(2)} {ccy}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Daily P&L (account timezone)</CardTitle>
          </CardHeader>
          <CardContent>
            {dailyData.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No closed trades yet.
              </p>
            ) : (
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={dailyData} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} width={54} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--popover)",
                      border: "1px solid var(--border)",
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="pnl" radius={[3, 3, 0, 0]}>
                    {dailyData.map((d, i) => (
                      <Cell key={i} fill={d.pnl >= 0 ? "#10b981" : "#ef4444"} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Monthly performance (n per month)</CardTitle>
          </CardHeader>
          <CardContent>
            {monthlyData.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No closed trades yet.
              </p>
            ) : (
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={monthlyData} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} width={54} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--popover)",
                      border: "1px solid var(--border)",
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="pnl" radius={[3, 3, 0, 0]}>
                    {monthlyData.map((d, i) => (
                      <Cell key={i} fill={d.pnl >= 0 ? "#10b981" : "#ef4444"} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Win / loss distribution</CardTitle>
          </CardHeader>
          <CardContent>
            {winLossData.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No closed trades yet.
              </p>
            ) : (
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={winLossData} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <YAxis
                    tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                    width={40}
                    allowDecimals={false}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--popover)",
                      border: "1px solid var(--border)",
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="value" radius={[3, 3, 0, 0]}>
                    {winLossData.map((d, i) => (
                      <Cell key={i} fill={d.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
            <p className="mt-1 text-[11px] text-muted-foreground">
              Largest win {m.largestWin?.toFixed(2) ?? "—"} · largest loss{" "}
              {m.largestLoss?.toFixed(2) ?? "—"} · streaks {m.longestWinStreak}W /{" "}
              {m.longestLossStreak}L
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Insights */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Insights (from your data only)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {bundle.insights.insights.length === 0 && bundle.insights.notes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No insights yet — record and close some trades.
            </p>
          ) : null}
          {bundle.insights.insights.map((i) => (
            <div key={i.kind + i.title} className="rounded-md border p-3 text-sm">
              <p className="font-medium">{i.title}</p>
              <p className="text-xs text-muted-foreground">
                {i.detail} (n={i.sampleSize})
              </p>
            </div>
          ))}
          {bundle.insights.notes.map((n, i) => (
            <p key={i} className="text-xs text-muted-foreground">
              • {n}
            </p>
          ))}
        </CardContent>
      </Card>

      {/* Breakdowns */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <BreakdownTable rows={bundle.byStrategy} currency={ccy} title="By strategy" />
        <BreakdownTable rows={bundle.bySymbol} currency={ccy} title="By currency pair" />
        <BreakdownTable rows={bundle.bySession} currency={ccy} title="By session (DST-aware)" />
        <BreakdownTable rows={bundle.byDirection} currency={ccy} title="BUY vs SELL" />
        <BreakdownTable rows={bundle.bySetupType} currency={ccy} title="By setup type" />
        <BreakdownTable rows={bundle.byTimeframe} currency={ccy} title="By timeframe" />
        <BreakdownTable rows={bundle.byHolding} currency={ccy} title="By holding time" />
        <BreakdownTable rows={bundle.byRisk} currency={ccy} title="By risk %" />
        <BreakdownTable rows={bundle.byRR} currency={ccy} title="By planned R:R" />
        <BreakdownTable rows={bundle.byQuality} currency={ccy} title="By trade quality bucket" />
      </div>

      {/* Sessions detailed */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Session analytics (London/NY boundaries follow DST)
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div
            className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
            role="region"
            aria-label="Scrollable analytics table"
            tabIndex={0}
          >
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-1 pr-2">Session</th>
                  <th className="py-1 pr-2">n</th>
                  <th className="py-1 pr-2">Win %</th>
                  <th className="py-1 pr-2">Net P&L</th>
                  <th className="py-1 pr-2">Avg R</th>
                  <th className="py-1 pr-2">Expectancy</th>
                  <th className="py-1">Avg hold</th>
                </tr>
              </thead>
              <tbody>
                {bundle.sessionsDetailed.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-2 text-muted-foreground">
                      No closed trades yet.
                    </td>
                  </tr>
                ) : (
                  bundle.sessionsDetailed.map((s) => (
                    <tr key={s.session} className="border-b last:border-b-0">
                      <td className="py-1 pr-2 font-medium">
                        {s.label}
                        {s.lowSample ? " (LOW n)" : ""}
                      </td>
                      <td className="py-1 pr-2 tabular-nums">{s.trades}</td>
                      <td className="py-1 pr-2 tabular-nums">{s.winRate?.toFixed(1) ?? "—"}%</td>
                      <td className="py-1 pr-2 tabular-nums">
                        {s.netPnl.toFixed(2)} {ccy}
                      </td>
                      <td className="py-1 pr-2 tabular-nums">{s.avgR?.toFixed(2) ?? "—"}</td>
                      <td className="py-1 pr-2 tabular-nums">{s.expectancy?.toFixed(2) ?? "—"}</td>
                      <td className="py-1 tabular-nums">
                        {s.avgHoldingMinutes ? `${Math.round(s.avgHoldingMinutes)}m` : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Quality vs outcome */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Trade quality vs financial outcome (separate axes)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat
              label="Avg quality score"
              value={bundle.quality.avgScore !== null ? bundle.quality.avgScore.toFixed(0) : "—"}
            />
            <Stat
              label="Avg setup / execution"
              value={`${bundle.quality.avgSetupQuality?.toFixed(1) ?? "—"} / ${bundle.quality.avgExecutionQuality?.toFixed(1) ?? "—"}`}
            />
            <Stat
              label="Avg discipline"
              value={
                bundle.quality.avgDiscipline !== null
                  ? bundle.quality.avgDiscipline.toFixed(0)
                  : "—"
              }
            />
            <Stat
              label="Plan adherence"
              value={
                bundle.quality.planAdherenceRate !== null
                  ? `${bundle.quality.planAdherenceRate.toFixed(0)}%`
                  : "—"
              }
            />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
            <p className="rounded border p-2">
              High-quality winners:{" "}
              <strong>{bundle.quality.qualityVsOutcome.highQualityWinners}</strong>
            </p>
            <p className="rounded border p-2">
              High-quality losers:{" "}
              <strong>{bundle.quality.qualityVsOutcome.highQualityLosers}</strong>
            </p>
            <p className="rounded border p-2">
              Low-quality winners:{" "}
              <strong>{bundle.quality.qualityVsOutcome.lowQualityWinners}</strong>
            </p>
            <p className="rounded border p-2">
              Low-quality losers:{" "}
              <strong>{bundle.quality.qualityVsOutcome.lowQualityLosers}</strong>
            </p>
          </div>
          {Object.keys(bundle.quality.violationCounts).length > 0 ? (
            <p className="text-xs text-muted-foreground">
              Rule violations:{" "}
              {Object.entries(bundle.quality.violationCounts)
                .map(([k, v]) => `${k}×${v}`)
                .join(", ")}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {/* Portfolio */}
      {portfolio ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Portfolio (all forex accounts, {portfolio.portfolio.targetCurrency})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div
              className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
              role="region"
              aria-label="Scrollable analytics table"
              tabIndex={0}
            >
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-1 pr-2">Account</th>
                    <th className="py-1 pr-2">Currency</th>
                    <th className="py-1 pr-2">n</th>
                    <th className="py-1 pr-2">Net (native)</th>
                    <th className="py-1 pr-2">Net (target)</th>
                    <th className="py-1">Win %</th>
                  </tr>
                </thead>
                <tbody>
                  {portfolio.portfolio.accounts.map((a) => (
                    <tr key={a.accountId} className="border-b last:border-b-0">
                      <td className="py-1 pr-2 font-medium">{a.accountName}</td>
                      <td className="py-1 pr-2">{a.currency}</td>
                      <td className="py-1 pr-2 tabular-nums">{a.sampleSize}</td>
                      <td className="py-1 pr-2 tabular-nums">{a.netPnl.toFixed(2)}</td>
                      <td className="py-1 pr-2 tabular-nums">
                        {a.netPnlInTarget !== null ? (
                          a.netPnlInTarget.toFixed(2)
                        ) : (
                          <span className="text-muted-foreground">unavailable</span>
                        )}
                      </td>
                      <td className="py-1 tabular-nums">{a.winRate?.toFixed(1) ?? "—"}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm">
              Combined (converted accounts only):{" "}
              <strong className="tabular-nums">
                {portfolio.portfolio.combined.netPnl?.toFixed(2) ?? "—"}{" "}
                {portfolio.portfolio.targetCurrency}
              </strong>
              {portfolio.portfolio.nativeBuckets.length > 0 ? (
                <span className="text-xs text-muted-foreground">
                  {" "}
                  · native buckets kept separate:{" "}
                  {portfolio.portfolio.nativeBuckets
                    .map((b) => `${b.currency} ${b.netPnl.toFixed(2)} (${b.accounts.join(", ")})`)
                    .join("; ")}
                </span>
              ) : null}
            </p>
            {portfolio.portfolio.notes.map((n, i) => (
              <p key={i} className="text-xs text-muted-foreground">
                • {n}
              </p>
            ))}
            <p className="text-xs text-muted-foreground">🔒 {portfolio.binaryIsolationNote}</p>
          </CardContent>
        </Card>
      ) : null}

      {/* Assumptions */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Assumptions & data quality</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="list-inside list-disc space-y-1 text-xs text-muted-foreground">
            {bundle.assumptions.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
