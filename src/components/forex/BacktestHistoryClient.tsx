"use client";

/**
 * Phase 11 — Backtest history & comparison lab (spec §15/§17).
 * History: view/rename/archive/delete/export/rerun (config duplicated to the
 * builder). Comparison: multi-run matrix with FAIRNESS warnings (§15) — no
 * single metric crowns a winner.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  archiveRunAction,
  compareRunsAction,
  deleteRunAction,
  exportRunCsvAction,
  listRunsAction,
  renameRunAction,
} from "@/server/actions/backtesting";

interface RunRow {
  id: string;
  name: string;
  strategyKey: string;
  strategyVersion: string;
  status: string;
  datasetName: string;
  symbol: string;
  timeframe: string;
  netProfit: number | null;
  returnPercent: number | null;
  totalTrades: number | null;
  maxDrawdownPercent: number | null;
  createdAt: string;
}
interface CompareRow {
  id: string;
  name: string;
  strategyKey: string;
  netProfit: number | null;
  returnPercent: number | null;
  profitFactor: number | null;
  winRatePercent: number | null;
  expectancy: number | null;
  maxDrawdownPercent: number | null;
  averageR: number | null;
  totalTrades: number | null;
  costImpact: number | null;
  losingStreaks: number | null;
}

export function BacktestHistoryClient({ mode }: { mode: "history" | "compare" }) {
  const router = useRouter();
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [comparison, setComparison] = useState<{
    runs: CompareRow[];
    warnings: string[];
    note: string;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const load = useCallback(async () => {
    const res = await listRunsAction();
    if (res.ok) setRuns(res.runs as RunRow[]);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (id: string) => {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(0, 6)));
  };

  const runCompare = () =>
    startTransition(async () => {
      const res = await compareRunsAction(selected);
      setComparison(res.ok ? { runs: res.runs, warnings: res.warnings, note: res.note } : null);
      if (!res.ok) setMessage(res.message);
    });

  const rename = (id: string, current: string) => {
    const name = window.prompt("New run name", current);
    if (!name) return;
    startTransition(async () => {
      const res = await renameRunAction({ runId: id, name });
      setMessage(res.message);
      void load();
    });
  };

  const remove = (id: string) => {
    if (!window.confirm("Delete this run (trades + equity curve are removed)?")) return;
    startTransition(async () => {
      const res = await deleteRunAction(id);
      setMessage(res.message);
      void load();
    });
  };

  const archive = (id: string, archived: boolean) =>
    startTransition(async () => {
      const res = await archiveRunAction({ runId: id, archived });
      setMessage(res.message);
      void load();
    });

  const exportCsv = (id: string) =>
    startTransition(async () => {
      const res = await exportRunCsvAction(id);
      if (res.ok) {
        const blob = new Blob([res.csv], { type: "text/csv" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename;
        a.click();
        URL.revokeObjectURL(url);
      } else setMessage(res.message);
    });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">
          {mode === "history" ? "Backtest history" : "Strategy comparison lab"}
        </h1>
        <nav className="ml-auto flex flex-wrap gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-backtesting">
            Lab
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/data">
            Data center
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/new">
            New backtest
          </Link>
          {mode === "history" && (
            <Link className="text-primary underline" href="/app/forex-backtesting/compare">
              Compare
            </Link>
          )}
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between text-base">
            <span>Runs ({runs.length})</span>
            {mode === "compare" && (
              <Button
                size="sm"
                variant="outline"
                onClick={runCompare}
                disabled={pending || selected.length < 2}
              >
                Compare {selected.length} selected (2–6)
              </Button>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {runs.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No backtest runs yet —{" "}
              <Link className="text-primary underline" href="/app/forex-backtesting/new">
                create one
              </Link>
              .
            </p>
          )}
          {runs.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-1.5 text-xs"
            >
              {mode === "compare" && (
                <input
                  aria-label={`Select ${r.name}`}
                  type="checkbox"
                  checked={selected.includes(r.id)}
                  onChange={() => toggle(r.id)}
                />
              )}
              <Link
                className="font-semibold underline"
                href={`/app/forex-backtesting/results/${r.id}`}
              >
                {r.name}
              </Link>
              <span className="text-muted-foreground">
                {r.strategyKey} v{r.strategyVersion} · {r.symbol} {r.timeframe}
              </span>
              <span className={Number(r.netProfit ?? 0) < 0 ? "text-red-700" : "text-emerald-700"}>
                {r.netProfit == null
                  ? r.status
                  : `${r.netProfit.toFixed(2)} (${r.returnPercent ?? "n/a"}%)`}
              </span>
              <span className="text-muted-foreground">
                {r.totalTrades ?? "—"} trades · DD{" "}
                {r.maxDrawdownPercent == null ? "n/a" : `${r.maxDrawdownPercent}%`}
              </span>
              <span className="ml-auto" />
              {mode === "history" && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => rename(r.id, r.name)}
                    disabled={pending}
                  >
                    Rename
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => exportCsv(r.id)}
                    disabled={pending}
                  >
                    Export
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => archive(r.id, true)}
                    disabled={pending}
                  >
                    Archive
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => remove(r.id)} disabled={pending}>
                    Delete
                  </Button>
                </>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {comparison && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Comparison</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {comparison.warnings.length > 0 && (
              <div className="rounded-md border border-amber-600/40 bg-amber-600/10 px-3 py-2 text-xs text-amber-700">
                <b>Comparability warnings:</b>
                <ul className="list-disc pl-4">
                  {comparison.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-muted-foreground">{comparison.note}</p>
            <div className="overflow-x-auto rounded-md border border-border/60">
              <table className="w-full min-w-200 text-xs">
                <thead className="bg-muted/50 text-left">
                  <tr>
                    <th className="px-2 py-1">Run</th>
                    <th>Strategy</th>
                    <th>Return</th>
                    <th>Net</th>
                    <th>PF</th>
                    <th>Win%</th>
                    <th>Expectancy</th>
                    <th>Avg R</th>
                    <th>Max DD</th>
                    <th>Trades</th>
                    <th>Costs</th>
                    <th>Max losses</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.runs.map((c) => (
                    <tr key={c.id} className="border-t border-border/40">
                      <td className="px-2 py-1 font-medium">{c.name}</td>
                      <td>{c.strategyKey}</td>
                      <td>{c.returnPercent == null ? "n/a" : `${c.returnPercent}%`}</td>
                      <td
                        className={
                          Number(c.netProfit ?? 0) < 0 ? "text-red-700" : "text-emerald-700"
                        }
                      >
                        {c.netProfit?.toFixed(2) ?? "n/a"}
                      </td>
                      <td>{c.profitFactor ?? "n/a"}</td>
                      <td>{c.winRatePercent == null ? "n/a" : `${c.winRatePercent}%`}</td>
                      <td>{c.expectancy?.toFixed(2) ?? "n/a"}</td>
                      <td>{c.averageR ?? "n/a"}</td>
                      <td>{c.maxDrawdownPercent == null ? "n/a" : `${c.maxDrawdownPercent}%`}</td>
                      <td>{c.totalTrades ?? "n/a"}</td>
                      <td>{c.costImpact?.toFixed(2) ?? "n/a"}</td>
                      <td>{c.losingStreaks ?? "n/a"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">
              Overfitting reminder: optimized historical parameters are fitted to the past — verify
              stability (parameter neighborhoods) and out-of-sample behavior before trusting any
              winner.
            </p>
          </CardContent>
        </Card>
      )}

      {mode === "compare" && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Parameter testing (bounded)</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            <p>
              Parameter grids run through{" "}
              <Link className="text-primary underline" href="/app/forex-backtesting/optimization">
                the optimization panel
              </Link>{" "}
              — hard-capped at 120 combinations, cancellable, with in-sample/out-of-sample splitting
              and parameter-stability analysis. Unrestricted brute-force optimization is not offered
              by design.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
