"use client";

/**
 * Phase 17 — scanner dashboard (decision-support overview).
 *
 * Server pages provide a single precomputed snapshot; all mutations go
 * through server actions and their messages are rendered inline (never via
 * alert()). The dashboard deliberately explains that no trade is executed,
 * no lookahead is used, and stale data is never presented as live.
 */
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Play, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  acknowledgeScannerAlertAction,
  requestScannerRunAction,
} from "@/server/actions/forex-scanner";
import { SCANNER_STRATEGY_PROFILES } from "@/lib/scanner/defaults";
import type { ScannerDashboardData } from "@/lib/scanner/types";
import {
  formatUtc,
  statusTone,
  ScannerCandidateTable,
} from "@/components/forex/scanner/ScannerCandidateTable";
import { ScannerRiskNotice } from "@/components/forex/scanner/ScannerRiskNotice";

type ActionMessage = { kind: "success" | "error"; text: string } | null;

function Message({ message }: { message: ActionMessage }) {
  if (!message) return null;
  return (
    <p
      role="status"
      data-testid="scanner-action-message"
      className={
        message.kind === "success"
          ? "rounded-md border border-profit/40 bg-profit/10 p-2.5 text-xs text-profit"
          : "rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
      }
    >
      {message.text}
    </p>
  );
}

