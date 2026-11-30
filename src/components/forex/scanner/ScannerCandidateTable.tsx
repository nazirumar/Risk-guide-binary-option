"use client";

/**
 * Phase 17 — compact, reusable candidate table.
 *
 * Presentational: callers pass optional pin/dismiss handlers. Every row links
 * to the candidate detail page; no score is described as a probability.
 */
import Link from "next/link";
import { Pin, PinOff, EyeOff } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ScannerCandidateDTO, ScannerRankedCandidate } from "@/lib/scanner/types";

type Tone = "default" | "secondary" | "destructive" | "outline";

export function statusTone(value: string | null | undefined): Tone {
  const v = (value ?? "").toUpperCase();
  if (["BLOCKED", "FAILED", "INVALIDATED", "EXPIRED", "DISMISSED", "FAIL", "BLOCK"].includes(v)) {
    return "destructive";
  }
  if (["READY", "ALERTED", "PINNED", "PASS", "SUCCEEDED", "EXCELLENT", "STRONG"].includes(v)) {
    return "default";
  }
  if (["WATCH", "FORMING", "WAITING_FOR_CONFIRMATION", "PENDING", "MISSING"].includes(v)) {
    return "secondary";
  }
  return "outline";
}

/** Stable UTC timestamp — avoids server/client locale hydration mismatches. */
export function formatUtc(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function dataSummary(candidate: ScannerCandidateDTO): string {
  const rows = candidate.dataStatus ?? [];
  if (rows.length === 0) return "UNKNOWN";
  const usable = rows.filter((r) => r.usable).length;
  if (usable < rows.length) return `STALE (${usable}/${rows.length})`;
  return `OK (${usable}/${rows.length})`;
}

export function ScannerCandidateTable({
  candidates,
  ranked,
  emptyMessage = "No candidates yet. Request a scan after configuring a watchlist.",
  showActions = false,
  busyId = null,
  onPin,
  onDismiss,
}: {
  candidates: ScannerCandidateDTO[];
  ranked?: ScannerRankedCandidate[];
  emptyMessage?: string;
  showActions?: boolean;
  busyId?: string | null;
  onPin?: (candidate: ScannerCandidateDTO) => void;
  onDismiss?: (candidate: ScannerCandidateDTO) => void;
}) {
  const byId = new Map((ranked ?? []).map((r) => [r.id, r]));

  if (candidates.length === 0) {
    return (
      <p
        className="px-4 py-6 text-center text-sm text-muted-foreground"
        data-testid="scanner-candidates-empty"
      >
        {emptyMessage}
      </p>
    );
  }

  return (
    <div data-testid="scanner-candidate-table">
      <Table className="min-w-[1100px]">
        <TableHeader>
          <TableRow>
            {ranked ? <TableHead>Rank</TableHead> : null}
            <TableHead>Symbol</TableHead>
            <TableHead>Direction</TableHead>
            <TableHead>Strategy</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Score</TableHead>
            <TableHead>Quality / decision</TableHead>
            <TableHead>Data</TableHead>
            <TableHead>Risk:reward</TableHead>
            <TableHead>Evaluated</TableHead>
            <TableHead>Detail</TableHead>
            {showActions ? <TableHead>Actions</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {candidates.map((c) => {
            const rank = byId.get(c.id);
            return (
              <TableRow key={c.id} data-testid={`scanner-candidate-row-${c.id}`}>
                {ranked ? (
                  <TableCell className="tabular-nums">
                    {rank ? `#${rank.rank}` : "—"}
                    {rank?.concentrationWarning ? (
                      <span
                        className="ml-1 text-[10px] font-medium text-warning"
                        aria-label="Concentration warning"
                      >
                        ⚠ Concentrated
                      </span>
                    ) : null}
                  </TableCell>
                ) : null}
                <TableCell className="font-mono text-xs font-semibold">
                  <Link
                    href={`/app/forex/scanner/candidate/${c.id}`}
                    className="inline-flex min-h-9 items-center rounded-md px-1.5 text-primary hover:bg-accent hover:underline"
                  >
                    {c.symbol}
                  </Link>
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      c.direction === "LONG"
                        ? "default"
                        : c.direction === "SHORT"
                          ? "destructive"
                          : "secondary"
                    }
                  >
                    {c.direction}
                  </Badge>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {c.strategyId}
                  <span className="block text-[10px]">v{c.strategyVersion}</span>
                </TableCell>
                <TableCell>
                  <Badge variant={statusTone(c.status)}>{c.status.replaceAll("_", " ")}</Badge>
                </TableCell>
                <TableCell className="tabular-nums font-semibold">
                  {rank ? `${rank.rankScore.toFixed(1)}` : c.score.toFixed(0)}
                  <span className="block text-[10px] font-normal text-muted-foreground">
                    {rank ? "rank score" : "/ 100"}
                  </span>
                </TableCell>
                <TableCell className="text-xs">
                  <Badge variant={statusTone(c.quality)}>{c.quality.replaceAll("_", " ")}</Badge>
                  <span className="mt-1 block text-muted-foreground">
                    {c.decision.replaceAll("_", " ")}
                  </span>
                </TableCell>
                <TableCell className="text-xs">{dataSummary(c)}</TableCell>
                <TableCell className="tabular-nums text-xs">{c.rr ?? "—"}</TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {formatUtc(c.lastEvaluatedAt)}
                </TableCell>
                <TableCell>
                  <Button variant="outline" size="sm" asChild className="min-h-9">
                    <Link href={`/app/forex/scanner/candidate/${c.id}`}>Open</Link>
                  </Button>
                </TableCell>
                {showActions ? (
                  <TableCell>
                    <div className="flex gap-1">
                      {onPin ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busyId === c.id}
                          onClick={() => onPin(c)}
                          aria-label={c.pinned ? `Unpin ${c.symbol}` : `Pin ${c.symbol}`}
                          title={c.pinned ? "Unpin" : "Pin"}
                        >
                          {c.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                        </Button>
                      ) : null}
                      {onDismiss ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busyId === c.id || c.dismissed}
                          onClick={() => onDismiss(c)}
                          aria-label={`Dismiss ${c.symbol}`}
                          title={c.dismissed ? "Dismissed" : "Dismiss"}
                        >
                          <EyeOff className="size-4" />
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
