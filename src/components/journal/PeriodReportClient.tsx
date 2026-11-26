"use client";

/**
 * Phase 15 — Weekly / monthly performance report (§15).
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { periodReportAction } from "@/server/actions/journal15";

type Res = Awaited<ReturnType<typeof periodReportAction>>;

export function PeriodReportClient({ kind }: { kind: "WEEKLY" | "MONTHLY" }) {
  const [res, setRes] = useState<Res | null>(null);
  const [anchor, setAnchor] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    const r = await periodReportAction({ kind, anchor });
    setRes(r);
    setBusy(false);
  }, [kind, anchor]);

  useEffect(() => {
    void load();
  }, [load]);

  const print = (): void => window.print();

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">
          {kind === "WEEKLY" ? "Weekly" : "Monthly"} performance report (§15)
        </h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-journal">
          ← Journal
        </a>
      </div>
      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-xs">
          <div>
            <label className="text-[10px] text-muted-foreground">Anchor date</label>
            <input
              aria-label="Anchor date"
              className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
              type="date"
              value={anchor}
              onChange={(e) => setAnchor(e.target.value)}
            />
          </div>
          <Button size="sm" onClick={() => void load()} disabled={busy}>
            Regenerate
          </Button>
          <Button size="sm" variant="outline" onClick={print}>
            Export (print/JSON)
          </Button>
        </CardContent>
      </Card>

      {res && !res.ok && (
        <div className="rounded-md border border-red-600/40 bg-red-600/5 px-3 py-2 text-sm text-red-700">
          {res.message}
        </div>
      )}
      {res?.ok && res.currencyWarning && (
        <div className="rounded-md border border-amber-600/40 bg-amber-600/5 px-3 py-2 text-xs text-amber-700">
          {res.currencyWarning}
        </div>
      )}

      {res?.ok && (
        <>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">
                Overall performance — {res.period.start} → {res.period.end} (
                {res.summary.reliability})
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-1 text-xs md:grid-cols-6">
              <p>
                Trades: <b>{res.summary.closedTrades}</b>
              </p>
              <p>
                Win%: <b>{res.summary.winRatePercent ?? "—"}</b>
              </p>
              <p>
                PF: <b>{res.summary.profitFactor ?? "—"}</b>
              </p>
              <p>
                Net:{" "}
                <b className={res.summary.netPnl >= 0 ? "text-emerald-600" : "text-red-600"}>
                  {res.summary.netPnl}
                </b>
              </p>
              <p>
                Avg R: <b>{res.summary.averageR ?? "—"}</b>
              </p>
              <p>
                MaxDD: <b>{res.summary.maxDrawdown ?? "—"}</b>
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">Best / worst (§15)</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-xs md:grid-cols-3">
              {(["instruments", "strategies", "sessions"] as const).map((k) => (
                <div key={k}>
                  <p className="font-semibold capitalize">{k}</p>
                  <p className="text-emerald-600">
                    Best:{" "}
                    {res.bestWorst[k].best
                      ? `${res.bestWorst[k].best!.key} (${res.bestWorst[k].best!.netPnl}, n=${res.bestWorst[k].best!.trades})`
                      : "—"}
                  </p>
                  <p className="text-red-600">
                    Worst:{" "}
                    {res.bestWorst[k].worst
                      ? `${res.bestWorst[k].worst!.key} (${res.bestWorst[k].worst!.netPnl}, n=${res.bestWorst[k].worst!.trades})`
                      : "—"}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">
                  Mistake breakdown &amp; execution quality (§15)
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs">
                <div className="flex flex-wrap gap-1">
                  {Object.entries(res.mistakeCounts)
                    .sort((a, b) => b[1] - a[1])
                    .map(([k, v]) => (
                      <span key={k} className="rounded border border-border px-1">
                        {k.replace(/_/g, " ")}: <b>{v}</b>
                      </span>
                    ))}
                  {Object.keys(res.mistakeCounts).length === 0 && (
                    <span className="text-muted-foreground">No mistakes recorded this period.</span>
                  )}
                </div>
                <p className="mt-1">
                  Execution quality:{" "}
                  {Object.entries(res.executionQuality)
                    .map(([k, v]) => `${k}:${v}`)
                    .join(" ") || "—"}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">Behavioral observations (§15 — private)</CardTitle>
              </CardHeader>
              <CardContent className="text-xs">
                {res.behavioral ? (
                  <>
                    <p>
                      Plan followed: <b>{res.behavioral.discipline.followedPlanRate ?? "—"}%</b> ·
                      stops respected {res.behavioral.discipline.stopRespectedRate ?? "—"}% ·
                      violations {res.behavioral.discipline.violationFrequency ?? "—"}%
                    </p>
                    {res.behavioral.byEmotion.map((b) => (
                      <p key={b.key}>
                        {b.key}: {b.trades}t · win {b.winRatePercent ?? "—"}% · net{" "}
                        {b.netPnl ?? "—"}{" "}
                        <span className="text-muted-foreground">({b.reliability})</span>
                      </p>
                    ))}
                    {res.behavioral.issues.map((i, k) => (
                      <p key={k} className="text-amber-600">
                        {i}
                      </p>
                    ))}
                  </>
                ) : (
                  <p className="text-muted-foreground">No behavioral data this period.</p>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">
                Coaching insights &amp; next-period objectives (§15)
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              <p className="text-[11px] text-muted-foreground">{res.coaching.note}</p>
              {res.coaching.insights.map((i) => (
                <div key={i.id}>
                  <p>
                    <b>{i.title}</b>{" "}
                    <span className="text-muted-foreground">
                      ({i.evidence}, n={i.sampleSize})
                    </span>
                  </p>
                  <p>{i.explanation}</p>
                </div>
              ))}
              <p className="font-semibold">Improvement objectives:</p>
              <ol className="list-decimal pl-4">
                {res.improvementObjectives.map((o, k) => (
                  <li key={k}>{o}</li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
