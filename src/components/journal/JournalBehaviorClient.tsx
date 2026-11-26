"use client";

/**
 * Phase 15 — Behavioral tracker + analytics (§5/§6). Private & optional.
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  behavioralAnalyticsAction,
  saveBehaviorLogAction,
  listBehaviorLogsAction,
} from "@/server/actions/journal15";
import {
  EMOTIONAL_STATES,
  MOTIVATIONS,
  DISCIPLINE_QUESTIONS,
  MIN_GROUP_SAMPLE,
} from "@/lib/journal/behavior";

type Analytics = Awaited<ReturnType<typeof behavioralAnalyticsAction>>;

const POSITIVE_QUESTIONS: Set<string> = new Set([
  "FOLLOWED_PLAN",
  "RESPECTED_STOP",
  "RESPECTED_RISK_LIMITS",
]);

export function JournalBehaviorClient() {
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof listBehaviorLogsAction>> | null>(null);
  const [tradeId, setTradeId] = useState("");
  const [timing, setTiming] = useState("AFTER_TRADE");
  const [emotion, setEmotion] = useState("");
  const [motivation, setMotivation] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [tags, setTags] = useState("");
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setAnalytics(await behavioralAnalyticsAction({ days: 90 }));
    setLogs(await listBehaviorLogsAction({ days: 60 }));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (): Promise<void> => {
    setBusy(true);
    const res = await saveBehaviorLogAction({
      tradeId: tradeId || null,
      timing,
      emotionalState: emotion || null,
      motivation: motivation || null,
      disciplineAnswers: DISCIPLINE_QUESTIONS.filter((q) => answers[q]).map((q) => ({
        question: q,
        answer: answers[q] === "UNSURE" ? "UNSURE" : answers[q] === "YES",
      })),
      tags: tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      notes,
      day: new Date().toISOString().slice(0, 10),
    });
    setBusy(false);
    setMessage(res.message);
    void load();
  };

  const r = analytics?.ok ? analytics.result : null;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Behavior &amp; psychology</h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-journal">
          ← Journal
        </a>
      </div>
      <p className="text-xs text-muted-foreground">
        Optional and strictly private (§5/§20). Observations are self-reports — not medical or
        psychological diagnoses. Analytics describe co-occurrence, never causation.
      </p>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">Record an entry (§5)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <div className="grid gap-2 md:grid-cols-4">
            <div>
              <Label className="text-[10px]">Trade id (optional)</Label>
              <Input
                className="h-8"
                value={tradeId}
                onChange={(e) => setTradeId(e.target.value)}
                placeholder="cuid…"
              />
            </div>
            <div>
              <Label className="text-[10px]">Timing</Label>
              <select
                aria-label="Timing"
                className="flex h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
                value={timing}
                onChange={(e) => setTiming(e.target.value)}
              >
                <option value="BEFORE_TRADE">Before trade</option>
                <option value="AFTER_TRADE">After trade</option>
                <option value="STANDALONE">Standalone</option>
              </select>
            </div>
            <div>
              <Label className="text-[10px]">Emotional state</Label>
              <select
                aria-label="Emotional state"
                className="flex h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
                value={emotion}
                onChange={(e) => setEmotion(e.target.value)}
              >
                <option value="">—</option>
                {EMOTIONAL_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-[10px]">Motivation</Label>
              <select
                aria-label="Motivation"
                className="flex h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
                value={motivation}
                onChange={(e) => setMotivation(e.target.value)}
              >
                <option value="">—</option>
                {MOTIVATIONS.map((m) => (
                  <option key={m} value={m}>
                    {m.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {DISCIPLINE_QUESTIONS.map((q) => (
              <label key={q} className="flex items-center gap-1 text-[10px]">
                {q.replace(/_/g, " ").toLowerCase()}
                <select
                  aria-label={q}
                  className="h-7 rounded border border-input bg-transparent px-1 text-[10px]"
                  value={answers[q] ?? ""}
                  onChange={(e) => setAnswers({ ...answers, [q]: e.target.value })}
                >
                  <option value="">—</option>
                  <option value="YES">{POSITIVE_QUESTIONS.has(q) ? "yes" : "no"}</option>
                  <option value="NO">{POSITIVE_QUESTIONS.has(q) ? "no" : "yes"}</option>
                  <option value="UNSURE">unsure</option>
                </select>
              </label>
            ))}
          </div>
          <div className="grid gap-2 md:grid-cols-[1fr_1fr_100px]">
            <Input
              className="h-8 text-xs"
              placeholder="custom tags (comma-sep)"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
            <Input
              className="h-8 text-xs"
              placeholder="notes (private)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <Button size="sm" onClick={() => void save()} disabled={busy}>
              Save
            </Button>
          </div>
        </CardContent>
      </Card>

      {r && (
        <>
          {r.issues.map((i, k) => (
            <div
              key={k}
              className="rounded-md border border-amber-600/40 bg-amber-600/5 px-3 py-2 text-xs text-amber-700"
            >
              {i}
            </div>
          ))}
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
            {r.disclaimer}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {(
              [
                ["Performance by emotional state (§6)", r.byEmotion],
                ["Performance by motivation (§6)", r.byMotivation],
                ["After consecutive losses (§6)", r.afterConsecutiveLosses],
                ["After consecutive wins (§6)", r.afterConsecutiveWins],
              ] as const
            ).map(([title, rows]) => (
              <Card key={title}>
                <CardHeader className="pb-1">
                  <CardTitle className="text-sm">{title}</CardTitle>
                </CardHeader>
                <CardContent className="overflow-x-auto text-xs">
                  {rows.length === 0 ? (
                    <p className="text-muted-foreground">
                      No linked data yet (min {MIN_GROUP_SAMPLE} linked trades per group).
                    </p>
                  ) : (
                    <table className="w-full">
                      <thead>
                        <tr className="text-left text-muted-foreground">
                          <th>Group</th>
                          <th>n</th>
                          <th>Win%</th>
                          <th>Avg R</th>
                          <th>Net</th>
                          <th>Plan%</th>
                          <th>Viol%</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((b) => (
                          <tr key={b.key}>
                            <td className="pr-2 font-semibold">{b.key}</td>
                            <td>{b.trades}</td>
                            <td>{b.winRatePercent ?? "—"}%</td>
                            <td>{b.averageR ?? "—"}</td>
                            <td
                              className={
                                Number(b.netPnl) >= 0 ? "text-emerald-600" : "text-red-600"
                              }
                            >
                              {b.netPnl ?? "—"}
                            </td>
                            <td>{b.planAdherenceRate ?? "—"}%</td>
                            <td>{b.ruleViolationRate ?? "—"}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {rows.some((b) => b.trades < MIN_GROUP_SAMPLE) && (
                    <p className="mt-1 text-[10px] text-amber-600">
                      Groups below {MIN_GROUP_SAMPLE} linked trades are anecdotal (marked
                      INSUFFICIENT_SAMPLE).
                    </p>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">Discipline summary (§6)</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-1 text-xs md:grid-cols-4">
              <p>
                Plan followed: <b>{r.discipline.followedPlanRate ?? "—"}%</b>
              </p>
              <p>
                Stop respected: <b>{r.discipline.stopRespectedRate ?? "—"}%</b>
              </p>
              <p>
                Risk limits respected: <b>{r.discipline.riskLimitsRespectedRate ?? "—"}%</b>
              </p>
              <p>
                Violation frequency: <b>{r.discipline.violationFrequency ?? "—"}%</b>
              </p>
              {r.planFollowed && (
                <p className="md:col-span-2">
                  Plan followed: net {r.planFollowed.netPnl} over {r.planFollowed.trades} trades
                </p>
              )}
              {r.planNotFollowed && (
                <p className="md:col-span-2">
                  Plan NOT followed: net {r.planNotFollowed.netPnl} over {r.planNotFollowed.trades}{" "}
                  trades
                </p>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {logs?.ok && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Recent entries (private)</CardTitle>
          </CardHeader>
          <CardContent className="max-h-52 space-y-0.5 overflow-y-auto text-[11px] text-muted-foreground">
            {logs.logs.map((l) => (
              <p key={l.id}>
                {l.createdAt.slice(0, 16).replace("T", " ")} · {l.timing} ·{" "}
                {l.emotionalState ?? "—"} · {l.motivation ?? "—"} · tags: {l.tags.join(", ") || "—"}
              </p>
            ))}
            {logs.logs.length === 0 && <p>No entries yet.</p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
