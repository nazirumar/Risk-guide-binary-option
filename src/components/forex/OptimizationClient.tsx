"use client";

/**
 * Phase 11 — Parameter testing & optimization panel (spec §16).
 * BOUNDED grids (≤120 combos), chunked execution with progress, cancellation,
 * in-sample/out-of-sample split, parameter-stability analysis and the
 * overfitting warnings — unrestricted brute-force is not offered.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  cancelOptimizationJobAction,
  createOptimizationJobAction,
  listDatasetsAction,
  listOptimizationJobsAction,
  runOptimizationChunkAction,
} from "@/server/actions/backtesting";

interface JobRow {
  id: string;
  name: string;
  status: string;
  combosTotal: number;
  combosDone: number;
  results: {
    combos: {
      params: Record<string, number>;
      metrics: Record<string, number | null>;
      oosMetrics?: Record<string, number | null> | null;
      tradesSampled: number;
    }[];
  } | null;
  baseConfig: { startDate: string; endDate: string; inSampleEnd: string | null };
  paramGrid: {
    name: string;
    from: number | null;
    to: number | null;
    step: number | null;
    values: number[] | null;
  }[];
  createdAt: string;
}

const METRIC_KEYS = [
  "netProfit",
  "returnPercent",
  "profitFactor",
  "winRatePercent",
  "expectancy",
  "averageR",
  "maxDrawdownPercent",
  "trades",
] as const;

export function OptimizationClient() {
  const [datasets, setDatasets] = useState<
    {
      id: string;
      name: string;
      symbol: string;
      timeframe: string;
      fromDate: string | null;
      toDate: string | null;
    }[]
  >([]);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState({
    datasetId: "",
    strategyKey: "ma-trend",
    startDate: "",
    endDate: "",
    inSampleEnd: "",
    grid: "fastPeriod: 6, 10, 14, 20\nslowPeriod: 24, 30, 40",
  });
  const [runningJob, setRunningJob] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [d, j] = await Promise.all([listDatasetsAction(), listOptimizationJobsAction()]);
    if (d.ok) {
      setDatasets(
        d.datasets as {
          id: string;
          name: string;
          symbol: string;
          timeframe: string;
          fromDate: string | null;
          toDate: string | null;
        }[],
      );
      if ((d.datasets as { id: string }[]).length > 0 && !form.datasetId) {
        const first = d.datasets[0] as {
          id: string;
          fromDate: string | null;
          toDate: string | null;
        };
        setForm((f) => ({
          ...f,
          datasetId: first.id,
          startDate: first.fromDate?.slice(0, 10) ?? "",
          endDate: first.toDate?.slice(0, 10) ?? "",
        }));
      }
    }
    if (j.ok) setJobs(j.jobs as unknown as JobRow[]);
  }, [form.datasetId]);

  useEffect(() => {
    void load();
  }, []);

  const parseGrid = (
    text: string,
  ): { name: string; from: null; to: null; step: null; values: number[] }[] | null => {
    try {
      const out: { name: string; from: null; to: null; step: null; values: number[] }[] = [];
      for (const line of text.split("\n")) {
        const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.+)$/);
        if (!m) continue;
        const values = m[2]
          .split(",")
          .map((v) => Number(v.trim()))
          .filter((v) => Number.isFinite(v));
        if (values.length === 0) continue;
        out.push({ name: m[1], from: null, to: null, step: null, values });
      }
      return out.length > 0 ? out : null;
    } catch {
      return null;
    }
  };

  const create = () =>
    startTransition(async () => {
      const grid = parseGrid(form.grid);
      if (!grid) {
        setMessage("Grid lines must look like `paramName: 1, 2, 3`.");
        return;
      }
      const res = await createOptimizationJobAction({
        strategyKey: form.strategyKey,
        datasetId: form.datasetId,
        startDate: form.startDate,
        endDate: form.endDate,
        inSampleEnd: form.inSampleEnd || null,
        params: grid,
      });
      setMessage(res.message);
      if (res.ok) void load();
    });

  const runChunk = (jobId: string) => {
    setRunningJob(jobId);
    startTransition(async () => {
      const res = await runOptimizationChunkAction({ jobId, chunkCombos: 6 });
      if (res.ok) {
        setMessage(
          res.status === "COMPLETED"
            ? `Optimization completed (${res.combosDone}/${res.combosTotal} combos).`
            : `Progress: ${res.combosDone}/${res.combosTotal} — click "Run chunk" to continue.`,
        );
        if (res.status === "RUNNING") {
          void load();
          setRunningJob(null);
          return;
        }
      } else setMessage(res.message);
      setRunningJob(null);
      void load();
    });
  };

  const cancel = (jobId: string) =>
    startTransition(async () => {
      const res = await cancelOptimizationJobAction(jobId);
      setMessage(res.message);
      void load();
    });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Parameter testing & optimization</h1>
        <nav className="ml-auto flex gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-backtesting">
            ← Lab
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            New parameter grid (bounded — cap 120 combinations)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <Label className="text-xs">Dataset</Label>
              <select
                aria-label="Optimization dataset"
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={form.datasetId}
                onChange={(e) => {
                  const d = datasets.find((x) => x.id === e.target.value);
                  setForm({
                    ...form,
                    datasetId: e.target.value,
                    startDate: d?.fromDate?.slice(0, 10) ?? "",
                    endDate: d?.toDate?.slice(0, 10) ?? "",
                  });
                }}
              >
                {datasets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.symbol} {d.timeframe})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs">Strategy</Label>
              <select
                aria-label="Optimization strategy"
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={form.strategyKey}
                onChange={(e) => setForm({ ...form, strategyKey: e.target.value })}
              >
                <option value="ma-trend">Moving Average Trend</option>
                <option value="breakout">Donchian Breakout</option>
                <option value="range-reversal">Range Reversal</option>
                <option value="liquidity-sweep">Liquidity Sweep</option>
                <option value="mss-bos">MSS/BOS Confirmation</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Start</Label>
              <Input
                className="w-36"
                type="date"
                value={form.startDate}
                onChange={(e) => setForm({ ...form, startDate: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-xs">In-sample end (optional)</Label>
              <Input
                className="w-36"
                type="date"
                value={form.inSampleEnd}
                onChange={(e) => setForm({ ...form, inSampleEnd: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-xs">End</Label>
              <Input
                className="w-36"
                type="date"
                value={form.endDate}
                onChange={(e) => setForm({ ...form, endDate: e.target.value })}
              />
            </div>
          </div>
          <div>
            <Label className="text-xs">Grid (one parameter per line — explicit value lists)</Label>
            <textarea
              aria-label="Parameter grid"
              className="h-24 w-full rounded-md border border-input bg-transparent px-2 py-1 font-mono text-xs"
              value={form.grid}
              onChange={(e) => setForm({ ...form, grid: e.target.value })}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={create}
            disabled={pending || !form.datasetId}
          >
            Create job
          </Button>
          <p className="text-xs text-amber-700">
            Overfitting warnings: optimized parameters are fitted to past data; multiple-testing
            bias inflates fluke odds; knife-edge optima rarely generalize. With an in-sample end
            date, parameters are chosen on IS and judged ONLY on OOS.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Jobs</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {jobs.length === 0 && (
            <p className="text-xs text-muted-foreground">No optimization jobs yet.</p>
          )}
          {jobs.map((j) => (
            <div key={j.id} className="rounded-md border border-border/60 p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold">{j.name}</span>
                <span
                  className={`rounded border px-1.5 py-0.5 ${j.status === "COMPLETED" ? "border-emerald-600/40 text-emerald-700" : j.status === "CANCELLED" ? "border-border text-muted-foreground" : "border-amber-600/40 text-amber-700"}`}
                >
                  {j.status}
                </span>
                <span>
                  {j.combosDone}/{j.combosTotal} combos · IS end: {j.baseConfig.inSampleEnd ?? "—"}
                </span>
                <span className="ml-auto" />
                {j.status !== "COMPLETED" && j.status !== "CANCELLED" && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => runChunk(j.id)}
                      disabled={pending && runningJob === j.id}
                    >
                      Run chunk
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => cancel(j.id)}
                      disabled={pending}
                    >
                      Cancel
                    </Button>
                  </>
                )}
              </div>
              {j.results?.combos && j.results.combos.length > 0 && (
                <div className="mt-2 overflow-x-auto rounded border border-border/40">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50 text-left">
                      <tr>
                        <th className="px-2 py-1">Params</th>
                        {METRIC_KEYS.map((k) => (
                          <th key={k} className="px-1 py-1">
                            {k}
                            {j.results!.combos[0].oosMetrics ? " (IS→OOS)" : ""}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {j.results.combos.slice(0, 12).map((c, i) => (
                        <tr key={i} className="border-t border-border/40">
                          <td className="px-2 py-1 font-mono">
                            {Object.entries(c.params)
                              .map(([k, v]) => `${k}=${v}`)
                              .join(" ")}
                          </td>
                          {METRIC_KEYS.map((k) => (
                            <td key={k} className="px-1 py-1">
                              {c.metrics[k] == null
                                ? "n/a"
                                : typeof c.metrics[k] === "number"
                                  ? (c.metrics[k] as number).toFixed(2)
                                  : "n/a"}
                              {c.oosMetrics
                                ? ` → ${c.oosMetrics[k] == null ? "n/a" : typeof c.oosMetrics[k] === "number" ? (c.oosMetrics[k] as number).toFixed(2) : "n/a"}`
                                : ""}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
