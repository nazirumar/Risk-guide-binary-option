"use client";

/**
 * Phase 15 — Daily / weekly / monthly reviews + reusable templates (§11).
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  savePeriodReviewAction,
  listPeriodReviewsAction,
  saveReviewTemplateAction,
  deleteReviewTemplateAction,
} from "@/server/actions/journal15";

type ListRes = Awaited<ReturnType<typeof listPeriodReviewsAction>>;

const PRE_FIELDS = [
  "bias",
  "keyLevels",
  "instruments",
  "economicEvents",
  "sessions",
  "maxDailyRisk",
  "maxTrades",
  "strategyFocus",
  "readiness",
] as const;
const END_FIELDS = [
  "plansFollowed",
  "mistakesMade",
  "bestDecision",
  "worstDecision",
  "lessonsLearned",
  "riskLimitCompliance",
  "overallAssessment",
] as const;

export function JournalDailyReviewClient() {
  const [data, setData] = useState<ListRes | null>(null);
  const [kind, setKind] = useState<"DAILY" | "WEEKLY" | "MONTHLY">("DAILY");
  const [periodStart, setPeriodStart] = useState(new Date().toISOString().slice(0, 10));
  const [status, setStatus] = useState<"DRAFT" | "COMPLETED">("DRAFT");
  const [pre, setPre] = useState<Record<string, string>>({
    bias: "",
    keyLevels: "",
    instruments: "",
    economicEvents: "",
    sessions: "",
    maxDailyRisk: "",
    maxTrades: "",
    strategyFocus: "",
    readiness: "READY",
  });
  const [end, setEnd] = useState<Record<string, string>>({
    plansFollowed: "",
    mistakesMade: "",
    bestDecision: "",
    worstDecision: "",
    lessonsLearned: "",
    riskLimitCompliance: "YES",
    overallAssessment: "NEUTRAL",
  });
  const [templateName, setTemplateName] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setData(await listPeriodReviewsAction({}));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (): Promise<void> => {
    const endOfPeriod = (k: string, start: string): string => {
      const d = new Date(`${start}T00:00:00Z`);
      if (k === "WEEKLY") d.setUTCDate(d.getUTCDate() + 6);
      else if (k === "MONTHLY") (d.setUTCMonth(d.getUTCMonth() + 1), d.setUTCDate(0));
      return d.toISOString().slice(0, 10);
    };
    const num = (v: string): number | null => (v === "" ? null : Number(v));
    const res = await savePeriodReviewAction({
      kind,
      periodStart,
      periodEnd: endOfPeriod(kind, periodStart),
      status,
      preMarket: {
        bias: pre.bias,
        keyLevels: pre.keyLevels,
        instruments: pre.instruments
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        economicEvents: pre.economicEvents,
        sessions: pre.sessions
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
        maxDailyRisk: num(pre.maxDailyRisk),
        maxTrades: num(pre.maxTrades) == null ? null : Number(pre.maxTrades),
        strategyFocus: pre.strategyFocus,
        readiness: pre.readiness,
      },
      endReview: end as never,
      templateId: undefined,
    });
    setMessage(res.message);
    void load();
  };

  const saveTemplate = async (): Promise<void> => {
    if (!templateName) {
      setMessage("Template needs a name.");
      return;
    }
    const res = await saveReviewTemplateAction({ name: templateName, kind, payload: { pre, end } });
    setMessage(res.message);
    void load();
  };

  const applyTemplate = (payload: unknown): void => {
    const p = payload as { pre?: Record<string, string>; end?: Record<string, string> };
    if (p.pre) setPre((prev) => ({ ...prev, ...p.pre }));
    if (p.end) setEnd((prev) => ({ ...prev, ...p.end }));
    setMessage("Template applied.");
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Daily / weekly / monthly review (§11)</h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-journal">
          ← Journal
        </a>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">New review record</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <div className="flex flex-wrap gap-2 items-end">
            <div>
              <Label className="text-[10px]">Kind</Label>
              <select
                aria-label="Review kind"
                className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
                value={kind}
                onChange={(e) => setKind(e.target.value as typeof kind)}
              >
                <option value="DAILY">Daily</option>
                <option value="WEEKLY">Weekly</option>
                <option value="MONTHLY">Monthly</option>
              </select>
            </div>
            <div>
              <Label className="text-[10px]">Period start</Label>
              <Input
                className="h-8 w-36"
                type="date"
                value={periodStart}
                onChange={(e) => setPeriodStart(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-[10px]">Status</Label>
              <select
                aria-label="Status"
                className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
                value={status}
                onChange={(e) => setStatus(e.target.value as typeof status)}
              >
                <option value="DRAFT">Draft</option>
                <option value="COMPLETED">Completed</option>
              </select>
            </div>
            <Button size="sm" onClick={() => void save()}>
              Save review
            </Button>
          </div>
          <details open>
            <summary className="cursor-pointer font-semibold">
              Pre-market / pre-period (§11)
            </summary>
            <div className="mt-1 grid gap-1 md:grid-cols-3">
              {PRE_FIELDS.map((f) => (
                <div key={f}>
                  <Label className="text-[10px]">
                    {f.replace(/([A-Z])/g, " $1").toLowerCase()}
                  </Label>
                  {["readiness", "instruments", "sessions"].includes(f) ? (
                    <select
                      aria-label={f}
                      className="flex h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
                      value={pre[f]}
                      onChange={(e) => setPre({ ...pre, [f]: e.target.value })}
                    >
                      {f === "readiness" ? (
                        ["READY", "PARTIAL", "NOT_READY"].map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))
                      ) : f === "instruments" ? (
                        <option value="">EURUSD, XAUUSD… (comma-sep)</option>
                      ) : (
                        ["ASIA", "LONDON", "NEW_YORK"].map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))
                      )}
                    </select>
                  ) : (
                    <Input
                      className="h-8 text-xs"
                      value={pre[f]}
                      onChange={(e) => setPre({ ...pre, [f]: e.target.value })}
                    />
                  )}
                </div>
              ))}
            </div>
          </details>
          <details open>
            <summary className="cursor-pointer font-semibold">End of day / period (§11)</summary>
            <div className="mt-1 grid gap-1 md:grid-cols-3">
              {END_FIELDS.map((f) => (
                <div key={f}>
                  <Label className="text-[10px]">
                    {f.replace(/([A-Z])/g, " $1").toLowerCase()}
                  </Label>
                  {["riskLimitCompliance", "overallAssessment"].includes(f) ? (
                    <select
                      aria-label={f}
                      className="flex h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
                      value={end[f]}
                      onChange={(e) => setEnd({ ...end, [f]: e.target.value })}
                    >
                      {f === "riskLimitCompliance"
                        ? ["YES", "NO", "PARTLY"].map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))
                        : ["GREAT", "GOOD", "NEUTRAL", "POOR", "TERRIBLE"].map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))}
                    </select>
                  ) : (
                    <Input
                      className="h-8 text-xs"
                      value={end[f]}
                      onChange={(e) => setEnd({ ...end, [f]: e.target.value })}
                    />
                  )}
                </div>
              ))}
            </div>
          </details>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">Reusable templates (§11)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <div className="flex gap-1">
            <Input
              className="h-8 text-xs"
              placeholder="template name"
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
            />
            <Button size="sm" variant="outline" onClick={() => void saveTemplate()}>
              Save current fields as template
            </Button>
          </div>
          {data?.ok &&
            data.templates.map((t) => (
              <div key={t.id} className="flex items-center gap-2">
                <b>{t.name}</b> <span className="text-muted-foreground">({t.kind})</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11px]"
                  onClick={() => applyTemplate(t.payload)}
                >
                  Apply
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11px] text-red-600"
                  onClick={() =>
                    void (async () => {
                      const r = await deleteReviewTemplateAction({ templateId: t.id });
                      setMessage(r.message);
                      void load();
                    })()
                  }
                >
                  Delete
                </Button>
              </div>
            ))}
        </CardContent>
      </Card>

      {data?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">History</CardTitle>
          </CardHeader>
          <CardContent className="max-h-64 space-y-0.5 overflow-y-auto text-[11px] text-muted-foreground">
            {data.records.map((r) => (
              <p key={r.id}>
                {r.kind} · {r.periodStart} → {r.periodEnd} · <b>{r.status}</b> · updated{" "}
                {r.updatedAt.slice(0, 10)}
              </p>
            ))}
            {data.records.length === 0 && <p>No review records yet.</p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
