"use client";

/**
 * Phase 11 — Historical replay (spec §14).
 * The server sends ONLY candles up to the current index (future data never
 * leaves the server until the user steps into it). Step forward/backward,
 * speed control, optional strategy decision display at the tip.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getReplayDataAction, listDatasetsAction } from "@/server/actions/backtesting";

interface CandleView {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
interface ReplayState {
  ok: boolean;
  dataset?: { id: string; symbol: string; timeframe: string };
  totalCandles?: number;
  startIndex?: number;
  endIndex?: number;
  candles?: CandleView[];
  decision?: { action: string; reason: string; stopLoss?: number; takeProfit?: number } | null;
  message?: string;
}

function CandleChart({ candles, height = 320 }: { candles: CandleView[]; height?: number }) {
  if (candles.length === 0) return null;
  const width = 900;
  const pad = 8;
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const max = Math.max(...highs);
  const min = Math.min(...lows);
  const range = max - min || 1;
  const step = (width - pad * 2) / candles.length;
  const y = (price: number) => pad + ((max - price) / range) * (height - pad * 2);
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full"
      role="img"
      aria-label="Candlestick chart"
    >
      {candles.map((c, i) => {
        const x = pad + i * step + step / 2;
        const up = c.close >= c.open;
        const color = up ? "#16a34a" : "#dc2626";
        const bodyTop = y(Math.max(c.open, c.close));
        const bodyBottom = y(Math.min(c.open, c.close));
        return (
          <g key={c.time}>
            <line x1={x} x2={x} y1={y(c.high)} y2={y(c.low)} stroke={color} strokeWidth={1} />
            <rect
              x={x - Math.max(step * 0.3, 1)}
              width={Math.max(step * 0.6, 2)}
              y={bodyTop}
              height={Math.max(bodyBottom - bodyTop, 1)}
              fill={color}
            />
          </g>
        );
      })}
    </svg>
  );
}

export function ReplayClient() {
  const params = useParams<{ datasetId?: string }>();
  const [datasets, setDatasets] = useState<
    { id: string; name: string; symbol: string; timeframe: string; candleCount: number }[]
  >([]);
  const [state, setState] = useState<ReplayState | null>(null);
  const [strategyKey, setStrategyKey] = useState("");
  const [speed, setSpeed] = useState(0); // 0 = paused (ms interval)
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);

  const stepTo = useCallback(
    async (args: { datasetId: string; endIndex: number; strategyKey?: string }) => {
      setLoading(true);
      const res = await getReplayDataAction({
        datasetId: args.datasetId,
        endIndex: args.endIndex,
        window: 220,
        strategyKey: args.strategyKey || undefined,
      });
      setState(res as ReplayState);
      setLoading(false);
    },
    [],
  );

  useEffect(() => {
    void (async () => {
      const res = await listDatasetsAction();
      if (res.ok) {
        setDatasets(
          res.datasets as {
            id: string;
            name: string;
            symbol: string;
            timeframe: string;
            candleCount: number;
          }[],
        );
        if (res.datasets.length === 0) return;
        const initial = params?.datasetId ?? (res.datasets[0] as { id: string }).id;
        void stepTo({ datasetId: initial, endIndex: 150 });
      }
    })();
  }, []);

  const datasetId = state?.dataset?.id ?? params?.datasetId ?? datasets[0]?.id ?? "";
  const current = state?.endIndex ?? 150;
  const total = state?.totalCandles ?? 0;

  useEffect(() => {
    if (speed === 0 || !datasetId) return;
    const timer = setInterval(() => {
      void stepTo({ datasetId, endIndex: Math.min(current + 1, total - 1), strategyKey });
    }, speed);
    return () => clearInterval(timer);
  }, [speed, datasetId, current, total, strategyKey, stepTo]);

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Historical replay</h1>
        {state?.dataset && (
          <span className="text-xs text-muted-foreground">
            {state.dataset.symbol} {state.dataset.timeframe} · candle {state.endIndex}/
            {(state.totalCandles ?? 1) - 1}
          </span>
        )}
        <nav className="ml-auto flex gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-backtesting">
            ← Lab
          </Link>
        </nav>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-sm">
          <div>
            <Label className="text-xs">Dataset</Label>
            <select
              aria-label="Replay dataset"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={datasetId}
              onChange={(e) =>
                void stepTo({ datasetId: e.target.value, endIndex: 150, strategyKey })
              }
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.symbol} {d.timeframe})
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Strategy overlay</Label>
            <select
              aria-label="Replay strategy"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={strategyKey}
              onChange={(e) => {
                setStrategyKey(e.target.value);
                void stepTo({ datasetId, endIndex: current, strategyKey: e.target.value });
              }}
            >
              <option value="">manual analysis (no strategy)</option>
              <option value="ma-trend">Moving Average Trend</option>
              <option value="breakout">Donchian Breakout</option>
              <option value="range-reversal">Range Reversal</option>
              <option value="liquidity-sweep">Liquidity Sweep</option>
              <option value="mss-bos">MSS/BOS Confirmation</option>
            </select>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || current <= 20}
            onClick={() => {
              setSpeed(0);
              void stepTo({ datasetId, endIndex: current - 1, strategyKey });
            }}
          >
            ◀ Step back
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || current >= total - 1}
            onClick={() => {
              setSpeed(0);
              void stepTo({ datasetId, endIndex: current + 1, strategyKey });
            }}
          >
            Step forward ▶
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={current >= total - 1}
            onClick={() =>
              void stepTo({ datasetId, endIndex: Math.min(current + 10, total - 1), strategyKey })
            }
          >
            +10 ▶
          </Button>
          <div>
            <Label className="text-xs">Speed</Label>
            <select
              aria-label="Replay speed"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              <option value={0}>paused</option>
              <option value={1000}>1 bar/s</option>
              <option value={300}>3 bars/s</option>
              <option value={100}>10 bars/s</option>
            </select>
          </div>
          <div>
            <Label className="text-xs">Jump to candle</Label>
            <Input
              className="w-28"
              value={String(current)}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 20)
                  void stepTo({ datasetId, endIndex: v, strategyKey });
              }}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-base">
            Candles (future hidden — only candles ≤ current index are fetched)
          </CardTitle>
        </CardHeader>
        <CardContent>
          <CandleChart candles={state?.candles ?? []} />
        </CardContent>
      </Card>

      {strategyKey && state?.decision && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-base">Strategy decision at current candle</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <p>
              <b>{state.decision.action}</b> — {state.decision.reason}
            </p>
            {state.decision.stopLoss != null && (
              <p className="text-xs text-muted-foreground">
                Proposed SL {state.decision.stopLoss}
                {state.decision.takeProfit != null ? ` · TP ${state.decision.takeProfit}` : ""}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              The strategy context receives ONLY candles up to the current index — future data is
              unreachable by construction.
            </p>
          </CardContent>
        </Card>
      )}
      {state?.ok === false && (
        <div className="rounded-md border border-red-600/40 bg-red-600/10 px-3 py-2 text-sm text-red-700">
          {state.message}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{pending || loading ? "Loading…" : ""}</p>
    </div>
  );
}
