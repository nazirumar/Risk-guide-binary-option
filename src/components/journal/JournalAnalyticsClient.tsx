"use client";

/**
 * Phase 15 — Advanced analytics + performance breakdown (§9/§10).
 * Filters: account/instrument/strategy/session/direction/emotion/mistake/
 * quality/adherence + date range. Currency mixing surfaced, never silent.
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { journalAnalyticsAction } from "@/server/actions/journal15";
import { EXECUTION_QUALITY_CLASSES } from "@/lib/journal/quality";

type Res = Awaited<ReturnType<typeof journalAnalyticsAction>>;

export function JournalAnalyticsClient() {
  const [res, setRes] = useState<Res | null>(null);
  const [days, setDays] = useState(30);
  const [instrument, setInstrument] = useState("");
  const [session, setSession] = useState("");
  const [direction, setDirection] = useState("");
  const [executionQuality, setExecutionQuality] = useState("");
  const [planAdherence, setPlanAdherence] = useState("");
  const [mistakeType, setMistakeType] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await journalAnalyticsAction({
      days,
      instrument: instrument || undefined,
      session: session || undefined,
      direction: direction || undefined,
      executionQuality: executionQuality || undefined,
      planAdherence: planAdherence || undefined,
      mistakeType: mistakeType || undefined,
    });
    setRes(r);
    if (!r.ok) setMessage(r.message);
  }, [days, instrument, session, direction, executionQuality, planAdherence, mistakeType]);

  useEffect(() => {
    void load();
  }, [load]);

  const s = res?.ok ? res.summary : null;
  const risk = res?.ok ? res.risk : null;
  const ex = res?.ok ? res.execution : null;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Journal analytics</h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-journal">
          ← Journal
        </a>
      </div>
      {message && (
        <div className="rounded-md border border-red-600/40 bg-red-600/5 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-xs">
          <div>
            <Label className="text-[10px]">Days</Label>
            <Input
              className="h-8 w-20"
              type="number"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
          </div>
          <div>
            <Label className="text-[10px]">Instrument</Label>
            <Input
              className="h-8 w-28"
              value={instrument}
              onChange={(e) => setInstrument(e.target.value)}
              placeholder="EURUSD"
            />
          </div>
          <div>
            <Label className="text-[10px]">Session</Label>
            <Input
              className="h-8 w-28"
              value={session}
              onChange={(e) => setSession(e.target.value)}
              placeholder="LONDON"
            />
          </div>
          <div>
            <Label className="text-[10px]">Direction</Label>
            <select
              aria-label="Direction"
              className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
            >
              <option value="">—</option>
              <option value="LONG">LONG</option>
              <option value="SHORT">SHORT</option>
            </select>
          </div>
          <div>
            <Label className="text-[10px]">Execution quality</Label>
            <select
              aria-label="Execution quality"
              className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
              value={executionQuality}
              onChange={(e) => setExecutionQuality(e.target.value)}
            >
              <option value="">—</option>
              {EXECUTION_QUALITY_CLASSES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-[10px]">Plan adherence</Label>
            <select
              aria-label="Plan adherence"
              className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
              value={planAdherence}
              onChange={(e) => setPlanAdherence(e.target.value)}
            >
              <option value="">—</option>
              <option value="followed">followed</option>
              <option value="deviated">deviated</option>
            </select>
          </div>
          <div>
            <Label className="text-[10px]">Mistake type</Label>
            <Input
              className="h-8 w-36"
              value={mistakeType}
              onChange={(e) => setMistakeType(e.target.value)}
              placeholder="EARLY_ENTRY"
            />
          </div>
          <Button size="sm" onClick={() => void load()}>
            Apply
          </Button>
        </CardContent>
      </Card>

      {res?.ok && res.currencyWarning && (
        <div className="rounded-md border border-amber-600/40 bg-amber-600/5 px-3 py-2 text-sm text-amber-700">
          {res.currencyWarning}
        </div>
      )}

      {s && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">General performance (§9) — {s.reliability}</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-1 text-xs md:grid-cols-5">
            <p>
              Trades: <b>{s.totalTrades}</b> (closed {s.closedTrades})
            </p>
            <p>
              Win rate: <b>{s.winRatePercent ?? "—"}%</b>
            </p>
            <p>
              Net: <b className={s.netPnl >= 0 ? "text-emerald-600" : "text-red-600"}>{s.netPnl}</b>
            </p>
            <p>
              PF: <b>{s.profitFactor ?? "—"}</b>
            </p>
            <p>
              Expectancy: <b>{s.expectancy ?? "—"}</b>
            </p>
            <p>
              Avg R: <b>{s.averageR ?? "—"}</b> (Σ {s.totalR ?? "—"})
            </p>
            <p>
              Max DD: <b>{s.maxDrawdown ?? "—"}</b>
            </p>
            <p>
              Recovery: <b>{s.recoveryFactor ?? "—"}</b>
            </p>
            <p>
              Gross W/L: {s.grossProfit} / {s.grossLoss}
            </p>
            <p>
              Currencies: <b>{s.currencies.join(", ")}</b>
            </p>
          </CardContent>
        </Card>
      )}

      {risk && ex && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">Risk behavior (§9)</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-1 text-xs">
              <p>
                Avg risk: <b>{risk.averageRiskPerTrade ?? "—"}</b>
              </p>
              <p>
                Max risk: <b>{risk.maxRiskPerTrade ?? "—"}</b>
              </p>
              <p>
                Risk deviation: <b>{risk.riskDeviationPercent ?? "—"}%</b>
              </p>
              <p>
                Daily/weekly violations:{" "}
                <b>
                  {risk.dailyLossViolations}/{risk.weeklyLossViolations}
                </b>
              </p>
              <p>
                Max consecutive L/W:{" "}
                <b>
                  {risk.maxConsecutiveLosses}/{risk.maxConsecutiveWins}
                </b>
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">Execution behavior (§9)</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-1 text-xs">
              <p>
                Entry deviation: <b>{ex.averageEntryDeviationPct ?? "—"}%</b>
              </p>
              <p>
                Slippage: <b>{ex.averageSlippagePips ?? "—"}p</b>
              </p>
              <p>
                Spread: <b>{ex.averageSpreadPips ?? "—"}p</b>
              </p>
              <p>
                Plan adherence: <b>{ex.planAdherenceRate ?? "—"}%</b>
              </p>
              <p>
                Quality counts:{" "}
                <b>
                  {Object.entries(ex.executionQualityCounts)
                    .map(([k, v]) => `${k}:${v}`)
                    .join(" ") || "—"}
                </b>
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      {res?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Performance breakdown (§10)</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-xs md:grid-cols-2">
            {Object.entries(res.breakdowns).map(([key, rows]) => (
              <details key={key} open={key === "instrument"}>
                <summary className="cursor-pointer font-semibold capitalize">
                  {key.replace(/([A-Z])/g, " $1").toLowerCase()}
                </summary>
                <table className="mt-1 w-full">
                  <tbody>
                    {rows.slice(0, 8).map((r) => (
                      <tr key={r.key}>
                        <td className="pr-2 font-mono">{r.key}</td>
                        <td className="pr-2">{r.trades}t</td>
                        <td
                          className={`pr-2 ${r.netPnl >= 0 ? "text-emerald-600" : "text-red-600"}`}
                        >
                          {r.netPnl}
                        </td>
                        <td className="pr-2">{r.winRatePercent ?? "—"}%</td>
                        <td className="text-muted-foreground">{r.reliability}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            ))}
            <details>
              <summary className="cursor-pointer font-semibold">
                R-multiple distribution (§10)
              </summary>
              <div className="mt-1 flex flex-wrap gap-2">
                {res.rDistribution.map((b) => (
                  <span key={b.bucket} className="rounded border border-border px-1">
                    {b.bucket}: <b>{b.count}</b>
                  </span>
                ))}
              </div>
            </details>
            {res.mistakeCounts && Object.keys(res.mistakeCounts).length > 0 && (
              <details open>
                <summary className="cursor-pointer font-semibold">Mistake frequency (§10)</summary>
                <div className="mt-1 flex flex-wrap gap-2">
                  {Object.entries(res.mistakeCounts)
                    .sort((a, b) => b[1] - a[1])
                    .map(([k, v]) => (
                      <span key={k} className="rounded border border-border px-1">
                        {k.replace(/_/g, " ")}: <b>{v}</b>
                      </span>
                    ))}
                </div>
              </details>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
