"use client";

/**
 * Phase 12 — Historical replay engine with BLIND mode (spec §4/§5/§13/§14/§17).
 *
 * Blind safety is SERVER-enforced: restore/step return candles up to the
 * session cursor only; analysis is clamped server-side. The UI additionally
 * hides the trade-planning validation from hindsight (it plans with visible
 * data only). Simulated trades are RESEARCH ONLY — never live execution (§14).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ResearchChart,
  type ChartLevel,
  type ChartMarker,
} from "@/components/research/ResearchChart";
import {
  researchDashboardAction,
  createReplaySessionAction,
  restoreReplaySessionAction,
  saveReplayProgressAction,
  stepReplayAction,
  createSimulatedTradeAction,
  listSimulatedTradesAction,
  closeSimulatedTradeAction,
  analyzeMarketAction,
  explainStrategyAction,
} from "@/server/actions/research";
import {
  listBuilderStrategiesAction,
  evaluateAtReplayCursorAction,
} from "@/server/actions/strategy-builder";
import type { Candle } from "@/lib/backtesting/types";
import type { StrategyExplanation } from "@/lib/research/types";

const SPEEDS = [
  { label: "0.25x", ms: 4000 },
  { label: "0.5x", ms: 2000 },
  { label: "1x", ms: 1000 },
  { label: "2x", ms: 500 },
  { label: "5x", ms: 200 },
  { label: "10x", ms: 100 },
];

interface SessionRow {
  id: string;
  name: string;
  mode: string;
  datasetId: string;
  datasetSymbol: string;
  datasetTimeframe: string;
  startIndex: number;
  currentIndex: number;
  totalCandles: number;
  trades: number;
  updatedAt: string;
}
interface SimTrade {
  id: string;
  direction: string;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  volumeLots: number;
  riskAmount: number | null;
  plannedRr: number | null;
  status: string;
  exitReason: string | null;
  exitPrice: number | null;
  realizedPnl: number | null;
  rMultiple: number | null;
}

export function ResearchReplayClient() {
  const [datasets, setDatasets] = useState<
    { id: string; name: string; symbol: string; timeframe: string; candleCount: number }[]
  >([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [cursor, setCursor] = useState(0);
  const [mode, setMode] = useState("REPLAY");
  const [playing, setPlaying] = useState(false);
  const [speedMs, setSpeedMs] = useState(1000);
  const [message, setMessage] = useState<string | null>(null);
  const [trades, setTrades] = useState<SimTrade[]>([]);
  const [explanation, setExplanation] = useState<StrategyExplanation | null>(null);
  const [showStrategy, setShowStrategy] = useState(false);
  // Trade planner state (§14).
  const [dir, setDir] = useState("LONG");
  const [entry, setEntry] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [lots, setLots] = useState("");
  const [riskPercent, setRiskPercent] = useState("1");
  const [unavailable, setUnavailable] = useState<string | null>(null);
  // Phase 13 — strategy evaluation at the replay cursor (§15).
  const [sbStrategies, setSbStrategies] = useState<
    { id: string; name: string; currentVersion: number }[]
  >([]);
  const [sbStrategyId, setSbStrategyId] = useState("");
  const [sbEval, setSbEval] = useState<Awaited<
    ReturnType<typeof evaluateAtReplayCursorAction>
  > | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cursorRef = useRef(0);
  const sessionIdRef = useRef("");

  const loadSessions = useCallback(async () => {
    const dash = await researchDashboardAction();
    if (dash.ok) {
      setDatasets(dash.datasets as typeof datasets);
      const list = await import("@/server/actions/research").then((m) =>
        m.listReplaySessionsAction(),
      );
      if (list.ok) setSessions(list.sessions as SessionRow[]);
    }
  }, []);

  const restore = useCallback(async (id: string) => {
    const res = await restoreReplaySessionAction(id);
    if (!res.ok) {
      setUnavailable(res.message ?? "Session cannot be restored.");
      return;
    }
    setUnavailable(null);
    setSessionId(id);
    sessionIdRef.current = id;
    setCandles(res.candles as Candle[]);
    setCursor(res.session!.currentIndex);
    cursorRef.current = res.session!.currentIndex;
    setMode(res.session!.mode);
    const list = await listSimulatedTradesAction(id);
    if (list.ok) setTrades(list.trades as SimTrade[]);
  }, []);

  useEffect(() => {
    void (async () => {
      await loadSessions();
      const list = await import("@/server/actions/research").then((m) =>
        m.listReplaySessionsAction(),
      );
      if (list.ok && (list.sessions as SessionRow[]).length > 0) {
        void restore((list.sessions as SessionRow[])[0].id);
      }
    })();
  }, []);

  const step = useCallback(async (steps: number) => {
    if (!sessionIdRef.current) return;
    const res = await stepReplayAction({ sessionId: sessionIdRef.current, steps });
    if (!res.ok) {
      setMessage(res.message);
      return;
    }
    setCursor(res.currentIndex);
    cursorRef.current = res.currentIndex;
    if (res.resolved.some((r) => r.status === "CLOSED")) {
      const hit = res.resolved.find((r) => r.status === "CLOSED");
      setMessage(
        `Simulated trade closed (${hit?.exitReason}): P&L ${hit?.pnl}, R ${hit?.rMultiple ?? "n/a"}`,
      );
      const list = await listSimulatedTradesAction(sessionIdRef.current);
      if (list.ok) setTrades(list.trades as SimTrade[]);
    }
    // Append newly revealed candles to the chart window (blind-safe: they are ≤ cursor).
    if (res.candles.length > 0) {
      setCandles((prev) => {
        const known = new Set(prev.map((c) => c.time));
        const add = (res.candles as Candle[]).filter((c) => !known.has(c.time));
        return [...prev, ...add].slice(-600);
      });
    }
  }, []);

  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (playing && sessionIdRef.current) {
      timerRef.current = setInterval(() => {
        void step(1);
      }, speedMs);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [playing, speedMs, step]);

  const createSession = async (blind: boolean) => {
    if (!datasets.length) return;
    const ds = datasets[0];
    const res = await createReplaySessionAction({
      name: `${ds.symbol} ${blind ? "blind" : "replay"} ${new Date().toISOString().slice(0, 16)}`,
      datasetId: ds.id,
      mode: blind ? "BLIND" : "REPLAY",
      startIndex: Math.min(100, ds.candleCount - 1),
      replaySpeed: speedMs,
    });
    setMessage(res.message);
    if (res.ok && res.sessionId) {
      await loadSessions();
      await restore(res.sessionId);
    }
  };

  const planTrade = async () => {
    if (!sessionIdRef.current || !candles.length) return;
    const last = candles[candles.length - 1].close;
    const res = await createSimulatedTradeAction({
      sessionId: sessionIdRef.current,
      direction: dir as "LONG" | "SHORT",
      entryPrice: entry ? Number(entry) : last,
      stopLoss: sl ? Number(sl) : null,
      takeProfit: tp ? Number(tp) : null,
      volumeLots: lots ? Number(lots) : null,
      riskPercent: riskPercent ? Number(riskPercent) : 1,
    });
    setMessage(res.message);
    if (res.ok) {
      const list = await listSimulatedTradesAction(sessionIdRef.current);
      if (list.ok) setTrades(list.trades as SimTrade[]);
    }
  };

  const toggleStrategy = async () => {
    if (!sessionId || !candles.length) return;
    setShowStrategy(!showStrategy);
    if (!showStrategy) {
      const session = sessions.find((s) => s.id === sessionId);
      const res = await explainStrategyAction({
        strategyKey: session ? "ma-trend" : "ma-trend",
        datasetId: session?.datasetId ?? "",
        endIndex: cursor,
        clampIndex: mode === "BLIND" ? cursor : undefined,
        params: {},
      });
      if (res.ok) setExplanation(res.explanation);
      else setMessage(res.message);
    }
  };

  const evaluateStrategy = async () => {
    if (!sessionId || !sbStrategyId) {
      setMessage("Pick a session and a builder strategy.");
      return;
    }
    const res = await evaluateAtReplayCursorAction({ sessionId, strategyId: sbStrategyId });
    setSbEval(res);
    if (!res.ok) setMessage(res.message);
  };

  const reveal = async () => {
    if (!sessionId) return;
    await saveReplayProgressAction({ sessionId, currentIndex: cursor, mode: "REVEALED" });
    setMode("REVEALED");
    setMessage("Blind review complete — full chart revealed for debrief.");
    const res = await restoreReplaySessionAction(sessionId);
    if (res.ok) setCandles(res.candles as Candle[]);
  };

  const save = async () => {
    if (!sessionId) return;
    const res = await saveReplayProgressAction({
      sessionId,
      currentIndex: cursor,
      replaySpeed: speedMs,
    });
    setMessage(res.message);
    await loadSessions();
  };

  // Chart overlays: active/planned sim trades + structure (server analysis is
  // available in the workspace page; here we keep it lean: trade visuals).
  const levels: ChartLevel[] = [];
  const markers: ChartMarker[] = [];
  const lastTime = candles[candles.length - 1]?.time ?? Date.now();
  for (const t of trades) {
    if (t.status === "PLANNED" || t.status === "OPEN") {
      levels.push({
        price: t.entryPrice,
        label: `${t.direction} entry (${t.status})`,
        color: t.direction === "LONG" ? "#22c55e" : "#ef4444",
      });
      if (t.stopLoss != null)
        levels.push({ price: t.stopLoss, label: "SL", color: "#f87171", dashed: true });
      if (t.takeProfit != null)
        levels.push({ price: t.takeProfit, label: "TP", color: "#4ade80", dashed: true });
      markers.push({
        time: t.status === "OPEN" ? lastTime : lastTime,
        price: t.entryPrice,
        kind: t.direction === "LONG" ? "ENTRY_LONG" : "ENTRY_SHORT",
        label: `${t.volumeLots} lots${t.riskAmount != null ? ` · risk $${t.riskAmount}` : ""}`,
      });
    } else if (t.status === "CLOSED") {
      markers.push({
        time: lastTime,
        price: t.exitPrice ?? t.entryPrice,
        kind: "EXIT",
        label: `${t.exitReason} ${t.realizedPnl != null ? (t.realizedPnl >= 0 ? "+" : "") + t.realizedPnl : ""}`,
      });
    }
  }

  return (
    <div className="space-y-3 p-3 md:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold">
          Market replay{" "}
          {mode === "BLIND" && (
            <span className="rounded bg-amber-600/20 px-2 py-0.5 text-xs text-amber-600">
              BLIND — future hidden (server-enforced)
            </span>
          )}
        </h1>
        <nav className="ml-auto flex gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-research">
            Dashboard
          </Link>
          <Link className="text-primary underline" href="/app/forex-research/chart">
            Workspace
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      {unavailable && (
        <div className="rounded-md border border-red-600/40 bg-red-600/10 px-3 py-2 text-sm text-red-700">
          {unavailable}
        </div>
      )}

      {/* Session + creation (§17) */}
      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-sm">
          <div>
            <Label className="text-xs">Session</Label>
            <select
              aria-label="Replay session"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={sessionId}
              onChange={(e) => void restore(e.target.value)}
            >
              {sessions.length === 0 && <option value="">— none yet —</option>}
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.mode} · {s.currentIndex}/{s.totalCandles})
                </option>
              ))}
            </select>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void createSession(false)}
            disabled={datasets.length === 0}
          >
            New replay
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void createSession(true)}
            disabled={datasets.length === 0}
          >
            New BLIND session
          </Button>
          <Button size="sm" variant="outline" onClick={() => void save()}>
            Save progress
          </Button>
          {mode === "BLIND" && (
            <Button size="sm" onClick={() => void reveal()}>
              Reveal chart (end blind review)
            </Button>
          )}
          <span className="text-xs text-muted-foreground">
            cursor {cursor}/{candles.length ? (candles[candles.length - 1] ? "…" : "") : ""}
            {sessionId ? (sessions.find((s) => s.id === sessionId)?.totalCandles ?? "?") : "?"}
          </span>
        </CardContent>
      </Card>

      {/* Controls (§4) */}
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 py-3">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void step(-1)}
            disabled={playing || !sessionId}
          >
            ◀ Step back
          </Button>
          <Button size="sm" variant="outline" onClick={() => void step(1)} disabled={!sessionId}>
            Step ▶
          </Button>
          <Button
            size="sm"
            variant={playing ? "default" : "outline"}
            onClick={() => setPlaying(!playing)}
            disabled={
              !sessionId ||
              (mode === "BLIND" &&
                cursor >= (sessions.find((s) => s.id === sessionId)?.totalCandles ?? 0) - 1)
            }
          >
            {playing ? "⏸ Pause" : "▶ Play"}
          </Button>
          <select
            aria-label="Replay speed"
            className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
            value={speedMs}
            onChange={(e) => setSpeedMs(Number(e.target.value))}
          >
            {SPEEDS.map((s) => (
              <option key={s.label} value={s.ms}>
                {s.label}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setPlaying(false);
              if (sessionId) void restore(sessionId);
            }}
          >
            Reset
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void toggleStrategy()}>
            {showStrategy ? "Hide strategy" : "Strategy overlay"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="py-2">
          <ResearchChart
            candles={candles}
            height={420}
            levels={levels}
            markers={markers}
            symbol={sessions.find((s) => s.id === sessionId)?.datasetSymbol}
          />
        </CardContent>
      </Card>

      {showStrategy && explanation && (
        <Card>
          <CardContent className="py-3 text-sm">
            <p className="text-xs font-semibold">
              {explanation.strategyName} v{explanation.strategyVersion} — decision at cursor:{" "}
              <b>{explanation.decision.action}</b>
            </p>
            <p className="text-xs text-muted-foreground">{explanation.reason}</p>
            <ul className="mt-1 list-disc pl-4 text-xs">
              {explanation.conditions.map((c, i) => (
                <li
                  key={i}
                  className={
                    c.satisfied === true
                      ? "text-emerald-600"
                      : c.satisfied === false
                        ? "text-red-600"
                        : "text-muted-foreground"
                  }
                >
                  {c.name}:{" "}
                  {c.satisfied === true
                    ? "satisfied"
                    : c.satisfied === false
                      ? "not satisfied"
                      : "missing data"}{" "}
                  — {c.detail}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Phase 13 — strategy evaluation at the cursor (§15) */}
      <Card>
        <CardContent className="space-y-2 py-3 text-sm">
          <div className="flex flex-wrap items-end gap-2">
            <p className="text-xs font-semibold">
              Builder strategy evaluation at cursor (§15 — blind-safe)
            </p>
            <div className="ml-auto flex flex-wrap items-end gap-2">
              <div>
                <Label className="text-xs">Strategy</Label>
                <select
                  aria-label="Builder strategy"
                  className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                  value={sbStrategyId}
                  onChange={(e) => setSbStrategyId(e.target.value)}
                >
                  <option value="">— pick —</option>
                  {sbStrategies.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} (v{s.currentVersion})
                    </option>
                  ))}
                </select>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void evaluateStrategy()}
                disabled={!sbStrategyId || !sessionId}
              >
                Evaluate now
              </Button>
            </div>
          </div>
          {sbEval?.ok && (
            <div className="text-xs">
              <p className="mb-1">
                {sbEval.strategy.name} v{sbEval.strategy.version} @ cursor {sbEval.cursor} — entry{" "}
                <b
                  className={sbEval.entry.satisfied ? "text-emerald-600" : "text-muted-foreground"}
                >
                  {sbEval.entry.satisfied
                    ? "SIGNAL"
                    : sbEval.entry.waiting && !sbEval.entry.hasNoData
                      ? "WAITING FOR CONFIRMATION"
                      : "NOT MET"}
                </b>{" "}
                ({sbEval.entry.direction})
              </p>
              <table className="w-full">
                <tbody>
                  {sbEval.entry.conditions.map((c, i) => (
                    <tr
                      key={i}
                      className={
                        c.status === "PASS"
                          ? "text-emerald-600"
                          : c.status === "FAIL"
                            ? "text-red-600"
                            : "text-muted-foreground"
                      }
                    >
                      <td className="pr-2">
                        {c.timeframe !== "ENTRY" ? `[${c.timeframe}] ` : ""}
                        {c.label}
                      </td>
                      <td className="pr-2 font-semibold">{c.status}</td>
                      <td>{c.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-[10px] text-muted-foreground">
                Evaluation uses ONLY candles up to the replay cursor (server-enforced) —
                passed-conditions count is not a probability of winning (§16).
              </p>
            </div>
          )}
          {sbEval && !sbEval.ok && <p className="text-xs text-red-600">{sbEval.message}</p>}
        </CardContent>
      </Card>

      {/* Trade planner (§14) */}
      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardContent className="space-y-2 py-3 text-sm">
            <p className="text-xs font-semibold">
              Plan a simulated trade (research only — never live)
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <select
                aria-label="Trade direction"
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={dir}
                onChange={(e) => setDir(e.target.value)}
              >
                <option value="LONG">LONG</option>
                <option value="SHORT">SHORT</option>
              </select>
              <div>
                <Label className="text-xs">Entry (blank = last close)</Label>
                <Input
                  className="w-28"
                  value={entry}
                  onChange={(e) => setEntry(e.target.value)}
                  placeholder={candles[candles.length - 1]?.close?.toString()}
                />
              </div>
              <div>
                <Label className="text-xs">Stop loss</Label>
                <Input className="w-28" value={sl} onChange={(e) => setSl(e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">Take profit</Label>
                <Input className="w-28" value={tp} onChange={(e) => setTp(e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">Lots (blank = risk %)</Label>
                <Input className="w-24" value={lots} onChange={(e) => setLots(e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">Risk %</Label>
                <Input
                  className="w-16"
                  value={riskPercent}
                  onChange={(e) => setRiskPercent(e.target.value)}
                />
              </div>
              <Button size="sm" onClick={() => void planTrade()}>
                Plan
              </Button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              Sizing uses the Phase 3 engine (floor-down broker grid). Invalid sides are rejected
              server-side. Both SL and TP in one candle resolve SL-first (conservative).
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-3 text-sm">
            <p className="text-xs font-semibold">Simulated trades ({trades.length})</p>
            <div className="max-h-44 space-y-1 overflow-y-auto text-xs">
              {trades.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center gap-2 rounded border border-border/60 px-2 py-1"
                >
                  <span className={t.direction === "LONG" ? "text-emerald-600" : "text-red-600"}>
                    {t.direction}
                  </span>
                  <span>@{t.entryPrice}</span>
                  <span className="text-muted-foreground">
                    SL {t.stopLoss ?? "—"} · TP {t.takeProfit ?? "—"} · {t.volumeLots} lots
                    {t.riskAmount != null ? ` · $${t.riskAmount} risk` : ""}
                    {t.plannedRr != null ? ` · ${t.plannedRr}R` : ""}
                  </span>
                  <span
                    className={`ml-auto rounded border px-1 ${t.status === "OPEN" ? "border-amber-600/40 text-amber-600" : t.status === "CLOSED" ? "border-emerald-600/40 text-emerald-600" : "border-border text-muted-foreground"}`}
                  >
                    {t.status}
                    {t.exitReason ? ` (${t.exitReason})` : ""}
                    {t.realizedPnl != null
                      ? ` ${t.realizedPnl >= 0 ? "+" : ""}${t.realizedPnl}`
                      : ""}
                    {t.rMultiple != null ? ` ${t.rMultiple}R` : ""}
                  </span>
                  {t.status === "OPEN" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void (async () => {
                          const last = candles[candles.length - 1]?.close;
                          if (!last) return;
                          const res = await closeSimulatedTradeAction({
                            tradeId: t.id,
                            exitPrice: last,
                          });
                          setMessage(res.message);
                          const list = await listSimulatedTradesAction(sessionIdRef.current);
                          if (list.ok) setTrades(list.trades as SimTrade[]);
                        })()
                      }
                    >
                      Close at market
                    </Button>
                  )}
                </div>
              ))}
              {trades.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  No simulated trades yet — plan one and advance the replay.
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
