"use client";

/**
 * Phase 14 — Portfolio dashboard (§18): overview, allocation, combined equity,
 * drawdown, correlation matrix, walk-forward/sensitivity launches, Monte Carlo,
 * regime performance, attribution, risk snapshot, robustness status.
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  getPortfolioAction,
  simulatePortfolioAction,
  runPortfolioJobChunkAction,
  cancelPortfolioJobAction,
  getSimulationAction,
  correlationAnalysisAction,
  attributionAction,
  regimeAnalysisAction,
  portfolioRiskSnapshotAction,
} from "@/server/actions/portfolio";
import {
  startWalkForwardAction,
  startSensitivityAction,
  runMonteCarloAction,
  buildPortfolioRobustnessReportAction,
} from "@/server/actions/robustness";
import { ResearchChart } from "@/components/research/ResearchChart";

interface EquityPoint {
  time: number;
  equity: number;
}
interface Metrics {
  totalTrades: number;
  netProfit: number;
  maxDrawdownPercent: number;
  winRatePercent: number | null;
  profitFactor: number | null;
  expectancy: number | null;
  averageR: number | null;
  returnPercent: number | null;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
}
interface AttributionRow {
  key: string;
  trades: number;
  netProfit: number;
  fees: number;
  winRatePercent: number | null;
  profitFactor: number | null;
  expectancy: number | null;
  averageR: number | null;
  reliability: string;
}

export function PortfolioDashboardClient({ portfolioId }: { portfolioId: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof getPortfolioAction>> | null>(null);
  const [datasets, setDatasets] = useState<
    { id: string; name: string; symbol: string; timeframe: string; candleCount: number }[]
  >([]);
  const [datasetId, setDatasetId] = useState("");
  const [simFrom, setSimFrom] = useState("");
  const [simTo, setSimTo] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<string | null>(null);
  const [jobProgress, setJobProgress] = useState(0);
  const [sim, setSim] = useState<Awaited<ReturnType<typeof getSimulationAction>> | null>(null);
  const [corr, setCorr] = useState<Awaited<ReturnType<typeof correlationAnalysisAction>> | null>(
    null,
  );
  const [attr, setAttr] = useState<Awaited<ReturnType<typeof attributionAction>> | null>(null);
  const [regime, setRegime] = useState<Awaited<ReturnType<typeof regimeAnalysisAction>> | null>(
    null,
  );
  const [riskSnap, setRiskSnap] = useState<Awaited<
    ReturnType<typeof portfolioRiskSnapshotAction>
  > | null>(null);
  const [mcResult, setMcResult] = useState<Awaited<ReturnType<typeof runMonteCarloAction>> | null>(
    null,
  );
  const [mcSeed, setMcSeed] = useState(42);
  const [mcSims, setMcSims] = useState(1000);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await getPortfolioAction({ portfolioId });
    setData(res);
    if (res.ok) {
      setSimFrom(res.portfolio.startDate);
      setSimTo(res.portfolio.endDate);
    }
    const dash = await import("@/server/actions/research").then((m) => m.researchDashboardAction());
    if (dash.ok) setDatasets(dash.datasets as typeof datasets);
  }, [portfolioId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runChunkLoop = async (id: string): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      const res = await runPortfolioJobChunkAction({ jobId: id });
      if (!res.ok) {
        setMessage(res.message ?? "chunk failed");
        break;
      }
      setJobStatus(res.status ?? null);
      setJobProgress(res.progress ?? 0);
      if (res.status === "COMPLETED" || res.status === "CANCELLED" || res.status === "FAILED")
        break;
    }
    await refreshLatestSim();
  };

  const refreshLatestSim = useCallback(async () => {
    const res = await getPortfolioAction({ portfolioId });
    if (res.ok && res.simulations.length > 0) {
      const latest = res.simulations[0];
      const simRes = await getSimulationAction({ simulationId: latest.id });
      setSim(simRes);
    }
  }, [portfolioId]);

  const startSim = async (): Promise<void> => {
    if (!datasetId) {
      setMessage("Pick a dataset.");
      return;
    }
    setBusy(true);
    const res = await simulatePortfolioAction({
      portfolioId,
      datasetId,
      startDate: simFrom || undefined,
      endDate: simTo || undefined,
    });
    setBusy(false);
    setMessage(res.message);
    if (res.ok && res.jobId) {
      setJobId(res.jobId);
      void runChunkLoop(res.jobId);
    }
  };

  const runAnalytics = async (): Promise<void> => {
    if (!sim?.ok || sim.simulation.status !== "COMPLETED") {
      setMessage("Need a completed simulation.");
      return;
    }
    setBusy(true);
    const sid = sim.simulation.id;
    const [c, a, r, k] = await Promise.all([
      correlationAnalysisAction({ simulationId: sid }),
      attributionAction({ simulationId: sid }),
      regimeAnalysisAction({ simulationId: sid, datasetId }),
      portfolioRiskSnapshotAction({ simulationId: sid }),
    ]);
    setCorr(c);
    setAttr(a);
    setRegime(r);
    setRiskSnap(k);
    setBusy(false);
  };

  const startWalkForward = async (): Promise<void> => {
    const strategyId = window.prompt("Walk-forward: paste a strategy id from the portfolio links:");
    if (!strategyId) return;
    const res = await startWalkForwardAction({
      strategyId,
      versionNumber: Number(window.prompt("Version number:", "1") ?? 1),
      datasetId,
      startDate: simFrom,
      endDate: simTo,
      trainMonths: 2,
      validationMonths: 1,
      oosMonths: 1,
      mode: "ROLLING",
      stepMonths: 1,
      minTradesPerWindow: 10,
      maxWindows: 6,
      objective: "NET_PROFIT",
      combos: [{ path: "entry:stopLoss.params.mult", values: [1, 1.5, 2] }],
    });
    setMessage(res.message);
    if (res.ok && res.jobId) void runChunkLoop(res.jobId);
  };

  const startSensitivity = async (): Promise<void> => {
    const strategyId = window.prompt("Sensitivity: paste a strategy id from the portfolio links:");
    if (!strategyId) return;
    const res = await startSensitivityAction({
      strategyId,
      versionNumber: Number(window.prompt("Version number:", "1") ?? 1),
      datasetId,
      startDate: simFrom,
      endDate: simTo,
      grid: [{ path: "entry:stopLoss.params.mult", values: [1, 1.25, 1.5, 2, 2.5] }],
    });
    setMessage(res.message);
    if (res.ok && res.jobId) void runChunkLoop(res.jobId);
  };

  const runMc = async (): Promise<void> => {
    if (!sim?.ok || sim.simulation.status !== "COMPLETED") {
      setMessage("Need a completed simulation.");
      return;
    }
    setBusy(true);
    const res = await runMonteCarloAction({
      simulationId: sim.simulation.id,
      method: "BOOTSTRAP",
      simulations: mcSims,
      seed: mcSeed,
      startEquity: Number(
        (data?.ok ? (data.portfolio.allocationConfig as { capital?: number })?.capital : 10000) ??
          10000,
      ),
      riskFraction: 0.01,
      drawdownLimitPercent: 20,
    });
    setMcResult(res);
    setBusy(false);
    if (!res.ok) setMessage(res.message);
  };

  const buildReport = async (): Promise<void> => {
    if (!data?.ok) return;
    const res = await buildPortfolioRobustnessReportAction({ portfolioId });
    setMessage(res.message);
    if (res.ok) window.location.assign(`/app/forex-robustness/${res.reportId}`);
  };

  const results = sim?.ok
    ? (sim.simulation.results as {
        metrics?: Metrics;
        equityCurve?: EquityPoint[];
        drawdown?: { time: number; ddPercent: number }[];
        rejected?: { time: number; reason: string; detail: string }[];
      } | null)
    : null;
  const metrics = results?.metrics;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">{data?.ok ? data.portfolio.name : "Portfolio"}</h1>
        {data?.ok && (
          <span className="text-xs text-muted-foreground">
            v{data.portfolio.currentVersion} · {data.portfolio.allocationMethod} ·{" "}
            {data.portfolio.startDate} → {data.portfolio.endDate}
          </span>
        )}
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-strategy-portfolio">
          ← Library
        </a>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      {/* Simulation launcher + job progress (§17) */}
      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-sm">
          <div>
            <Label className="text-xs">Dataset</Label>
            <select
              aria-label="Simulation dataset"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={datasetId}
              onChange={(e) => setDatasetId(e.target.value)}
            >
              <option value="">— pick —</option>
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.symbol} {d.timeframe})
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">From</Label>
            <Input type="date" value={simFrom} onChange={(e) => setSimFrom(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input type="date" value={simTo} onChange={(e) => setSimTo(e.target.value)} />
          </div>
          <Button size="sm" onClick={() => void startSim()} disabled={busy || !datasetId}>
            Run combined simulation
          </Button>
          {jobId && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void (async () => {
                  await cancelPortfolioJobAction({ jobId });
                  setMessage("Cancellation requested.");
                })()
              }
            >
              Cancel job
            </Button>
          )}
          {jobStatus && (
            <span className="text-xs text-muted-foreground">
              job: {jobStatus} {jobProgress}%
            </span>
          )}
        </CardContent>
      </Card>

      {/* Overview metrics (§13/§14) */}
      {metrics && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Combined performance (sample: {metrics.totalTrades} trades — never hidden)
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-xs md:grid-cols-5">
            <p>
              Net:{" "}
              <b className={metrics.netProfit >= 0 ? "text-emerald-600" : "text-red-600"}>
                {metrics.netProfit?.toLocaleString?.() ?? metrics.netProfit}
              </b>
            </p>
            <p>
              Return: <b>{metrics.returnPercent ?? "—"}%</b>
            </p>
            <p>
              Max DD: <b>{metrics.maxDrawdownPercent}%</b>
            </p>
            <p>
              Win rate: <b>{metrics.winRatePercent ?? "—"}%</b>
            </p>
            <p>
              PF: <b>{metrics.profitFactor ?? "—"}</b>
            </p>
            <p>
              Expectancy: <b>{metrics.expectancy ?? "—"}</b>
            </p>
            <p>
              Avg R: <b>{metrics.averageR ?? "—"}</b>
            </p>
            <p>
              Sharpe: <b>{metrics.sharpeRatio ?? "n/a (small sample)"}</b>
            </p>
            <p>
              Sortino: <b>{metrics.sortinoRatio ?? "n/a (small sample)"}</b>
            </p>
            <p>
              Trades: <b>{metrics.totalTrades}</b>
            </p>
          </CardContent>
        </Card>
      )}

      {results?.equityCurve && results.equityCurve.length > 1 && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Combined equity &amp; drawdown</CardTitle>
          </CardHeader>
          <CardContent>
            <ResearchChart
              candles={results.equityCurve.map((p) => ({
                time: p.time,
                open: p.equity,
                high: p.equity,
                low: p.equity,
                close: p.equity,
                spread: 0,
                volume: null,
              }))}
              height={260}
            />
            <p className="mt-1 text-[10px] text-muted-foreground">
              Equity at each closed trade (research account).
            </p>
          </CardContent>
        </Card>
      )}

      {results?.rejected && results.rejected.length > 0 && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Rejected signals ({results.rejected.length}) — explained (§5)
            </CardTitle>
          </CardHeader>
          <CardContent className="max-h-40 space-y-0.5 overflow-y-auto text-[11px] text-muted-foreground">
            {results.rejected.slice(0, 50).map((r, i) => (
              <p key={i}>
                {new Date(r.time).toISOString().slice(0, 16).replace("T", " ")} · {r.reason} ·{" "}
                {r.detail}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Analytics row */}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void runAnalytics()} disabled={busy}>
          Compute analytics (correlation/attribution/regime/risk)
        </Button>
        <Button size="sm" variant="outline" onClick={() => void runMc()} disabled={busy}>
          Monte Carlo
        </Button>
        <Button size="sm" variant="outline" onClick={() => void startWalkForward()}>
          Walk-forward…
        </Button>
        <Button size="sm" variant="outline" onClick={() => void startSensitivity()}>
          Parameter sensitivity…
        </Button>
        <Button size="sm" variant="outline" onClick={() => void buildReport()}>
          Build robustness report
        </Button>
      </div>

      {/* Correlation matrix (§11) */}
      {corr?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Strategy correlation matrix (§11)</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto text-xs">
            <table className="w-full">
              <tbody>
                {corr.pairs.map((p, i) => (
                  <tr key={i}>
                    <td className="pr-2 font-semibold">
                      {p.a.slice(-6)} ↔ {p.b.slice(-6)}
                    </td>
                    <td className="pr-2">r={p.returnCorrelation ?? "n/a"}</td>
                    <td className="pr-2">overlap {p.overlapDays}d</td>
                    <td className="pr-2">trade overlap {p.tradeOverlapPercent}%</td>
                    <td>{p.verdict}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {corr.issues.map((i, k) => (
              <p key={k} className="mt-1 text-amber-600">
                {i}
              </p>
            ))}
            <p className="mt-1 text-[10px] text-muted-foreground">{corr.note}</p>
          </CardContent>
        </Card>
      )}

      {/* Attribution (§13) */}
      {attr?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Performance attribution (§13)</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto text-xs">
            <table className="w-full">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th>Strategy</th>
                  <th>Trades</th>
                  <th>Net</th>
                  <th>Fees</th>
                  <th>PF</th>
                  <th>Win%</th>
                  <th>Expectancy</th>
                  <th>Avg R</th>
                  <th>Reliability</th>
                </tr>
              </thead>
              <tbody>
                {attr.byStrategy.map((r) => (
                  <tr key={r.key}>
                    <td className="pr-2 font-mono">{r.key.slice(-8)}</td>
                    <td>{r.trades}</td>
                    <td className={r.netProfit >= 0 ? "text-emerald-600" : "text-red-600"}>
                      {r.netProfit}
                    </td>
                    <td>{r.fees}</td>
                    <td>{r.profitFactor ?? "—"}</td>
                    <td>{r.winRatePercent ?? "—"}%</td>
                    <td>{r.expectancy ?? "—"}</td>
                    <td>{r.averageR ?? "—"}</td>
                    <td className="text-muted-foreground">{r.reliability}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <details className="mt-2">
              <summary className="cursor-pointer text-primary">
                By instrument / currency / session
              </summary>
              {(
                [
                  ["Instrument", attr.byInstrument],
                  ["Currency", attr.byCurrency],
                  ["Session", attr.bySession],
                ] as const
              ).map(([label, rows]) => (
                <div key={label} className="mt-2">
                  <p className="font-semibold">{label}</p>
                  {rows.map((r) => (
                    <p key={r.key}>
                      {r.key}: net {r.netProfit} · {r.trades} trades · {r.reliability}
                    </p>
                  ))}
                </div>
              ))}
              <p className="text-[10px] text-muted-foreground">{attr.note}</p>
            </details>
          </CardContent>
        </Card>
      )}

      {/* Regime performance (§10) */}
      {regime?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Market regime performance (§10 — deterministic labels)
            </CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto text-xs">
            <table className="w-full">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th>Regime</th>
                  <th>Trades</th>
                  <th>Win%</th>
                  <th>PF</th>
                  <th>Net</th>
                  <th>Expectancy</th>
                  <th>Avg R</th>
                </tr>
              </thead>
              <tbody>
                {regime.stats.map((s) => (
                  <tr key={s.regime}>
                    <td className="pr-2 font-semibold">{s.regime}</td>
                    <td>{s.trades}</td>
                    <td>{s.winRatePercent ?? "—"}%</td>
                    <td>{s.profitFactor ?? "—"}</td>
                    <td className={s.netProfit >= 0 ? "text-emerald-600" : "text-red-600"}>
                      {s.netProfit}
                    </td>
                    <td>{s.expectancy ?? "—"}</td>
                    <td>{s.averageR ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {regime.issues.map((i, k) => (
              <p key={k} className="mt-1 text-amber-600">
                {i}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Portfolio risk snapshot (§12) */}
      {riskSnap?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Portfolio risk snapshot (§12) — decision:{" "}
              <b className={riskSnap.decision === "ALLOW" ? "text-emerald-600" : "text-amber-600"}>
                {riskSnap.decision}
              </b>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            <p>
              Currency concentration:{" "}
              {riskSnap.concentration.currencies
                .map((c) => `${c.currency} ${c.riskShare}%`)
                .join(" · ")}
            </p>
            <p>
              Instrument concentration:{" "}
              {riskSnap.concentration.symbols.map((c) => `${c.symbol} ${c.riskShare}%`).join(" · ")}
            </p>
            <p>
              Strategy risk contribution:{" "}
              {riskSnap.concentration.strategies
                .map((c) => `${c.strategyId.slice(-6)} ${c.riskShare}%`)
                .join(" · ")}
            </p>
            <p>
              Cap hits during simulation:{" "}
              {riskSnap.rejectionSummary.map((r) => `${r.reason}×${r.count}`).join(", ") || "none"}
            </p>
            {riskSnap.notes.map((n, k) => (
              <p key={k} className="mt-1 text-[10px] text-muted-foreground">
                {n}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Monte Carlo (§9) */}
      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">Monte Carlo (§9 — seeded, reproducible)</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2 text-xs">
          <div>
            <Label className="text-[10px]">Seed</Label>
            <Input
              className="h-8 w-24"
              type="number"
              value={mcSeed}
              onChange={(e) => setMcSeed(Number(e.target.value))}
            />
          </div>
          <div>
            <Label className="text-[10px]">Simulations</Label>
            <Input
              className="h-8 w-28"
              type="number"
              value={mcSims}
              onChange={(e) => setMcSims(Number(e.target.value))}
            />
          </div>
          {mcResult?.ok && (
            <div className="w-full">
              <p>
                Final equity p5/p25/p50/p75/p95: {mcResult.result.finalEquity.p5} /{" "}
                {mcResult.result.finalEquity.p25} / {mcResult.result.finalEquity.p50} /{" "}
                {mcResult.result.finalEquity.p75} / {mcResult.result.finalEquity.p95}
              </p>
              <p>
                Max DD p50/p95: {mcResult.result.maxDrawdownPercent.p50}% /{" "}
                {mcResult.result.maxDrawdownPercent.p95}% · DD-limit breach risk:{" "}
                <b>{mcResult.result.breachProbabilityPercent}%</b> · profitable paths:{" "}
                {mcResult.result.profitablePathsPercent}%
              </p>
              <p className="text-[10px] text-muted-foreground">{mcResult.result.disclaimer}</p>
            </div>
          )}
          {mcResult && !mcResult.ok && <p className="text-red-600">{mcResult.message}</p>}
        </CardContent>
      </Card>

      {/* Composition (§2) */}
      {data?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Composition (frozen versions)</CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            {data.links.map((l) => (
              <p key={l.id}>
                {l.strategyName} v{l.versionNumber} · {l.allocationPercent}% · risk{" "}
                {l.riskPercentPerTrade}%/trade · {l.enabled ? "enabled" : "disabled"}
              </p>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
