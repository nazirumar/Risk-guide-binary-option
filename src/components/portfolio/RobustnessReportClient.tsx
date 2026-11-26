"use client";

/**
 * Phase 14 — Robustness report detail (§15: 18 sections, transparent evidence).
 */
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getRobustnessReportAction } from "@/server/actions/robustness";

interface Evidence {
  code: string;
  severity: string;
  weight: number;
  message: string;
}

export function RobustnessReportClient({ reportId }: { reportId: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof getRobustnessReportAction>> | null>(
    null,
  );

  useEffect(() => {
    void (async () => setData(await getRobustnessReportAction({ reportId })))();
  }, [reportId]);

  if (!data) return <div className="p-6 text-sm">Loading…</div>;
  if (!data.ok) return <div className="p-6 text-sm text-red-600">{data.message}</div>;
  const p = data.report.payload as Record<string, unknown>;
  const classification = data.report.classification;
  const score = data.report.score;
  const evidence =
    (data.report.payload as { classification?: { evidence?: Evidence[] } }).classification
      ?.evidence ?? [];
  const limitations = (p.limitations as string[] | undefined) ?? [];
  const identity = p.identity as Record<string, unknown> | undefined;
  const composition = p.composition as
    | {
        strategyName: string;
        versionNumber: number;
        allocationPercent: number;
        riskPercentPerTrade: number;
      }[]
    | undefined;
  const simulation = p.simulation as
    | {
        metrics: Record<string, number>;
        perStrategy: Record<string, { trades: number; netProfit: number }>;
      }
    | undefined;
  const outOfSample = p.outOfSample as
    | {
        perWindow: {
          index: number;
          oosNetProfit: number | null;
          oosTrades: number | null;
          oosWinRate: number | null;
          oosProfitFactor: number | null;
          oosMaxDd: number | null;
        }[];
        netOosProfit: number;
        consistency: number | null;
      }
    | undefined;
  const walkForward = p.walkForward as
    { summary: Record<string, unknown>; planIssues: string[] } | undefined;
  const sensitivity = p.parameterSensitivity as
    { neighborDegradation: number | null; comboCount: number } | undefined;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">
          Robustness report — {p.reportKind === "STRATEGY" ? "strategy" : "portfolio"}
        </h1>
        <span className="ml-auto text-sm text-primary underline">
          <a href="/app/forex-robustness">← Reports</a>
        </span>
      </div>
      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">
            Classification: <b>{classification}</b> · score {score}/100
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs">
          {identity && (
            <p>
              {String(identity.name ?? "")}{" "}
              {identity.version != null ? `v${String(identity.version)}` : ""} ·{" "}
              {String(identity.category ?? "")} {String(identity.entryTimeframe ?? "")}
            </p>
          )}
          <ul className="mt-1 list-disc pl-4">
            {evidence.map((e, i) => (
              <li
                key={i}
                className={
                  e.severity === "CONCERN"
                    ? "text-red-600"
                    : e.severity === "SUPPORTS"
                      ? "text-emerald-600"
                      : ""
                }
              >
                <b>{e.code}</b> ({e.severity}, −{e.weight}): {e.message}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[10px] text-muted-foreground">
            The robustness score is a transparent rule-based research heuristic — NOT a probability
            of future profitability.
          </p>
        </CardContent>
      </Card>

      {composition && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Composition (frozen versions, §2)</CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            {composition.map((l, i) => (
              <p key={i}>
                {l.strategyName} v{l.versionNumber} · {l.allocationPercent}% · risk{" "}
                {l.riskPercentPerTrade}%/trade
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {simulation && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Simulation (sample size never hidden, §14)</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-1 text-xs md:grid-cols-4">
            <p>
              Trades: <b>{simulation.metrics.totalTrades}</b>
            </p>
            <p>
              Net: <b>{simulation.metrics.netProfit}</b>
            </p>
            <p>
              Max DD: <b>{simulation.metrics.maxDrawdownPercent}%</b>
            </p>
            <p>
              Return: <b>{String(simulation.metrics.returnPercent ?? "—")}%</b>
            </p>
          </CardContent>
        </Card>
      )}

      {outOfSample && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Out-of-sample windows (§6 — untouched periods)
            </CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto text-xs">
            <table className="w-full">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th>#</th>
                  <th>OOS trades</th>
                  <th>Net</th>
                  <th>Win%</th>
                  <th>PF</th>
                  <th>MaxDD%</th>
                </tr>
              </thead>
              <tbody>
                {outOfSample.perWindow.map((w) => (
                  <tr key={w.index}>
                    <td>{w.index}</td>
                    <td>{w.oosTrades ?? "—"}</td>
                    <td
                      className={(w.oosNetProfit ?? 0) >= 0 ? "text-emerald-600" : "text-red-600"}
                    >
                      {w.oosNetProfit ?? "—"}
                    </td>
                    <td>{w.oosWinRate ?? "—"}%</td>
                    <td>{w.oosProfitFactor ?? "—"}</td>
                    <td>{w.oosMaxDd ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1">
              Net OOS: <b>{outOfSample.netOosProfit}</b> · consistency{" "}
              {outOfSample.consistency ?? "—"}%
            </p>
          </CardContent>
        </Card>
      )}

      {walkForward && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Walk-forward summary (§6)</CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            {Object.entries(walkForward.summary).map(([k, v]) => (
              <p key={k}>
                {k}: {String(v)}
              </p>
            ))}
            {walkForward.planIssues.map((i, k) => (
              <p key={k} className="text-amber-600">
                {i}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {sensitivity && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Parameter sensitivity (§8)</CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            <p>
              Combos tested: {sensitivity.comboCount} · neighbor degradation:{" "}
              <b>
                {sensitivity.neighborDegradation != null
                  ? `${Math.round(sensitivity.neighborDegradation * 100)}%`
                  : "n/a"}
              </b>{" "}
              (lower = stabler plateau)
            </p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">Limitations</CardTitle>
        </CardHeader>
        <CardContent className="text-xs">
          <ul className="list-disc pl-4">
            {limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
