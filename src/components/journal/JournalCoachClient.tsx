"use client";

/**
 * Phase 15 — Coaching (§13/§14): deterministic evidence-gated insights +
 * AI narration over verified journal data (deterministic fallback, §14.7).
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { generateInsightsAction, listInsightsAction } from "@/server/actions/journal15";

type Res = Awaited<ReturnType<typeof generateInsightsAction>>;

export function JournalCoachClient() {
  const [res, setRes] = useState<Res | null>(null);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof listInsightsAction>> | null>(
    null,
  );
  const [days, setDays] = useState(30);
  const [narrate, setNarrate] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    setHistory(await listInsightsAction());
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const run = async (): Promise<void> => {
    setBusy(true);
    const r = await generateInsightsAction({ days, narrate });
    setRes(r);
    setBusy(false);
    void loadHistory();
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Performance coach (§13/§14)</h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-journal">
          ← Journal
        </a>
      </div>
      <p className="text-xs text-muted-foreground">
        Evidence-based insights from YOUR journal — every insight lists sample size, period,
        evidence level, suggested action and limitations. Correlation ≠ causation; no profitability
        guarantees; AI (when configured) only rewords verified statistics and never invents data.
      </p>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-xs">
          <div>
            <Label className="text-[10px]">Window (days)</Label>
            <Input
              className="h-8 w-24"
              type="number"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
          </div>
          <label className="flex items-center gap-1 text-[11px]">
            <input
              type="checkbox"
              checked={narrate}
              onChange={(e) => setNarrate(e.target.checked)}
            />{" "}
            AI narrative (if provider configured)
          </label>
          <Button size="sm" onClick={() => void run()} disabled={busy}>
            Generate insights
          </Button>
          {res?.ok && (
            <span className="text-[10px] text-muted-foreground">
              AI provider:{" "}
              {res.aiProviderAvailable ? "configured" : "not configured — deterministic fallback"}
            </span>
          )}
        </CardContent>
      </Card>

      {res && !res.ok && (
        <div className="rounded-md border border-red-600/40 bg-red-600/5 px-3 py-2 text-sm text-red-700">
          {res.message}
        </div>
      )}

      {res?.ok && (
        <>
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
            {res.note}
          </div>
          {res.summary && (
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">
                  Journal window summary — {res.summary.reliability}
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-1 text-xs md:grid-cols-6">
                <p>
                  Closed: <b>{res.summary.closedTrades}</b>
                </p>
                <p>
                  Win%: <b>{res.summary.winRatePercent ?? "—"}</b>
                </p>
                <p>
                  Net:{" "}
                  <b className={res.summary.netPnl >= 0 ? "text-emerald-600" : "text-red-600"}>
                    {res.summary.netPnl}
                  </b>
                </p>
                <p>
                  PF: <b>{res.summary.profitFactor ?? "—"}</b>
                </p>
                <p>
                  Avg R: <b>{res.summary.averageR ?? "—"}</b>
                </p>
                <p>
                  MaxDD: <b>{res.summary.maxDrawdown ?? "—"}</b>
                </p>
              </CardContent>
            </Card>
          )}
          {res.narrative && (
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">
                  {res.narrative.aiUsed
                    ? `AI narrative (${res.narrative.provider})`
                    : "Deterministic summary (AI unavailable)"}
                </CardTitle>
              </CardHeader>
              <CardContent className="whitespace-pre-wrap text-xs">
                {res.narrative.narrative}
              </CardContent>
            </Card>
          )}
          {res.insights.map((i) => (
            <Card key={i.id}>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">
                  {i.title}{" "}
                  <span className="text-[10px] rounded border border-border px-1 text-muted-foreground">
                    {i.evidence} · n={i.sampleSize}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs">
                <p>{i.explanation}</p>
                <p className="mt-1 text-primary">Suggested action: {i.suggestedAction}</p>
                <p className="mt-1 text-[10px] text-muted-foreground">
                  {i.period} · metrics:{" "}
                  {Object.entries(i.metrics)
                    .map(([k, v]) => `${k}=${String(v)}`)
                    .join(" · ")}
                </p>
                <p className="text-[10px] text-muted-foreground">{i.limitations}</p>
              </CardContent>
            </Card>
          ))}
        </>
      )}

      {history?.ok && history.insights.length > 0 && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Insight history</CardTitle>
          </CardHeader>
          <CardContent className="max-h-56 space-y-0.5 overflow-y-auto text-[11px] text-muted-foreground">
            {history.insights.map((i) => (
              <p key={i.id}>
                {i.createdAt.slice(0, 16).replace("T", " ")} · [{i.kind}
                {i.aiUsed ? ` · ${i.provider}` : ""}] {i.title}
              </p>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
