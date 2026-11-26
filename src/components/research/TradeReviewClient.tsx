"use client";

/**
 * Phase 12 — Visual trade review (spec §18): open a Phase 11 backtest trade,
 * inspect candles + entry/exit/SL/TP markers + as-of-entry structure/liquidity/
 * FVG context, step the trade window, and record a structured review note.
 */
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ResearchChart,
  type ChartLevel,
  type ChartMarker,
  type ChartZone,
} from "@/components/research/ResearchChart";
import {
  getTradeReviewAction,
  createNoteAction,
  listNotesAction,
  deleteNoteAction,
} from "@/server/actions/research";
import type { Candle } from "@/lib/backtesting/types";
import { RESEARCH_TAGS } from "@/lib/research/types";

const CHECKLIST = [
  "Was the entry valid according to strategy rules?",
  "Was risk respected (size vs SL distance)?",
  "Was execution realistic (spread/slippage/commission)?",
  "Was the exit consistent with the strategy?",
  "What evidence was present at entry?",
  "What could be improved?",
];

export function TradeReviewClient() {
  const params = useSearchParams();
  const runId = params?.get("runId") ?? "";
  const seq = Number(params?.get("seq") ?? "-1");
  const [data, setData] = useState<Awaited<ReturnType<typeof getTradeReviewAction>> | null>(null);
  const [viewOffset, setViewOffset] = useState(0); // stepping window (§18)
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [tags, setTags] = useState<string[]>([]);
  const [notes, setNotes] = useState<{ id: string; body: string; tags: string[] }[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!runId || Number.isNaN(seq) || seq < 0) {
      setMessage("Open a trade from a backtest results page (runId + seq required).");
      return;
    }
    const res = await getTradeReviewAction({ runId, seq });
    setData(res);
    if (res.ok) {
      setNotes(res.notes as typeof notes);
    }
  }, [runId, seq]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return <div className="p-6 text-sm">{message ?? "Loading trade…"}</div>;
  if (!data.ok) return <div className="p-6 text-sm text-red-700">{data.message}</div>;

  const t = data.trade;
  const candles = data.candles as Candle[];
  // Visible window: all candles, or a 120-candle slice stepping forward (§18).
  const windowSize = 120;
  const visible =
    viewOffset === 0
      ? candles
      : candles.slice(
          Math.max(0, data.entryIndex + viewOffset),
          Math.max(0, data.entryIndex + viewOffset) + windowSize,
        );

  const levels: ChartLevel[] = [];
  if (t.stopLoss != null)
    levels.push({ price: t.stopLoss, label: "SL", color: "#f87171", dashed: true });
  if (t.takeProfit != null)
    levels.push({ price: t.takeProfit, label: "TP", color: "#4ade80", dashed: true });
  for (const l of data.context.liquidityLevels) {
    levels.push({
      price: l.price,
      label: l.label + (l.swept ? " (swept)" : ""),
      color: l.swept ? "#6b7280" : "#94a3b8",
      dashed: true,
    });
  }
  const zones: ChartZone[] = data.context.fvgs.map((g) => ({
    startTime: g.formedTime,
    endTime: candles[candles.length - 1]?.time ?? g.formedTime,
    top: g.top,
    bottom: g.bottom,
    color: g.direction === "LONG" ? "#22c55e" : "#ef4444",
    opacity: 0.15,
    label: `FVG ${g.status}`,
  }));
  const markers: ChartMarker[] = [
    {
      time: new Date(t.entryTime).getTime(),
      price: t.entryPrice,
      kind: t.direction === "LONG" ? "ENTRY_LONG" : "ENTRY_SHORT",
      label: `entry ${t.volumeLots} lots`,
    },
  ];
  if (t.exitTime && t.exitPrice != null) {
    markers.push({
      time: new Date(t.exitTime).getTime(),
      price: t.exitPrice,
      kind: "EXIT",
      label: `${t.exitReason} ${t.profit >= 0 ? "+" : ""}${t.profit}`,
    });
  }

  const saveReview = async () => {
    const body =
      CHECKLIST.filter((q) => answers[q])
        .map((q) => `${q}\n→ ${answers[q]}`)
        .join("\n\n") || "(empty review)";
    const res = await createNoteAction({
      datasetId: data.dataset.id,
      symbol: data.dataset.symbol,
      timeframe: data.dataset.timeframe as "M15",
      anchorType: "TRADE",
      anchor: {
        time: null,
        price: null,
        time2: null,
        tradeId: `${runId}:${seq}`,
        replaySessionId: null,
      },
      body,
      tags,
      tradeRunId: runId,
      tradeSeq: seq,
    });
    setMessage(res.message);
    if (res.ok) await load();
  };

  return (
    <div className="space-y-3 p-3 md:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold">
          Trade review — {data.strategy.name} #{t.seq}
        </h1>
        <span
          className={`rounded border px-2 py-0.5 text-xs ${t.profit >= 0 ? "border-emerald-600/40 text-emerald-700" : "border-red-600/40 text-red-700"}`}
        >
          {t.direction} {t.volumeLots} lots · {t.profit >= 0 ? "+" : ""}
          {t.profit} ({t.rMultiple ?? "n/a"}R)
        </span>
        <nav className="ml-auto flex gap-3 text-sm">
          <Link className="text-primary underline" href={`/app/forex-backtesting/results/${runId}`}>
            ← Backtest results
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      <Card>
        <CardContent className="py-2">
          <ResearchChart
            candles={visible}
            height={400}
            levels={levels}
            zones={zones}
            markers={markers}
            symbol={`${data.dataset.symbol} ${data.dataset.timeframe}`}
          />
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <Button
              size="sm"
              variant="ghost"
              disabled={viewOffset >= 0}
              onClick={() => setViewOffset(0)}
            >
              Full window
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={viewOffset <= -windowSize}
              onClick={() => setViewOffset(viewOffset - windowSize)}
            >
              ◀ Back {windowSize}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={
                viewOffset === 0 || data.entryIndex + viewOffset + windowSize >= candles.length
              }
              onClick={() => setViewOffset(Math.min(0, viewOffset + windowSize))}
            >
              Forward {windowSize} ▶
            </Button>
            <span className="text-muted-foreground">
              Entry {t.entryPrice} @ {t.entryTime.slice(0, 16).replace("T", " ")} → exit{" "}
              {t.exitPrice ?? "—"} {t.exitTime?.slice(0, 16).replace("T", " ") ?? ""} ·{" "}
              {t.exitReason} · costs{" "}
              {((t.commission + t.swap + t.spreadCost + t.slippageCost) as number).toFixed(2)} ·{" "}
              {t.entryReason}
            </span>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardContent className="space-y-2 py-3 text-sm">
            <p className="text-xs font-semibold">Review checklist (§18)</p>
            {CHECKLIST.map((q) => (
              <div key={q}>
                <Label className="text-xs text-muted-foreground">{q}</Label>
                <Input
                  value={answers[q] ?? ""}
                  onChange={(e) => setAnswers({ ...answers, [q]: e.target.value })}
                  placeholder="Your assessment…"
                />
              </div>
            ))}
            <div className="flex flex-wrap gap-1">
              {RESEARCH_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`rounded border px-1.5 py-0.5 text-[10px] ${tags.includes(tag) ? "border-primary bg-primary/10" : "border-border"}`}
                  onClick={() =>
                    setTags((p) => (p.includes(tag) ? p.filter((x) => x !== tag) : [...p, tag]))
                  }
                >
                  {tag}
                </button>
              ))}
            </div>
            <Button size="sm" onClick={() => void saveReview()}>
              Save review note
            </Button>
            <p className="text-[10px] text-muted-foreground">
              Review notes never change trade outcomes — they annotate, not alter (§18).
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-3 text-sm">
            <p className="text-xs font-semibold">Context as of ENTRY (no hindsight — §18)</p>
            <ul className="list-disc pl-4 text-xs text-muted-foreground">
              <li>
                Regime at entry: <b className="text-foreground">{data.context.structure.regime}</b>
              </li>
              <li>
                Confirmed structure events before entry:{" "}
                {data.context.structure.events.filter((e) => e.index <= data.entryIndex).length}
              </li>
              <li>
                Liquidity levels mapped: {data.context.liquidityLevels.length} (
                {data.context.liquidityLevels.filter((l) => l.swept).length} already swept)
              </li>
              <li>FVGs visible at entry: {data.context.fvgs.length}</li>
            </ul>
            <p className="mt-2 text-xs font-semibold">Recorded review notes ({notes.length})</p>
            <div className="max-h-36 space-y-1 overflow-y-auto">
              {notes.map((n) => (
                <div key={n.id} className="rounded border border-border/60 px-2 py-1 text-xs">
                  <span className="text-muted-foreground">{n.tags.join(", ")}</span>
                  <p className="whitespace-pre-line">{n.body}</p>
                  <button
                    type="button"
                    className="text-red-500"
                    onClick={() =>
                      void (async () => {
                        const res = await deleteNoteAction(n.id);
                        if (res.ok) setNotes((prev) => prev.filter((x) => x.id !== n.id));
                      })()
                    }
                  >
                    delete
                  </button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
