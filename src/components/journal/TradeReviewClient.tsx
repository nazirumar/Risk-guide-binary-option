"use client";

/**
 * Phase 15 — Trade review workspace (§3): summary, plan-vs-actual (§4),
 * execution quality (§8), 10-question workflow with drafts, mistakes (§7),
 * behavioral log (§5), attachments + evidence, corrections audit.
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  getJournalTradeAction,
  saveJournalReviewAction,
  saveBehaviorLogAction,
  addMistakeAction,
  classifyTradeExecutionAction,
  autoDetectMistakesAction,
} from "@/server/actions/journal15";
import { EMOTIONAL_STATES, MOTIVATIONS } from "@/lib/journal/behavior";
import { MISTAKE_TYPES } from "@/lib/journal/quality";

type Detail = Awaited<ReturnType<typeof getJournalTradeAction>>;

const QUESTIONS = [
  { key: "marketCondition", q: "1. What was the market condition?" },
  { key: "tradeIdea", q: "2. What was the trading idea?" },
  {
    key: "setupMetStrategy",
    q: "3. Did the setup meet strategy requirements?",
    choices: ["YES", "NO", "PARTLY", "UNSURE"],
  },
  {
    key: "entryCorrect",
    q: "4. Was the entry executed correctly?",
    choices: ["YES", "NO", "PARTLY", "UNSURE"],
  },
  {
    key: "stopRespected",
    q: "5. Was the stop loss respected?",
    choices: ["YES", "NO", "PARTLY", "UNSURE"],
  },
  {
    key: "targetFollowed",
    q: "6. Was the target followed?",
    choices: ["YES", "NO", "PARTLY", "UNSURE"],
  },
  {
    key: "partialsHandled",
    q: "7. Were partial exits handled correctly?",
    choices: ["YES", "NO", "NOT_APPLICABLE", "UNSURE"],
  },
  { key: "deviatedFromPlan", q: "8. Did you deviate from the plan?", choices: ["YES", "NO"] },
  { key: "improvements", q: "9. What could be improved?" },
  { key: "lessonRetained", q: "10. What lesson should be retained?" },
] as const;

export function TradeReviewClient({ tradeId }: { tradeId: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [answers, setAnswers] = useState<Record<string, string | boolean>>({});
  const [reviewNotes, setReviewNotes] = useState("");
  const [discipline, setDiscipline] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [emotion, setEmotion] = useState("");
  const [motivation, setMotivation] = useState("");
  const [mistakeType, setMistakeType] = useState("");
  const [mistakeNotes, setMistakeNotes] = useState("");

  const load = useCallback(async () => {
    const res = await getJournalTradeAction({ tradeId });
    setDetail(res);
    if (res.ok && res.review) {
      setAnswers({ ...(res.review.answers as Record<string, string | boolean>) });
      setReviewNotes(res.review.reviewNotes ?? "");
      setDiscipline(res.review.disciplineScore ?? null);
    }
  }, [tradeId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!detail) return <div className="p-6 text-sm">Loading…</div>;
  if (!detail.ok) return <div className="p-6 text-sm text-red-600">{detail.message}</div>;
  const t = detail.trade;
  const pc = detail.planComparison;
  const eq = detail.executionQuality;

  const saveReview = async (status: "DRAFT" | "COMPLETED"): Promise<void> => {
    setBusy(true);
    const res = await saveJournalReviewAction({
      tradeId,
      answers,
      reviewNotes,
      disciplineScore: discipline,
      status,
    });
    setBusy(false);
    setMessage(res.message);
    void load();
  };

  const classify = async (): Promise<void> => {
    setBusy(true);
    const res = await classifyTradeExecutionAction({ tradeId, persist: true });
    setBusy(false);
    if (res.ok)
      setMessage(
        `Execution quality: ${res.classification} (${res.score}/100) — see factors below.`,
      );
    else setMessage(res.message);
    void load();
  };

  const detect = async (): Promise<void> => {
    setBusy(true);
    const res = await autoDetectMistakesAction({ tradeId, persist: true });
    setBusy(false);
    if (res.ok)
      setMessage(
        res.detected.length > 0
          ? `Auto-detected ${res.detected.length} rule-based mistake(s).`
          : "No rule-based violations detected on the recorded evidence.",
      );
    void load();
  };

  const addBehavior = async (): Promise<void> => {
    setBusy(true);
    const res = await saveBehaviorLogAction({
      tradeId,
      timing: "AFTER_TRADE",
      emotionalState: emotion || null,
      motivation: motivation || null,
      disciplineAnswers:
        answers.deviatedFromPlan != null
          ? [
              {
                question: "FOLLOWED_PLAN",
                answer:
                  answers.deviatedFromPlan === "NO" || answers.deviatedFromPlan === true
                    ? false
                    : true,
              },
            ]
          : [],
      notes: "",
      day: new Date().toISOString().slice(0, 10),
    });
    setBusy(false);
    setMessage(res.message);
    void load();
  };

  const addMistake = async (): Promise<void> => {
    if (!mistakeType) {
      setMessage("Pick a mistake type.");
      return;
    }
    setBusy(true);
    const res = await addMistakeAction({
      tradeId,
      type: mistakeType,
      source: "MANUAL",
      notes: mistakeNotes,
      day: new Date().toISOString().slice(0, 10),
    });
    setBusy(false);
    setMessage(res.message);
    void load();
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">
          Trade review — {t.asset} {t.direction}
        </h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-journal">
          ← Journal
        </a>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      {/* Trade summary (§3) */}
      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">
            Trade summary{" "}
            {t.source !== "MANUAL" && (
              <span className="text-[10px] rounded border border-border px-1">{t.source}</span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-1 text-xs md:grid-cols-4">
          <p>
            Entry: <b>{t.entryPrice}</b> @{" "}
            {new Date(t.openedAt).toISOString().slice(0, 16).replace("T", " ")}
          </p>
          <p>
            Exit: <b>{t.exitPrice ?? "—"}</b>{" "}
            {t.exitAt ? `@ ${new Date(t.exitAt).toISOString().slice(0, 16).replace("T", " ")}` : ""}
          </p>
          <p>
            Volume: <b>{t.volumeLots}</b> lots · SL {t.stopLoss ?? "—"} · TP {t.takeProfit ?? "—"}
          </p>
          <p>
            Net:{" "}
            <b className={t.profitLoss >= 0 ? "text-emerald-600" : "text-red-600"}>
              {t.profitLoss}
            </b>{" "}
            {t.account.currency}
          </p>
          <p>
            R: <b>{t.rMultiple ?? "—"}</b> · planned risk {t.plannedRiskAmount ?? "—"} · actual{" "}
            {t.riskAmount ?? "—"}
          </p>
          <p>
            Session: <b>{t.session ?? "—"}</b> · close reason {t.closeReason ?? "—"}
          </p>
          <p>
            Commission {t.commission} · swap {t.swap} · spread {t.spreadPips ?? "—"}p · slippage{" "}
            {t.slippagePips ?? "—"}p
          </p>
          <p>
            Source: <b>{t.source}</b>
            {t.externalId ? ` (${t.externalId.slice(0, 18)})` : ""} — synced records are never
            overwritten (§17).
          </p>
        </CardContent>
      </Card>

      {/* Plan vs actual (§4) */}
      {pc && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Plan vs actual execution (§4 — objective comparisons)
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            <p>
              Plan adherence: <b>{pc.planAdherenceScore ?? "—"}%</b> ({pc.cleanFields}/
              {pc.checkedFields} fields clean)
            </p>
            {pc.deviations.map((d, i) => (
              <p key={i} className="text-amber-600">
                {d.code}: {d.field} planned {String(d.planned)} → actual {String(d.actual)}
                {d.magnitudePct != null ? ` (${d.magnitudePct}%)` : ""}
              </p>
            ))}
            {pc.deviations.length === 0 && (
              <p className="text-emerald-600">
                Executed within the planned tolerance on every checked field.
              </p>
            )}
            <p className="mt-1 text-[10px] text-muted-foreground">{pc.note}</p>
          </CardContent>
        </Card>
      )}
      {!pc && (
        <Card>
          <CardContent className="py-2 text-xs text-muted-foreground">
            No TradePlan found for this symbol before entry — create plans in the Trade Planner (§4)
            to enable objective plan-vs-actual comparison.
          </CardContent>
        </Card>
      )}

      {/* Execution quality (§8) */}
      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">Execution quality (§8 — outcome-independent)</CardTitle>
        </CardHeader>
        <CardContent className="text-xs">
          {eq ? (
            <p>
              Classification: <b>{eq.classification}</b> ({eq.score}/100)
            </p>
          ) : (
            <p className="text-muted-foreground">Not classified yet.</p>
          )}
          <Button
            size="sm"
            variant="outline"
            className="mt-1"
            onClick={() => void classify()}
            disabled={busy}
          >
            Classify / re-classify
          </Button>
          <p className="mt-1 text-[10px] text-muted-foreground">{eq?.note}</p>
        </CardContent>
      </Card>

      {/* 10-question workflow (§3) */}
      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-sm">
            Structured review workflow (§3 — drafts allowed)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          {QUESTIONS.map((q) => (
            <div key={q.key} className="grid gap-1 md:grid-cols-[1fr_260px]">
              <div>
                <Label className="text-[11px]">{q.q}</Label>
                {"choices" in q && q.choices ? (
                  <select
                    aria-label={q.q}
                    className="mt-1 flex h-8 w-full max-w-[260px] rounded-md border border-input bg-transparent px-2 text-xs"
                    value={String(answers[q.key] ?? "")}
                    onChange={(e) => setAnswers({ ...answers, [q.key]: e.target.value })}
                  >
                    <option value="">—</option>
                    {q.choices.map((c) => (
                      <option key={c} value={c}>
                        {c.replace(/_/g, " ")}
                      </option>
                    ))}
                  </select>
                ) : (
                  <textarea
                    aria-label={q.q}
                    className="mt-1 flex min-h-[54px] w-full rounded-md border border-input bg-transparent px-2 py-1 text-xs"
                    value={String(answers[q.key] ?? "")}
                    onChange={(e) => setAnswers({ ...answers, [q.key]: e.target.value })}
                  />
                )}
              </div>
            </div>
          ))}
          <div className="grid gap-2 md:grid-cols-[160px_1fr]">
            <div>
              <Label className="text-[11px]">Discipline score 0-100</Label>
              <Input
                type="number"
                min={0}
                max={100}
                value={discipline ?? ""}
                onChange={(e) =>
                  setDiscipline(e.target.value === "" ? null : Number(e.target.value))
                }
              />
            </div>
            <div>
              <Label className="text-[11px]">Review notes</Label>
              <Input value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} />
            </div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void saveReview("COMPLETED")} disabled={busy}>
              Complete review
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void saveReview("DRAFT")}
              disabled={busy}
            >
              Save draft
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Mistakes (§7) + behavior (§5) + attachments */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Mistakes (§7 — AUTO vs MANUAL separated)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex flex-wrap gap-1">
              <Button size="sm" variant="outline" onClick={() => void detect()} disabled={busy}>
                Run rule-based detection
              </Button>
            </div>
            {detail.mistakes.map((m) => (
              <p key={m.id}>
                <span
                  className={`rounded px-1 text-[10px] ${m.source === "AUTO" ? "bg-blue-600/10 text-blue-700" : "bg-amber-600/10 text-amber-700"}`}
                >
                  {m.source}
                </span>{" "}
                <b>{m.type}</b> ({m.category}){" "}
                {m.evidence && <span className="text-muted-foreground">— {m.evidence}</span>}
              </p>
            ))}
            <div className="grid grid-cols-[1fr_100px] gap-1">
              <select
                aria-label="Mistake type"
                className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
                value={mistakeType}
                onChange={(e) => setMistakeType(e.target.value)}
              >
                <option value="">— declare a mistake (manual) —</option>
                {MISTAKE_TYPES.map((m) => (
                  <option key={m} value={m}>
                    {m.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
              <Button size="sm" variant="outline" onClick={() => void addMistake()} disabled={busy}>
                Add
              </Button>
            </div>
            <Input
              className="h-8 text-xs"
              placeholder="notes"
              value={mistakeNotes}
              onChange={(e) => setMistakeNotes(e.target.value)}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Behavioral log (§5 — private &amp; optional)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="grid grid-cols-2 gap-1">
              <select
                aria-label="Emotional state"
                className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
                value={emotion}
                onChange={(e) => setEmotion(e.target.value)}
              >
                <option value="">— emotional state —</option>
                {EMOTIONAL_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <select
                aria-label="Motivation"
                className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
                value={motivation}
                onChange={(e) => setMotivation(e.target.value)}
              >
                <option value="">— motivation —</option>
                {MOTIVATIONS.map((m) => (
                  <option key={m} value={m}>
                    {m.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </div>
            <Button size="sm" variant="outline" onClick={() => void addBehavior()} disabled={busy}>
              Save behavioral entry
            </Button>
            {detail.behavior.map((b) => (
              <p key={b.id}>
                {b.emotionalState ?? "—"} · {b.motivation ?? "—"} · {b.timing}
              </p>
            ))}
            <p className="text-[10px] text-muted-foreground">
              Not medical/psychological diagnoses — private research notes only.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Attachments (§16) + corrections audit */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Evidence &amp; attachments (§16)</CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            {detail.attachments.map((a) => (
              <p key={a.id}>
                <b>{a.kind}</b> · {a.originalName ?? a.mimeType} · {(a.sizeBytes / 1024).toFixed(0)}{" "}
                KB {a.caption ? `— ${a.caption}` : ""}
              </p>
            ))}
            {detail.attachments.length === 0 && (
              <p className="text-muted-foreground">
                No attachments — upload via the Phase 5 trade drawer
                (entry/exit/HTF/LTF/before/after kinds).
              </p>
            )}
            <p className="mt-1 text-[10px] text-muted-foreground">
              Secure storage + ownership-checked access (Phase 5 infrastructure, reused §16).
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Correction audit (§2 — originals never overwritten)
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs">
            {detail.corrections.map((c) => (
              <p key={c.id}>
                {new Date(c.createdAt).toISOString().slice(0, 16).replace("T", " ")} — fields:{" "}
                {c.changedFields.join(", ")} {c.note && `— ${c.note}`}
              </p>
            ))}
            {detail.corrections.length === 0 && (
              <p className="text-muted-foreground">No corrections recorded.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
