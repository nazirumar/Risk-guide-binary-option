"use client";

/**
 * Phase 15 — Personal trading rulebook (§12). Behavioral reminders +
 * planner links; HARD risk limits remain the authoritative RiskProfile engine.
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getRulebookAction, saveRulebookAction } from "@/server/actions/journal15";

type Res = Awaited<ReturnType<typeof getRulebookAction>>;

export function JournalRulebookClient() {
  const [data, setData] = useState<Res | null>(null);
  const [fields, setFields] = useState({
    maxRiskPerTrade: "",
    maxDailyLoss: "",
    maxTradesPerDay: "",
    preferredSessions: "LONDON, NEW_YORK",
    minRR: "",
    requireConfirmation: false,
    requireHtfAlignment: false,
    requireStopLoss: true,
    requireJournalReview: false,
    restrictedStart: "22",
    restrictedEnd: "6",
    restrictedLabel: "overnight",
  });
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await getRulebookAction();
    setData(res);
    if (res.ok && res.rulebook) {
      const rb = res.rulebook;
      setFields((prev) => ({
        ...prev,
        maxRiskPerTrade: rb.maxRiskPerTrade != null ? String(rb.maxRiskPerTrade) : "",
        maxDailyLoss: rb.maxDailyLoss != null ? String(rb.maxDailyLoss) : "",
        maxTradesPerDay: rb.maxTradesPerDay != null ? String(rb.maxTradesPerDay) : "",
        preferredSessions: rb.preferredSessions.join(", ") || prev.preferredSessions,
        minRR: rb.minRR != null ? String(rb.minRR) : "",
        requireConfirmation: rb.requireConfirmation,
        requireHtfAlignment: rb.requireHtfAlignment,
        requireStopLoss: rb.requireStopLoss,
        requireJournalReview: rb.requireJournalReview,
      }));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (): Promise<void> => {
    setBusy(true);
    const num = (v: string): number | null => (v === "" ? null : Number(v));
    const res = await saveRulebookAction({
      maxRiskPerTrade: num(fields.maxRiskPerTrade),
      maxDailyLoss: num(fields.maxDailyLoss),
      maxTradesPerDay: num(fields.maxTradesPerDay) == null ? null : Number(fields.maxTradesPerDay),
      preferredSessions: fields.preferredSessions
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
      restrictedPeriods: [
        {
          label: fields.restrictedLabel,
          startHourUtc: Number(fields.restrictedStart),
          endHourUtc: Number(fields.restrictedEnd),
        },
      ],
      minRR: num(fields.minRR),
      requireConfirmation: fields.requireConfirmation,
      requireHtfAlignment: fields.requireHtfAlignment,
      requireStopLoss: fields.requireStopLoss,
      requireJournalReview: fields.requireJournalReview,
      linkedRiskProfileId: data?.ok && data.linkedRiskProfile ? data.linkedRiskProfile.id : null,
      note: "",
    });
    setBusy(false);
    setMessage(res.message);
    void load();
  };

  const rb = data?.ok ? data.rulebook : null;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Trading rulebook (§12)</h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-journal">
          ← Journal
        </a>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      {data?.ok && data.linkedRiskProfile && (
        <div className="rounded-md border border-blue-600/40 bg-blue-600/5 px-3 py-2 text-xs text-blue-800">
          Authoritative RiskProfile engine: risk {data.linkedRiskProfile.riskPerTradePercent}%/trade
          · max daily loss {data.linkedRiskProfile.maxDailyLossPercent}% — hard restrictions remain
          there (§12); this rulebook records personal reminders and is advisory.
        </div>
      )}

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">
            Personal rules {rb ? `(current v${rb.currentVersion})` : ""}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <div className="grid gap-2 md:grid-cols-4">
            <div>
              <Label className="text-[10px]">Max risk %/trade</Label>
              <Input
                className="h-8"
                type="number"
                value={fields.maxRiskPerTrade}
                onChange={(e) => setFields({ ...fields, maxRiskPerTrade: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-[10px]">Max daily loss %</Label>
              <Input
                className="h-8"
                type="number"
                value={fields.maxDailyLoss}
                onChange={(e) => setFields({ ...fields, maxDailyLoss: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-[10px]">Max trades/day</Label>
              <Input
                className="h-8"
                type="number"
                value={fields.maxTradesPerDay}
                onChange={(e) => setFields({ ...fields, maxTradesPerDay: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-[10px]">Min RR</Label>
              <Input
                className="h-8"
                type="number"
                step="0.1"
                value={fields.minRR}
                onChange={(e) => setFields({ ...fields, minRR: e.target.value })}
              />
            </div>
            <div className="md:col-span-2">
              <Label className="text-[10px]">Preferred sessions (comma-sep)</Label>
              <Input
                className="h-8"
                value={fields.preferredSessions}
                onChange={(e) => setFields({ ...fields, preferredSessions: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-[10px]">Restricted from (UTC h)</Label>
              <Input
                className="h-8"
                type="number"
                value={fields.restrictedStart}
                onChange={(e) => setFields({ ...fields, restrictedStart: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-[10px]">Restricted to (UTC h)</Label>
              <Input
                className="h-8"
                type="number"
                value={fields.restrictedEnd}
                onChange={(e) => setFields({ ...fields, restrictedEnd: e.target.value })}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            {(
              [
                ["requireConfirmation", "Required setup confirmation"],
                ["requireHtfAlignment", "Required HTF alignment"],
                ["requireStopLoss", "Required stop loss"],
                ["requireJournalReview", "Required journal review before new trades"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-1 text-[11px]">
                <input
                  type="checkbox"
                  checked={fields[k]}
                  onChange={(e) => setFields({ ...fields, [k]: e.target.checked })}
                />{" "}
                {label}
              </label>
            ))}
          </div>
          <Button size="sm" onClick={() => void save()} disabled={busy}>
            {rb ? "Update rulebook (new version)" : "Create rulebook"}
          </Button>
        </CardContent>
      </Card>

      {rb && rb.versions.length > 0 && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Version history (immutable snapshots)</CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-muted-foreground">
            {rb.versions.map((v) => (
              <p key={v.id}>
                v{v.versionNumber} · {v.createdAt.slice(0, 16).replace("T", " ")}{" "}
                {v.note ? `— ${v.note}` : ""}
              </p>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
