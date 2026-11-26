"use client";

/**
 * Phase 12 — Research dashboard (spec §19): REAL user records only — datasets,
 * recent replay sessions, recent backtests, simulated-trade summary, notes.
 * No fabricated activity.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  researchDashboardAction,
  listReplaySessionsAction,
  updateReplaySessionAction,
  deleteReplaySessionAction,
  duplicateReplaySessionAction,
} from "@/server/actions/research";

interface DashboardData {
  ok: boolean;
  datasets: {
    id: string;
    name: string;
    symbol: string;
    timeframe: string;
    candleCount: number;
    fromDate: string | null;
    toDate: string | null;
    source: string;
  }[];
  sessions: {
    id: string;
    name: string;
    mode: string;
    datasetSymbol: string;
    datasetTimeframe: string;
    currentIndex: number;
    totalCandles: number;
    updatedAt: string;
  }[];
  runs: {
    id: string;
    name: string;
    strategyKey: string;
    status: string;
    netProfit: number | null;
    trades: number | null;
    createdAt: string;
  }[];
  notes: { id: string; body: string; tags: string[]; symbol: string; createdAt: string }[];
  simulatedTrades: { status: string; count: number; pnl: number | null }[];
}
interface SessionRow {
  id: string;
  name: string;
  mode: string;
  datasetSymbol: string;
  datasetTimeframe: string;
  currentIndex: number;
  totalCandles: number;
  trades: number;
  drawings: number;
  notes: number;
  updatedAt: string;
}

export function ResearchDashboardClient() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const load = useCallback(async () => {
    const dash = await researchDashboardAction();
    if (dash.ok) setData(dash as unknown as DashboardData);
    const list = await listReplaySessionsAction();
    if (list.ok) setSessions(list.sessions as SessionRow[]);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data?.ok) return <div className="p-6 text-sm">Loading research dashboard…</div>;

  const simTotal = data.simulatedTrades.reduce((s, g) => s + g.count, 0);
  const simPnl = data.simulatedTrades.reduce((s, g) => s + (g.pnl ?? 0), 0);

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Research dashboard</h1>
        <nav className="ml-auto flex flex-wrap gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-research/chart">
            Chart workspace
          </Link>
          <Link className="text-primary underline" href="/app/forex-research/replay">
            Replay
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting">
            Backtesting lab
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              Historical datasets ({data.datasets.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {data.datasets.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No datasets —{" "}
                <Link className="text-primary underline" href="/app/forex-backtesting/data">
                  import one
                </Link>
                .
              </p>
            )}
            {data.datasets.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center gap-2 rounded border border-border/60 px-2 py-1 text-xs"
              >
                <span className="font-semibold">{d.name}</span>
                <span className="text-muted-foreground">
                  {d.symbol} {d.timeframe} · {d.candleCount.toLocaleString()} candles ·{" "}
                  {d.fromDate?.slice(0, 10)} → {d.toDate?.slice(0, 10)} · {d.source}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Recent replay sessions ({sessions.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {sessions.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No sessions yet — start one in the{" "}
                <Link className="text-primary underline" href="/app/forex-research/replay">
                  replay engine
                </Link>
                .
              </p>
            )}
            {sessions.map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center gap-2 rounded border border-border/60 px-2 py-1 text-xs"
              >
                <span className="font-semibold">{s.name}</span>
                <span className="text-muted-foreground">
                  {s.mode} · {s.datasetSymbol} {s.datasetTimeframe} · {s.currentIndex}/
                  {s.totalCandles} · {s.trades} trades · {s.drawings} drawings · {s.notes} notes
                </span>
                <span className="ml-auto" />
                <Link
                  className="text-primary underline"
                  href={`/app/forex-research/replay?session=${s.id}`}
                >
                  Open
                </Link>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const res = await duplicateReplaySessionAction(s.id);
                      setMessage(res.message);
                      void load();
                    })
                  }
                >
                  Duplicate
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const res = await updateReplaySessionAction({
                        sessionId: s.id,
                        status: "ARCHIVED",
                      });
                      setMessage(res.message);
                      void load();
                    })
                  }
                >
                  Archive
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const res = await deleteReplaySessionAction(s.id);
                      setMessage(res.message);
                      void load();
                    })
                  }
                >
                  Delete
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Recent backtests</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {data.runs.length === 0 && (
              <p className="text-xs text-muted-foreground">No backtest runs yet.</p>
            )}
            {data.runs.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center gap-2 rounded border border-border/60 px-2 py-1 text-xs"
              >
                <Link
                  className="font-semibold underline"
                  href={`/app/forex-backtesting/results/${r.id}`}
                >
                  {r.name}
                </Link>
                <span className="text-muted-foreground">
                  {r.strategyKey} · {r.status} · {r.trades ?? "—"} trades ·{" "}
                  {r.netProfit != null ? `${r.netProfit >= 0 ? "+" : ""}${r.netProfit}` : "—"}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Research activity</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p className="text-xs">
              Simulated (blind-replay) trades: <b>{simTotal}</b> · realized P&L:{" "}
              <b className={simPnl >= 0 ? "text-emerald-700" : "text-red-700"}>
                {simPnl.toFixed(2)}
              </b>{" "}
              <span className="text-muted-foreground">(research account, not live)</span>
            </p>
            <p className="mt-2 text-xs font-semibold">Recent notes</p>
            {data.notes.length === 0 && (
              <p className="text-xs text-muted-foreground">No notes yet.</p>
            )}
            {data.notes.map((n) => (
              <div key={n.id} className="rounded border border-border/60 px-2 py-1 text-xs">
                <span className="text-muted-foreground">
                  {n.symbol} · {n.tags.join(", ") || "note"} · {n.createdAt.slice(0, 10)}
                </span>
                <p className="line-clamp-2">{n.body}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
