"use client";

/**
 * Phase 11 — Backtest Results dashboard (spec §13).
 * Charts (equity curve, drawdown, monthly returns, R/P&L distributions) via
 * recharts; every undefined metric renders "n/a" (never fake 0, §12); trade
 * list with filters + CSV export (injection-safe, server-generated).
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip as RTooltip,
  ResponsiveContainer,
  BarChart,
  Bar,
  CartesianGrid,
} from "recharts";
import { getRunAction, getRunTradesAction, exportRunCsvAction } from "@/server/actions/backtesting";
import type { AnalyticsResult } from "@/lib/backtesting/analytics";
import type { BacktestConfig } from "@/lib/backtesting/types";
import type { DataQualityReport } from "@/lib/backtesting/data-quality";

interface RunData {
  ok: boolean;
  run?: {
    id: string;
    name: string;
    status: string;
    strategyKey: string;
    strategyVersion: string;
    config: BacktestConfig;
    results: AnalyticsResult | null;
    assumptions: {
      spreadAssumption: string;
      slippageAssumption: string;
      commissionFormula: string;
      swapAssumption: string;
      fillPolicy: string;
      intrabarPolicy: string;
      sizingPolicy: string;
    } | null;
    warnings: { items: { code: string; message: string }[]; truncated?: boolean } | null;
    dataQuality: (DataQualityReport & { truncated?: boolean }) | null;
    error: string | null;
    finishedAt: string | null;
    dataset: {
      name: string;
      symbol: string;
      timeframe: string;
      source: string;
      qualityReport: DataQualityReport | null;
    };
  };
  equityCurve?: { time: string; equity: number; balance: number; drawdownPercent: number }[];
  message?: string;
}

interface TradeRow {
  id: string;
  seq: number;
  ticket: string;
  direction: string;
  volumeLots: number;
  entryTime: string;
  entryPrice: number;
  exitTime: string | null;
  exitPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number;
  commission: number;
  swap: number;
  spreadCost: number;
  slippageCost: number;
  rMultiple: number | null;
  status: string;
  entryReason: string;
  exitReason: string | null;
  partialExits: number;
  durationMs: number | null;
  setupTag: string | null;
}

const fmt = (v: number | null | undefined, suffix = ""): string =>
  v == null ? "n/a" : `${v.toLocaleString()}${suffix}`;
const money = (v: number | null | undefined): string => (v == null ? "n/a" : v.toFixed(2));

export function BacktestResultsClient() {
  const params = useParams<{ runId: string }>();
  const runId = params?.runId;
  const [data, setData] = useState<RunData | null>(null);
  const [trades, setTrades] = useState<TradeRow[]>([]);
  const [tradeTotal, setTradeTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<{
    outcome: string;
    direction: string;
    sortBy: string;
    sortDir: string;
  }>({ outcome: "", direction: "", sortBy: "seq", sortDir: "asc" });
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const loadRun = useCallback(async () => {
    if (!runId) return;
    const res = await getRunAction(runId);
    setData(res as RunData);
  }, [runId]);

  const loadTrades = useCallback(async () => {
    if (!runId) return;
    const res = await getRunTradesAction({
      runId,
      page,
      outcome: (filters.outcome || undefined) as never,
      direction: (filters.direction || undefined) as never,
      sortBy: filters.sortBy as never,
      sortDir: filters.sortDir as never,
    });
    if (res.ok) {
      setTrades(res.trades as unknown as TradeRow[]);
      setTradeTotal(res.total);
    }
  }, [runId, page, filters]);

  useEffect(() => {
    void loadRun();
  }, [loadRun]);
  useEffect(() => {
    void loadTrades();
  }, [loadTrades]);

  const exportCsv = () =>
    startTransition(async () => {
      const res = await exportRunCsvAction(runId);
      if (res.ok) {
        const blob = new Blob([res.csv], { type: "text/csv" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename;
        a.click();
        URL.revokeObjectURL(url);
        setMessage("Trades exported (CSV cells are injection-escaped).");
      } else setMessage(res.message);
    });

  if (!data?.ok || !data.run) {
    return <div className="p-6 text-sm">{data?.message ?? "Loading run…"}</div>;
  }
  const r = data.run;
  const m = r.results?.core;
  const equity = data.equityCurve ?? [];
  const monthly = r.results?.monthlyReturns ?? [];

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">{r.name}</h1>
        <span
          className={`rounded border px-2 py-0.5 text-xs ${r.status === "COMPLETED" ? "border-emerald-600/40 bg-emerald-600/10 text-emerald-700" : "border-border bg-muted"}`}
        >
          {r.status}
        </span>
        <span className="text-xs text-muted-foreground">
          {r.strategyKey} v{r.strategyVersion} · {r.dataset.symbol} {r.dataset.timeframe} ·{" "}
          {r.config.market.startDate.slice(0, 10)} → {r.config.market.endDate.slice(0, 10)}
        </span>
        <nav className="ml-auto flex gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-backtesting/history">
            ← History
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/compare">
            Compare
          </Link>
        </nav>
      </div>
      {r.error && (
        <div className="rounded-md border border-red-600/40 bg-red-600/10 px-3 py-2 text-sm text-red-700">
          {r.error}
        </div>
      )}
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      {r.results?.sampleSizeWarning && (
        <div className="rounded-md border border-amber-600/40 bg-amber-600/10 px-3 py-2 text-sm text-amber-700">
          {r.results.sampleSizeWarning}
        </div>
      )}
      {r.warnings?.truncated && (
        <div className="rounded-md border border-amber-600/40 bg-amber-600/10 px-3 py-2 text-sm text-amber-700">
          Run truncated at the candle cap — the simulated window is shorter than requested.
        </div>
      )}
      {r.results?.diagnostics.haltedReason && (
        <div className="rounded-md border border-red-600/40 bg-red-600/10 px-3 py-2 text-sm text-red-700">
          Simulation halted: {r.results.diagnostics.haltedReason}
        </div>
      )}

      {/* Summary */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Summary</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm md:grid-cols-4 lg:grid-cols-6">
          <Metric
            label="Net profit"
            value={money(m?.netProfit)}
            tone={(m?.netProfit ?? 0) < 0 ? "bad" : "good"}
          />
          <Metric
            label="Return"
            value={fmt(m?.returnOnInitialCapitalPercent, "%")}
            tone={(m?.returnOnInitialCapitalPercent ?? 0) < 0 ? "bad" : "good"}
          />
          <Metric label="Win rate" value={fmt(m?.winRatePercent, "%")} />
          <Metric
            label="Profit factor"
            value={m?.profitFactor == null ? "n/a" : String(m.profitFactor)}
          />
          <Metric label="Expectancy" value={money(m?.expectancy)} />
          <Metric label="Avg R" value={m?.averageR == null ? "n/a" : String(m.averageR)} />
          <Metric
            label="Max DD"
            value={fmt(m?.maxDrawdownPercent, "%")}
            tone={(m?.maxDrawdownPercent ?? 0) > 20 ? "bad" : undefined}
          />
          <Metric label="Total trades" value={fmt(m?.closedTrades)} />
          <Metric label="Sharpe" value={m?.sharpeRatio == null ? "n/a" : String(m.sharpeRatio)} />
          <Metric
            label="Sortino"
            value={m?.sortinoRatio == null ? "n/a" : String(m.sortinoRatio)}
          />
          <Metric
            label="Recovery factor"
            value={m?.recoveryFactor == null ? "n/a" : String(m.recoveryFactor)}
          />
          <Metric label="Costs (total)" value={money(r.results?.costSummary.total)} tone="bad" />
        </CardContent>
      </Card>

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-base">Equity & balance</CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={equity.map((p) => ({ ...p, t: p.time.slice(0, 10) }))}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                <XAxis dataKey="t" tick={{ fontSize: 10 }} minTickGap={40} />
                <YAxis domain={["auto", "auto"]} tick={{ fontSize: 10 }} width={60} />
                <RTooltip formatter={(v: number) => v.toFixed(2)} />
                <Line
                  type="monotone"
                  dataKey="equity"
                  stroke="#16a34a"
                  dot={false}
                  strokeWidth={2}
                />
                <Line
                  type="monotone"
                  dataKey="balance"
                  stroke="#2563eb"
                  dot={false}
                  strokeWidth={1}
                />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-base">Drawdown (%)</CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={equity.map((p) => ({ t: p.time.slice(0, 10), dd: p.drawdownPercent }))}
              >
                <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                <XAxis dataKey="t" tick={{ fontSize: 10 }} minTickGap={40} />
                <YAxis reversed tick={{ fontSize: 10 }} width={40} />
                <RTooltip formatter={(v: number) => `${v.toFixed(2)}%`} />
                <Line type="monotone" dataKey="dd" stroke="#dc2626" dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-base">Monthly returns (%)</CardTitle>
          </CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={monthly.map((x) => ({ month: x.month.slice(2), ret: x.returnPercent }))}
              >
                <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 10 }} width={40} />
                <RTooltip formatter={(v: number) => `${v}%`} />
                <Bar
                  dataKey="ret"
                  fill={
                    monthly.length && monthly.every((x) => x.returnPercent >= 0)
                      ? "#16a34a"
                      : "#64748b"
                  }
                />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-base">R-multiple distribution</CardTitle>
          </CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={r.results?.rDistribution ?? []}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                <XAxis dataKey="bucket" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 10 }} width={40} allowDecimals={false} />
                <RTooltip />
                <Bar dataKey="count" fill="#2563eb" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Assumptions & costs */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Execution analysis</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            <p>
              <b>Costs:</b> commission {money(r.results?.costSummary.commission)} · swap{" "}
              {money(r.results?.costSummary.swap)} · spread {money(r.results?.costSummary.spread)} ·
              slippage {money(r.results?.costSummary.slippage)}
            </p>
            {r.assumptions && (
              <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                <li>Spread: {r.assumptions.spreadAssumption}</li>
                <li>Slippage: {r.assumptions.slippageAssumption}</li>
                <li>Commission: {r.assumptions.commissionFormula}</li>
                <li>Swap: {r.assumptions.swapAssumption}</li>
                <li>Fills: {r.assumptions.fillPolicy}</li>
                <li>
                  Intrabar: {r.assumptions.intrabarPolicy} (
                  {r.results?.diagnostics.ambiguousSlTpCount ?? 0} ambiguous candle(s) in this run)
                </li>
                <li>Sizing: {r.assumptions.sizingPolicy}</li>
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Strategy diagnostics</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            <p>Skipped opportunities: {r.results?.diagnostics.skippedTrades ?? 0}</p>
            <ul className="list-disc pl-4 text-muted-foreground">
              {(r.results?.diagnostics.skipsByReason ?? []).map((s) => (
                <li key={s.reason}>
                  {s.reason}: {s.count}
                </li>
              ))}
            </ul>
            {r.warnings?.items && r.warnings.items.length > 0 && (
              <details>
                <summary className="cursor-pointer">
                  Simulation warnings ({r.warnings.items.length})
                </summary>
                <ul className="list-disc pl-4 text-muted-foreground">
                  {r.warnings.items.slice(0, 10).map((w, i) => (
                    <li key={i}>{w.message}</li>
                  ))}
                </ul>
              </details>
            )}
            <Breakdown title="By direction" buckets={r.results?.breakdowns.direction ?? []} />
            <Breakdown title="By session (UTC)" buckets={r.results?.breakdowns.session ?? []} />
            <Breakdown title="By weekday" buckets={r.results?.breakdowns.dayOfWeek ?? []} />
            <Breakdown title="By setup" buckets={r.results?.breakdowns.setup ?? []} />
          </CardContent>
        </Card>
      </div>

      {/* Trades */}
      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between">
          <CardTitle className="text-base">Trades ({tradeTotal})</CardTitle>
          <div className="flex items-center gap-2 text-xs">
            <select
              aria-label="Outcome filter"
              className="rounded border border-input bg-transparent px-1"
              value={filters.outcome}
              onChange={(e) => {
                setFilters({ ...filters, outcome: e.target.value });
                setPage(1);
              }}
            >
              <option value="">all</option>
              <option value="WIN">winners</option>
              <option value="LOSS">losers</option>
              <option value="BE">break-even</option>
            </select>
            <select
              aria-label="Direction filter"
              className="rounded border border-input bg-transparent px-1"
              value={filters.direction}
              onChange={(e) => {
                setFilters({ ...filters, direction: e.target.value });
                setPage(1);
              }}
            >
              <option value="">both</option>
              <option value="LONG">long</option>
              <option value="SHORT">short</option>
            </select>
            <select
              aria-label="Sort"
              className="rounded border border-input bg-transparent px-1"
              value={`${filters.sortBy}:${filters.sortDir}`}
              onChange={(e) => {
                const [k, d] = e.target.value.split(":");
                setFilters({ ...filters, sortBy: k, sortDir: d });
              }}
            >
              <option value="seq:asc"># ↑</option>
              <option value="profit:desc">P&L ↓</option>
              <option value="rMultiple:desc">R ↓</option>
              <option value="durationMs:desc">duration ↓</option>
            </select>
            <Button size="sm" variant="outline" onClick={exportCsv} disabled={pending}>
              Export CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border border-border/60">
            <table className="w-full min-w-220 text-xs">
              <thead className="bg-muted/50 text-left">
                <tr>
                  <th className="px-2 py-1">#</th>
                  <th>Dir</th>
                  <th>Lots</th>
                  <th>Entry</th>
                  <th>Exit</th>
                  <th>P&L</th>
                  <th>R</th>
                  <th>Costs</th>
                  <th>Reason (entry → exit)</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((t) => (
                  <tr key={t.id} className="border-t border-border/40">
                    <td className="px-2 py-1">{t.seq}</td>
                    <td>{t.direction}</td>
                    <td>{t.volumeLots}</td>
                    <td>
                      {t.entryPrice}{" "}
                      <span className="text-muted-foreground">{t.entryTime.slice(0, 10)}</span>
                    </td>
                    <td>
                      {t.exitPrice ?? "—"}{" "}
                      <span className="text-muted-foreground">
                        {t.exitTime?.slice(0, 10) ?? ""}
                      </span>
                    </td>
                    <td
                      className={
                        t.profit < 0 ? "text-red-700" : t.profit > 0 ? "text-emerald-700" : ""
                      }
                    >
                      {t.profit.toFixed(2)}
                    </td>
                    <td>{t.rMultiple == null ? "n/a" : `${t.rMultiple}R`}</td>
                    <td className="text-muted-foreground">
                      {(t.commission + t.swap + t.spreadCost + t.slippageCost).toFixed(2)}
                    </td>
                    <td
                      className="max-w-80 truncate text-muted-foreground"
                      title={`${t.entryReason} → ${t.exitReason ?? ""}`}
                    >
                      {t.entryReason} → {t.exitReason ?? "open"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs">
            <Button
              size="sm"
              variant="ghost"
              disabled={page <= 1 || pending}
              onClick={() => setPage(page - 1)}
            >
              ← Prev
            </Button>
            <span>
              page {page} / {Math.max(1, Math.ceil(tradeTotal / 25))}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={page >= Math.ceil(tradeTotal / 25) || pending}
              onClick={() => setPage(page + 1)}
            >
              Next →
            </Button>
          </div>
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

function Breakdown({
  title,
  buckets,
}: {
  title: string;
  buckets: { key: string; trades: number; netProfit: number; winRatePercent: number | null }[];
}) {
  if (buckets.length === 0) return null;
  return (
    <div>
      <p className="mt-1 font-semibold">{title}</p>
      <ul className="list-disc pl-4 text-muted-foreground">
        {buckets.slice(0, 6).map((b) => (
          <li key={b.key}>
            {b.key}: {b.trades} trades, net {b.netProfit.toFixed(2)}, win{" "}
            {b.winRatePercent == null ? "n/a" : `${b.winRatePercent}%`}
          </li>
        ))}
      </ul>
    </div>
  );
}