export function ScannerDashboardClient({ data }: { data: ScannerDashboardData }) {
  const router = useRouter();
  const [watchlistId, setWatchlistId] = useState("none");
  const [symbol, setSymbol] = useState("");
  const [profile, setProfile] = useState("none");
  const [message, setMessage] = useState<ActionMessage>(null);
  const [pending, startTransition] = useTransition();
  const [ackId, setAckId] = useState<string | null>(null);

  const enabled = data.config?.enabled === true;
  const analytics = data.analytics;
  const rankedById = new Map(data.rankedCandidates.map((r) => [r.id, r]));
  const rankedCandidates = data.latestCandidates.filter((c) => rankedById.has(c.id));

  function onRun(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    startTransition(async () => {
      const res = await requestScannerRunAction({
        watchlistId: watchlistId === "none" ? null : watchlistId,
        symbol: symbol.trim() || null,
        profile: profile === "none" ? null : profile,
      });
      setMessage({ kind: res.ok ? "success" : "error", text: res.message });
      if (res.ok) {
        setSymbol("");
        router.refresh();
      }
    });
  }

  function onAcknowledge(id: string) {
    setAckId(id);
    setMessage(null);
    startTransition(async () => {
      const res = await acknowledgeScannerAlertAction(id);
      setMessage({ kind: res.ok ? "success" : "error", text: res.message });
      setAckId(null);
      if (res.ok) router.refresh();
    });
  }

  return (
    <div className="space-y-6" data-testid="scanner-dashboard">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Forex Market Scanner</h1>
          <p className="text-sm text-muted-foreground">
            Ranked, evidence-backed setup research from completed candles — no trade execution.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={enabled ? "default" : "secondary"} data-testid="scanner-enabled-state">
            {enabled ? "Scanner enabled" : "Scanner disabled"}
          </Badge>
          <span className="text-xs text-muted-foreground">Scanner engine v1</span>
        </div>
      </div>

      <ScannerRiskNotice />

      <div
        className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
        data-testid="scanner-lookahead-note"
      >
        <strong className="text-foreground">Completed candles only — no lookahead.</strong> Every
        evaluation uses fully closed candles as they were available at evaluation time. Partial
        candles, future bars and hindsight are never used. Stale or missing inputs are labelled and
        excluded from live conclusions; they are not presented as live data.
      </div>

      <Message message={message} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="scanner-stats">
        <Card className="gap-1 p-4">
          <CardDescription>Candidates</CardDescription>
          <CardTitle className="text-xl tabular-nums sm:text-2xl">
            {analytics.totalCandidates}
          </CardTitle>
        </Card>
        <Card className="gap-1 p-4">
          <CardDescription>Alerts sent</CardDescription>
          <CardTitle className="text-xl tabular-nums sm:text-2xl">{analytics.alertsSent}</CardTitle>
        </Card>
        <Card className="gap-1 p-4">
          <CardDescription>Data-integrity warnings</CardDescription>
          <CardTitle className="text-xl tabular-nums sm:text-2xl">
            {analytics.dataIntegrityWarnings}
          </CardTitle>
        </Card>
        <Card className="gap-1 p-4">
          <CardDescription>Completed-candle checks passed</CardDescription>
          <CardTitle className="text-xl tabular-nums sm:text-2xl">
            {analytics.lookaheadChecksPassed}
          </CardTitle>
        </Card>
      </div>

      <Card data-testid="scanner-run-card">
        <CardHeader>
          <CardTitle className="text-base">Request a scan</CardTitle>
          <CardDescription>Scans run in the background and never place trades.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onRun} className="flex flex-wrap items-end gap-3">
            <div className="w-full min-w-0 space-y-1.5 sm:min-w-40 sm:flex-1">
              <Label htmlFor="scanner-run-watchlist">Watchlist</Label>
              <Select value={watchlistId} onValueChange={setWatchlistId}>
                <SelectTrigger id="scanner-run-watchlist" className="w-full">
                  <SelectValue placeholder="All enabled watchlists" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">All enabled watchlists</SelectItem>
                  {data.watchlists.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-full min-w-0 space-y-1.5 sm:min-w-32 sm:flex-1">
              <Label htmlFor="scanner-run-symbol">Single symbol (optional)</Label>
              <Input
                id="scanner-run-symbol"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                placeholder="EURUSD"
                disabled={pending}
              />
            </div>
            <div className="w-full min-w-0 space-y-1.5 sm:min-w-40 sm:flex-1">
              <Label htmlFor="scanner-run-profile">Strategy profile</Label>
              <Select value={profile} onValueChange={setProfile}>
                <SelectTrigger id="scanner-run-profile" className="w-full">
                  <SelectValue placeholder="Configured defaults" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Configured defaults</SelectItem>
                  {SCANNER_STRATEGY_PROFILES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="submit"
              disabled={pending}
              className="w-full min-h-9 sm:w-auto"
              data-testid="scanner-run-submit"
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
              Request scan
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => router.refresh()}
              disabled={pending}
              className="w-full min-h-9 sm:w-auto"
              data-testid="scanner-refresh"
            >
              <RefreshCw className="size-4" />
              Refresh
            </Button>
          </form>
          {!enabled ? (
            <p className="mt-3 text-xs text-warning">
              The scanner is currently disabled. Requests can be queued, but no evaluations will run
              until it is enabled in Settings.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card data-testid="scanner-ranked-candidates">
        <CardHeader>
          <CardTitle className="text-base">Ranked candidates</CardTitle>
          <CardDescription>
            Ranking is a heuristic over transparent evidence — not a prediction or a trade signal.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <ScannerCandidateTable
            candidates={rankedCandidates}
            ranked={data.rankedCandidates}
            emptyMessage="No ranked candidates yet. Run a scan or check your watchlists and settings."
          />
        </CardContent>
      </Card>

      <Card data-testid="scanner-latest-candidates">
        <CardHeader>
          <CardTitle className="text-base">Latest detections</CardTitle>
          <CardDescription>
            Most recent evaluations, including blocked and insufficient-data results.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <ScannerCandidateTable
            candidates={data.latestCandidates}
            emptyMessage="No candidates have been evaluated yet."
          />
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card data-testid="scanner-alerts">
          <CardHeader>
            <CardTitle className="text-base">Alerts</CardTitle>
            <CardDescription>
              Alerts are off by default; enable a channel in Settings.
            </CardDescription>
          </CardHeader>
          <CardContent className="px-0">
            <div className="min-w-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Kind</TableHead>
                    <TableHead>Symbol</TableHead>
                    <TableHead>Channel</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.alerts.map((a) => (
                    <TableRow key={a.id} data-testid={`scanner-alert-row-${a.id}`}>
                      <TableCell className="text-xs">
                        {String(a.kind).replaceAll("_", " ")}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{a.symbol ?? "—"}</TableCell>
                      <TableCell className="text-xs">{a.channel}</TableCell>
                      <TableCell>
                        <Badge variant={statusTone(a.status)}>{a.status}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatUtc(a.createdAt)}
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={a.status === "ACKNOWLEDGED" || pending}
                          onClick={() => onAcknowledge(a.id)}
                          data-testid={`scanner-alert-ack-${a.id}`}
                        >
                          {ackId === a.id && pending
                            ? "Working…"
                            : a.status === "ACKNOWLEDGED"
                              ? "Done"
                              : "Acknowledge"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                  {data.alerts.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-xs text-muted-foreground">
                        No alerts have been generated.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        <Card data-testid="scanner-jobs">
          <CardHeader>
            <CardTitle className="text-base">Scan queue</CardTitle>
            <CardDescription>
              Queued, running and recently completed background jobs.
            </CardDescription>
          </CardHeader>
          <CardContent className="px-0">
            <div className="min-w-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Kind</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Requested</TableHead>
                    <TableHead>Attempts</TableHead>
                    <TableHead>Last error</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.jobs.map((j) => (
                    <TableRow key={j.id} data-testid={`scanner-job-row-${j.id}`}>
                      <TableCell className="text-xs">{j.kind}</TableCell>
                      <TableCell>
                        <Badge variant={statusTone(j.status)}>{j.status}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatUtc(j.requestedAt)}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">{j.attempts}</TableCell>
                      <TableCell className="max-w-48 truncate text-xs text-loss">
                        {j.lastError ?? "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                  {data.jobs.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-xs text-muted-foreground">
                        No scan jobs have been requested.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
