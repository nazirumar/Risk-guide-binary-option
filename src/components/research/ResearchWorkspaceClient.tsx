"use client";

/**
 * Phase 12 — Research charting workspace (spec §3/§6/§7–§12/§15/§16/§19).
 * Multi-timeframe layouts (1/2/4) with a synced visible range; structure,
 * liquidity, FVG, order-block and session overlays computed SERVER-side;
 * drawing toolbar persisted per user/dataset/timeframe; research notes with
 * tags; premium/discount dealing range from selected candles.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ResearchChart,
  type ChartBand,
  type ChartDrawing,
  type ChartLabel,
  type ChartLevel,
  type ChartPoint,
  type ChartZone,
} from "@/components/research/ResearchChart";
import {
  getChartDataAction,
  getMtfDataAction,
  analyzeMarketAction,
  buildRangeAction,
  createDrawingAction,
  listDrawingsAction,
  deleteDrawingAction,
  createNoteAction,
  listNotesAction,
  deleteNoteAction,
  researchDashboardAction,
} from "@/server/actions/research";
import { TIMEFRAMES, type Candle, type Timeframe } from "@/lib/backtesting/types";
import { RESEARCH_TAGS } from "@/lib/research/types";
import type { DealingRange } from "@/lib/research/types";

interface DatasetRow {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  candleCount: number;
}

const TOOLS = [
  "HLINE",
  "TRENDLINE",
  "RAY",
  "RECT",
  "ZONE",
  "TEXT",
  "ARROW",
  "FIB_RETRACE",
  "FIB_EXTEND",
  "RR_BOX",
] as const;

export function ResearchWorkspaceClient() {
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [datasetId, setDatasetId] = useState("");
  const [layout, setLayout] = useState<1 | 2 | 4>(1);
  const [panelTimeframes, setPanelTimeframes] = useState<Timeframe[]>(["M15", "H1", "H4", "M5"]);
  const [chartData, setChartData] = useState<
    Record<string, { candles: Candle[]; total: number; method: string | null }>
  >({});
  const [analysis, setAnalysis] = useState<Awaited<ReturnType<typeof analyzeMarketAction>> | null>(
    null,
  );
  const [toggles, setToggles] = useState({
    swings: true,
    structure: true,
    liquidity: true,
    fvg: true,
    orderBlocks: true,
    sessions: true,
  });
  const [drawings, setDrawings] = useState<ChartDrawing[]>([]);
  const [tool, setTool] = useState<string | null>(null);
  const [notes, setNotes] = useState<
    { id: string; body: string; tags: string[]; createdAt: string }[]
  >([]);
  const [noteBody, setNoteBody] = useState("");
  const [noteTags, setNoteTags] = useState<string[]>([]);
  const [selectedAnchorHigh, setSelectedAnchorHigh] = useState<ChartPoint | null>(null);
  const [selectedAnchorLow, setSelectedAnchorLow] = useState<ChartPoint | null>(null);
  const [dealingRange, setDealingRange] = useState<DealingRange | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [syncRange, setSyncRange] = useState<{ start: number; end: number } | null>(null);

  const loadInitial = useCallback(async () => {
    const dash = await researchDashboardAction();
    if (dash.ok) {
      setDatasets(dash.datasets as DatasetRow[]);
      if (dash.datasets.length > 0 && !datasetId) setDatasetId(dash.datasets[0].id);
    }
  }, [datasetId]);

  useEffect(() => {
    void loadInitial();
  }, []);

  // Load per-panel data (native timeframe from the dataset, others aggregated §6).
  const loadPanel = useCallback(
    async (tf: Timeframe, dsId: string): Promise<void> => {
      const dataset = (datasets as DatasetRow[]).find((d) => d.id === dsId);
      const source = (dataset?.timeframe ?? "M15") as Timeframe;
      if (tf === source) {
        const res = await getChartDataAction({ datasetId: dsId, startIndex: 0, count: 500 });
        if (res.ok)
          setChartData((prev) => ({
            ...prev,
            [tf]: { candles: res.candles as Candle[], total: res.total, method: null },
          }));
      } else {
        const res = await getMtfDataAction({
          datasetId: dsId,
          targetTimeframe: tf,
          startIndex: 0,
          count: 300,
        });
        if (res.ok)
          setChartData((prev) => ({
            ...prev,
            [tf]: { candles: res.candles as Candle[], total: res.total, method: res.method },
          }));
        else
          setMessage(
            res.message ?? "Timeframe unavailable — upload that dataset (nothing is fabricated).",
          );
      }
    },
    [datasets],
  );

  useEffect(() => {
    if (!datasetId) return;
    void (async () => {
      const tfs = panelTimeframes.slice(0, layout);
      await Promise.all(tfs.map((tf) => loadPanel(tf, datasetId)));
      const res = await analyzeMarketAction({ datasetId, endIndex: 60_000 });
      if (res.ok) setAnalysis(res);
      else setMessage(res.message);
      const dl = await listDrawingsAction({
        datasetId,
        timeframe: (datasets.find((d) => d.id === datasetId)?.timeframe ?? "M15") as Timeframe,
      });
      if (dl.ok) setDrawings(dl.drawings as ChartDrawing[]);
      const nl = await listNotesAction({ datasetId });
      if (nl.ok) setNotes(nl.notes as typeof notes);
    })();
  }, [datasetId, layout]);

  const analysisTyped = useMemo(() => (analysis && analysis.ok ? analysis : null), [analysis]);

  const buildOverlays = useCallback(
    (tf: Timeframe) => {
      const levels: ChartLevel[] = [];
      const zones: ChartZone[] = [];
      const labels: ChartLabel[] = [];
      const bands: ChartBand[] = [];
      const data = chartData[tf];
      if (!data || !analysisTyped) return { levels, zones, labels, bands };
      const candles = data.candles;
      const t0 = candles[0]?.time ?? 0;
      const t1 = candles[candles.length - 1]?.time ?? t0 + 1;
      if (toggles.liquidity) {
        for (const l of analysisTyped.liquidity.levels.slice(0, 20)) {
          levels.push({
            price: l.price,
            label: l.label + (l.swept ? " (swept)" : ""),
            color: l.swept ? "#6b7280" : l.side === "BUY" ? "#f87171" : "#4ade80",
            dashed: l.swept,
          });
        }
      }
      if (toggles.structure) {
        for (const s of analysisTyped.structure.swings.slice(-14)) {
          labels.push({
            time: s.time,
            price: s.price,
            text: s.label ?? s.kind,
            color: s.kind === "HIGH" ? "#f87171" : "#4ade80",
          });
        }
        for (const e of analysisTyped.structure.events.slice(-8)) {
          const time = (e as unknown as { time?: number }).time ?? t0;
          labels.push({
            time,
            price: e.level,
            text: e.kind,
            color: e.direction === "LONG" ? "#22c55e" : "#ef4444",
          });
        }
        labels.push({
          time: t1,
          price: candles[candles.length - 1]?.close ?? 0,
          text: analysisTyped.structure.regime,
          color: "#38bdf8",
        });
      }
      if (toggles.fvg) {
        for (const g of analysisTyped.fvg.slice(-12)) {
          zones.push({
            startTime: g.formedTime,
            endTime: t1,
            top: g.top,
            bottom: g.bottom,
            color: g.direction === "LONG" ? "#22c55e" : "#ef4444",
            opacity: g.status === "FILLED" ? 0.08 : g.status === "PARTIAL" ? 0.14 : 0.2,
            label: `FVG ${g.status}${g.status === "PARTIAL" ? ` ${(g.filledRatio * 100).toFixed(0)}%` : ""}`,
          });
        }
      }
      if (toggles.orderBlocks) {
        for (const b of analysisTyped.orderBlocks.slice(-10)) {
          zones.push({
            startTime: b.formedTime,
            endTime: t1,
            top: b.top,
            bottom: b.bottom,
            color: b.isBreaker ? "#fbbf24" : b.kind === "BULLISH" ? "#22c55e" : "#ef4444",
            opacity: b.status === "ACTIVE" ? 0.22 : 0.1,
            label: `${b.isBreaker ? "BREAKER" : "OB"} ${b.status}`,
          });
        }
      }
      if (toggles.sessions) {
        for (const w of analysisTyped.sessions.slice(-10)) {
          bands.push({
            startTime: w.startMs,
            endTime: w.endMs,
            color: w.color,
            opacity: 0.07,
            label: w.name,
          });
        }
      }
      return { levels, zones, labels, bands };
    },
    [chartData, analysisTyped, toggles],
  );

  const onDrawingComplete = useCallback(
    async (kind: string, points: ChartPoint[]) => {
      if (!datasetId) return;
      const dataset = datasets.find((d) => d.id === datasetId);
      const shape: Record<string, unknown> =
        kind === "HLINE"
          ? { kind: "HLINE", price: points[0].price }
          : kind === "VLINE"
            ? { kind: "VLINE", time: points[0].time }
            : kind === "TEXT"
              ? { kind: "TEXT", at: points[0], text: "note" }
              : kind === "RR_BOX"
                ? { kind: "RR_BOX", a: points[0], b: points[1], rr: 2 }
                : { kind, a: points[0], b: points[1] };
      const res = await createDrawingAction({
        datasetId,
        symbol: dataset?.symbol ?? "EURUSD",
        timeframe: (dataset?.timeframe ?? "M15") as Timeframe,
        kind,
        shape,
        color: "#58a6ff",
        label: null,
      });
      setMessage(res.message);
      if (res.ok) {
        const dl = await listDrawingsAction({
          datasetId,
          timeframe: (dataset?.timeframe ?? "M15") as Timeframe,
        });
        if (dl.ok) setDrawings(dl.drawings as ChartDrawing[]);
      }
    },
    [datasetId, datasets],
  );

  const onSelectCandle = useCallback(
    (panelTf: Timeframe) => async (candle: Candle) => {
      // Anchor selection for the dealing range (§11): first click = high anchor, second = low.
      if (!selectedAnchorHigh || (selectedAnchorHigh && selectedAnchorLow)) {
        setSelectedAnchorHigh({ time: candle.time, price: candle.high });
        setSelectedAnchorLow(null);
        setDealingRange(null);
        return;
      }
      const lowAnchor = { time: candle.time, price: candle.low };
      setSelectedAnchorLow(lowAnchor);
      const res = await buildRangeAction({
        high: { time: selectedAnchorHigh.time, price: selectedAnchorHigh.price, source: "MANUAL" },
        low: { time: lowAnchor.time, price: lowAnchor.price, source: "MANUAL" },
        currentClose: candle.close,
        withFib: true,
      });
      if (res.ok) setDealingRange(res.range);
      void panelTf;
    },
    [selectedAnchorHigh, selectedAnchorLow],
  );

  const addNote = async () => {
    if (!datasetId || !noteBody) return;
    const dataset = datasets.find((d) => d.id === datasetId);
    const res = await createNoteAction({
      datasetId,
      symbol: dataset?.symbol ?? "EURUSD",
      timeframe: (dataset?.timeframe ?? "M15") as Timeframe,
      anchorType: "TIMESTAMP",
      anchor: { time: Date.now(), price: null, time2: null, tradeId: null, replaySessionId: null },
      body: noteBody,
      tags: noteTags,
    });
    setMessage(res.message);
    if (res.ok) {
      setNoteBody("");
      const nl = await listNotesAction({ datasetId });
      if (nl.ok) setNotes(nl.notes as typeof notes);
    }
  };

  const layoutClass =
    layout === 1
      ? "grid-cols-1"
      : layout === 2
        ? "grid-cols-1 lg:grid-cols-2"
        : "grid-cols-1 lg:grid-cols-2";

  return (
    <div className="space-y-3 p-3 md:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold">Research workspace</h1>
        <nav className="ml-auto flex flex-wrap gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-research">
            Dashboard
          </Link>
          <Link className="text-primary underline" href="/app/forex-research/replay">
            Replay
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      {/* Controls (§3/§6) */}
      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-sm">
          <div>
            <Label className="text-xs">Dataset</Label>
            <select
              aria-label="Research dataset"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={datasetId}
              onChange={(e) => setDatasetId(e.target.value)}
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.symbol} {d.timeframe})
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Layout</Label>
            <select
              aria-label="Chart layout"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={layout}
              onChange={(e) => setLayout(Number(e.target.value) as 1 | 2 | 4)}
            >
              <option value={1}>1 chart</option>
              <option value={2}>2 charts</option>
              <option value={4}>4 charts (bias/structure/setup/execution)</option>
            </select>
          </div>
          {Array.from({ length: layout }, (_, i) => (
            <div key={i}>
              <Label className="text-xs">Chart {i + 1} TF</Label>
              <select
                aria-label={`Panel ${i + 1} timeframe`}
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={panelTimeframes[i]}
                onChange={(e) => {
                  const next = [...panelTimeframes];
                  next[i] = e.target.value as Timeframe;
                  setPanelTimeframes(next);
                  void loadPanel(next[i], datasetId);
                }}
              >
                {TIMEFRAMES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {(Object.keys(toggles) as (keyof typeof toggles)[]).map((k) => (
              <label key={k} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={toggles[k]}
                  onChange={(e) => setToggles({ ...toggles, [k]: e.target.checked })}
                />
                {k}
              </label>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Chart panels (§3/§6) */}
      <div className={`grid gap-3 ${layoutClass}`}>
        {panelTimeframes.slice(0, layout).map((tf, i) => {
          const data = chartData[tf];
          const overlays = buildOverlays(tf);
          const rangeWithFib = dealingRange
            ? [
                ...overlays.levels,
                ...dealingRange.fibLevels.map((f) => ({
                  price: f.price,
                  label: `fib ${(f.ratio * 100).toFixed(1)}%`,
                  color: "#a78bfa",
                  dashed: true,
                })),
                { price: dealingRange.equilibrium, label: "EQ 50%", color: "#e5e7eb" },
              ]
            : overlays.levels;
          return (
            <Card key={`${tf}-${i}`}>
              <CardContent className="py-2">
                {data?.method && (
                  <p className="mb-1 text-[10px] text-muted-foreground">{data.method}</p>
                )}
                <ResearchChart
                  candles={data?.candles ?? []}
                  symbol={`${datasets.find((d) => d.id === datasetId)?.symbol ?? ""} ${tf}`}
                  levels={rangeWithFib}
                  zones={overlays.zones}
                  labels={overlays.labels}
                  bands={overlays.bands}
                  drawings={drawings}
                  activeTool={tool}
                  onDrawingComplete={(kind, points) => void onDrawingComplete(kind, points)}
                  onDrawingDelete={(id) =>
                    void (async () => {
                      const res = await deleteDrawingAction(id);
                      if (res.ok) setDrawings((prev) => prev.filter((d) => d.id !== id));
                    })()
                  }
                  onCandleSelect={onSelectCandle(tf)}
                  visibleRange={layout > 1 ? syncRange : null}
                  onVisibleRangeChange={layout > 1 ? setSyncRange : undefined}
                />
                {i === 0 && selectedAnchorHigh && (
                  <p className="text-[10px] text-muted-foreground">
                    Range anchors: high {selectedAnchorHigh.price}
                    {selectedAnchorLow
                      ? ` / low ${selectedAnchorLow.price}`
                      : " — click another candle for the low"}{" "}
                    · dealing range{" "}
                    {dealingRange
                      ? `EQ ${dealingRange.equilibrium}, position ${(dealingRange.position ?? 0) * 100}%`
                      : "pending"}
                  </p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Tools + notes (§15/§16) */}
      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardContent className="py-3 text-sm">
            <p className="mb-2 text-xs font-semibold">
              Drawing toolbar (click the chart; saved per dataset/timeframe)
            </p>
            <div className="flex flex-wrap gap-1">
              {TOOLS.map((t) => (
                <Button
                  key={t}
                  size="sm"
                  variant={tool === t ? "default" : "outline"}
                  onClick={() => {
                    setTool(tool === t ? null : t);
                  }}
                >
                  {t}
                </Button>
              ))}
              <Button size="sm" variant="ghost" onClick={() => setTool(null)}>
                Cancel
              </Button>
            </div>
            <p className="mt-2 text-[10px] text-muted-foreground">
              Drawings are validated server-side per shape kind — never arbitrary content. Click two
              candles to define a dealing range (first = swing high, second = swing low).
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="space-y-2 py-3 text-sm">
            <p className="text-xs font-semibold">Research notes (§16)</p>
            <div className="flex flex-wrap gap-1">
              {RESEARCH_TAGS.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`rounded border px-1.5 py-0.5 text-[10px] ${noteTags.includes(t) ? "border-primary bg-primary/10" : "border-border"}`}
                  onClick={() =>
                    setNoteTags((prev) =>
                      prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t],
                    )
                  }
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <Input
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder="Note for this dataset…"
              />
              <Button size="sm" onClick={() => void addNote()} disabled={!noteBody}>
                Add
              </Button>
            </div>
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {notes.map((n) => (
                <div key={n.id} className="rounded border border-border/60 px-2 py-1 text-xs">
                  <span className="text-muted-foreground">
                    {n.tags.join(", ") || "note"} · {n.createdAt.slice(0, 10)}
                  </span>
                  <p>{n.body}</p>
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
