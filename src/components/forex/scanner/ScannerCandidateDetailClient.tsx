"use client";

/**
 * Phase 17 — candidate detail with full disclosure.
 *
 * Everything that contributed to the score is visible: evidence rows,
 * provenance, timeframe alignment, trade-plan assumptions, news and risk
 * results, lifecycle, evaluations and any recorded outcome. No score is a
 * probability, and no lookahead or partial-candle data is used.
 */
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { updateScannerCandidateAction } from "@/server/actions/forex-scanner";
import {
  SCANNER_STATUSES,
  type ScannerCandidateDetail,
  type ScannerStatus,
} from "@/lib/scanner/types";
import { formatUtc, statusTone } from "@/components/forex/scanner/ScannerCandidateTable";
import { ScannerEvidencePanel } from "@/components/forex/scanner/ScannerEvidencePanel";
import { ScannerRiskNotice } from "@/components/forex/scanner/ScannerRiskNotice";

type ActionMessage = { kind: "success" | "error"; text: string } | null;

export function ScannerCandidateDetailClient({ candidate }: { candidate: ScannerCandidateDetail }) {
  const router = useRouter();
  const [message, setMessage] = useState<ActionMessage>(null);
  const [pending, startTransition] = useTransition();

  const latest = candidate.evaluations[0];
  const news = latest?.newsResult;
  const risk = latest?.riskResult;
  const strategy = latest?.strategyResult;
  const conflicts = candidate.evidence.filter((e) => e.status === "CONFLICT").map((e) => e.label);
  const missing = candidate.evidence.filter((e) => e.status === "MISSING").map((e) => e.label);
  const hardBlocks = (risk?.violatedRules ?? [])
    .filter((r) => r.action === "BLOCK")
    .map((r) => `${r.code}: ${r.message}`);
  const warnings = [
    ...(risk?.warnings ?? []).map((w) => `${w.code}: ${w.message}`),
    ...(news?.reasons ?? []).map((r) => `${r.code}: ${r.message}`),
  ];

  function update(patch: { status?: ScannerStatus; pinned?: boolean; dismissed?: boolean }) {
    setMessage(null);
    startTransition(async () => {
      const res = await updateScannerCandidateAction(candidate.id, patch);
      setMessage({ kind: res.ok ? "success" : "error", text: res.message });
      if (res.ok) router.refresh();
    });
  }

  return (
    <div className="space-y-6" data-testid="scanner-candidate-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Link href="/app/forex/scanner" className="action-link">
          ← Scanner
        </Link>
        <div className="w-full sm:w-auto">
          <h1 className="text-2xl font-bold tracking-tight">
            {candidate.symbol}{" "}
            <span className="text-base font-normal text-muted-foreground">
              {candidate.direction}
            </span>
          </h1>
          <p className="text-sm text-muted-foreground">
            {candidate.strategyId} v{candidate.strategyVersion} · {candidate.timeframe} ·{" "}
            {candidate.session ?? "session not recorded"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={statusTone(candidate.status)}>
            {candidate.status.replaceAll("_", " ")}
          </Badge>
          <Badge variant={statusTone(candidate.quality)}>
            {candidate.quality.replaceAll("_", " ")}
          </Badge>
          <Badge variant="outline">{candidate.decision.replaceAll("_", " ")}</Badge>
          <span className="text-lg font-bold tabular-nums" data-testid="scanner-candidate-score">
            {candidate.score.toFixed(0)}
            <span className="text-xs font-normal text-muted-foreground"> / 100</span>
          </span>
        </div>
      </div>

      <ScannerRiskNotice />

      <div
        className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
        data-testid="scanner-candidate-lookahead-note"
      >
        <strong className="text-foreground">Completed candles only — no lookahead.</strong> This
        candidate was evaluated from closed candles available at the recorded evaluation time.
        Partial candles, future bars and hindsight are excluded. Stale or missing inputs are shown
        with their data status and are never presented as live.
      </div>

      {message ? (
        <p
          role="status"
          data-testid="scanner-candidate-message"
          className={
            message.kind === "success"
              ? "rounded-md border border-profit/40 bg-profit/10 p-2.5 text-xs text-profit"
              : "rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
          }
        >
          {message.text}
        </p>
      ) : null}

      <Card data-testid="scanner-candidate-actions">
        <CardHeader>
          <CardTitle className="text-base">Candidate lifecycle controls</CardTitle>
          <CardDescription>
            Changing the status only updates this watchlist; it does not place a trade.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="w-full min-w-0 space-y-1.5 sm:min-w-44 sm:flex-1">
            <Label className="text-xs font-medium" htmlFor="scanner-candidate-status">
              Status
            </Label>
            <Select
              value={candidate.status}
              onValueChange={(value) => update({ status: value as ScannerStatus })}
              disabled={pending}
            >
              <SelectTrigger id="scanner-candidate-status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCANNER_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s.replaceAll("_", " ")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            variant="outline"
            className="min-h-9"
            disabled={pending}
            onClick={() => update({ pinned: !candidate.pinned })}
            data-testid="scanner-candidate-pin"
          >
            {candidate.pinned ? "Unpin" : "Pin"}
          </Button>
          <Button
            variant="outline"
            className="min-h-9"
            disabled={pending || candidate.dismissed}
            onClick={() => update({ dismissed: true })}
            data-testid="scanner-candidate-dismiss"
          >
            Dismiss
          </Button>
          {pending ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
        </CardContent>
      </Card>

      <Card data-testid="scanner-candidate-summary">
        <CardHeader>
          <CardTitle className="text-base">Summary</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>{candidate.summary}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>Last evaluated: {formatUtc(candidate.lastEvaluatedAt)}</span>
            <span>Expires: {formatUtc(candidate.expiresAt)}</span>
            <span>Risk: {candidate.riskStatus ?? "not recorded"}</span>
            <span>News risk: {candidate.newsRisk ?? "not recorded"}</span>
            <span>Similar setups: {candidate.concentrationGroup}</span>
          </div>
        </CardContent>
      </Card>

      <Card data-testid="scanner-candidate-plan">
        <CardHeader>
          <CardTitle className="text-base">Trade plan assumptions</CardTitle>
          <CardDescription>Illustrative levels only — no order is placed.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Fact
              label="Entry zone"
              value={
                candidate.entryZone
                  ? `${candidate.entryZone.low} – ${candidate.entryZone.high}`
                  : "—"
              }
            />
            <Fact label="Stop loss" value={candidate.stopLoss ?? "—"} />
            <Fact label="R:R" value={candidate.rr ?? "—"} />
            <Fact
              label="Take profits"
              value={candidate.takeProfits.length ? candidate.takeProfits.join(", ") : "—"}
            />
            <Fact label="Position size" value={candidate.plan?.positionSizeEstimate ?? "—"} />
            <Fact label="Risk percent" value={candidate.plan?.riskPercent ?? "—"} />
            <Fact label="Entry trigger" value={candidate.plan?.entryTrigger ?? "—"} />
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Assumptions
            </div>
            <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
              {(candidate.plan?.assumptions ?? []).length === 0 ? (
                <li>No assumptions were recorded.</li>
              ) : (
                candidate.plan?.assumptions.map((a, i) => <li key={`${a}-${i}`}>• {a}</li>)
              )}
            </ul>
          </div>
        </CardContent>
      </Card>

      <Card data-testid="scanner-candidate-evidence">
        <CardHeader>
          <CardTitle className="text-base">Score evidence and component breakdown</CardTitle>
        </CardHeader>
        <CardContent>
          <ScannerEvidencePanel
            evidence={candidate.evidence}
            conflicts={conflicts}
            missing={missing}
            hardBlocks={hardBlocks}
            warnings={warnings}
          />
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card data-testid="scanner-candidate-alignment">
          <CardHeader>
            <CardTitle className="text-base">Timeframe alignment</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <SimpleTable
              headers={["Timeframe", "Status", "Analysis", "Detail"]}
              rows={candidate.alignment.map((a) => [
                String(a.timeframe),
                a.status,
                a.analysis,
                a.detail ?? "—",
              ])}
              empty="No timeframe alignment rows recorded."
            />
          </CardContent>
        </Card>

        <Card data-testid="scanner-candidate-data-status">
          <CardHeader>
            <CardTitle className="text-base">Data status</CardTitle>
            <CardDescription>
              Stale or incomplete inputs are labelled, never shown as live.
            </CardDescription>
          </CardHeader>
          <CardContent className="px-0">
            <SimpleTable
              headers={["Symbol / TF", "Provider", "Freshness", "Candles", "Usable", "Note"]}
              rows={candidate.dataStatus.map((d) => [
                `${d.symbol} ${d.timeframe}`,
                d.provider,
                d.freshness,
                String(d.candles),
                d.usable ? "yes" : "NO",
                d.stalenessWarning ?? d.reason ?? "—",
              ])}
              empty="No data-status rows recorded."
            />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card data-testid="scanner-candidate-news">
          <CardHeader>
            <CardTitle className="text-base">News context</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex flex-wrap gap-2">
              <Badge variant={statusTone(news?.outcome ?? "UNKNOWN")}>
                {news?.outcome ?? "not recorded"}
              </Badge>
              <Badge variant={statusTone(news?.blackoutStatus ?? "UNAVAILABLE")}>
                blackout: {news?.blackoutStatus ?? "UNAVAILABLE"}
              </Badge>
              <Badge variant="outline">calendar: {news?.dataStatus ?? "UNKNOWN"}</Badge>
            </div>
            <ul className="space-y-1 text-muted-foreground">
              {(news?.reasons ?? []).length === 0 ? (
                <li>No news reasons recorded.</li>
              ) : (
                news?.reasons.map((r, i) => (
                  <li key={`${r.code}-${i}`}>
                    • {r.code}: {r.message}
                  </li>
                ))
              )}
            </ul>
            <SimpleTable
              headers={["Event", "Currency", "Impact", "Scheduled (UTC)"]}
              rows={(news?.relevantEvents ?? []).map((e) => [
                e.eventName,
                e.currency,
                e.impact,
                formatUtc(e.scheduledAt),
              ])}
              empty="No relevant events recorded."
            />
          </CardContent>
        </Card>

        <Card data-testid="scanner-candidate-risk">
          <CardHeader>
            <CardTitle className="text-base">Risk context</CardTitle>
            <CardDescription>
              These checks inform research only; risk rules are applied when a trade is placed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={statusTone(risk?.outcome ?? "UNKNOWN")}>
                {risk?.outcome ?? "not recorded"}
              </Badge>
              <span className="text-muted-foreground">Account: {risk?.accountId ?? "none"}</span>
            </div>
            <p className="text-muted-foreground">
              Reason codes:{" "}
              {risk?.reasonCodes.length ? risk.reasonCodes.join(", ") : "none recorded"}
            </p>
            <ul className="space-y-1 text-muted-foreground">
              {(risk?.violatedRules ?? []).length === 0 ? (
                <li>No violated rules recorded.</li>
              ) : (
                risk?.violatedRules.map((r, i) => (
                  <li
                    key={`${r.code}-${i}`}
                    className={r.action === "BLOCK" ? "text-loss" : "text-warning"}
                  >
                    • {r.message} ({r.action === "BLOCK" ? "blocked" : "warning"})
                  </li>
                ))
              )}
            </ul>
            <ul className="space-y-1 text-muted-foreground">
              {(risk?.assumptions ?? []).map((a, i) => (
                <li key={`${a}-${i}`}>• Assumption: {a}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      <Card data-testid="scanner-candidate-strategy">
        <CardHeader>
          <CardTitle className="text-base">Strategy evaluation</CardTitle>
          <CardDescription>
            Evaluated against the saved strategy version; later edits do not change this result.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <p className="text-muted-foreground">
            Strategy profile: {strategy?.profile ?? "—"} · Result:{" "}
            {strategy?.passed ? "Passed" : "Failed"} · Required conditions met:{" "}
            {strategy?.requiredConditionsPassed ?? 0} of{" "}
            {(strategy?.requiredConditionsPassed ?? 0) + (strategy?.requiredConditionsFailed ?? 0)}
          </p>
          {strategy?.explanation ? <p>{strategy.explanation}</p> : null}
          <SimpleTable
            headers={["Condition", "Scope", "Result", "Required"]}
            rows={(strategy?.conditionResults ?? []).map((c) => [
              c.text,
              c.scope,
              c.result,
              c.required ? "yes" : "no",
            ])}
            empty="No condition results recorded."
          />
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card data-testid="scanner-candidate-lifecycle">
          <CardHeader>
            <CardTitle className="text-base">Lifecycle timeline</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <SimpleTable
              headers={["From", "To", "Reason", "At (UTC)"]}
              rows={candidate.lifecycle.map((l) => [
                l.fromStatus,
                l.toStatus,
                l.reason,
                formatUtc(l.createdAt),
              ])}
              empty="No lifecycle transitions recorded."
            />
          </CardContent>
        </Card>

        <Card data-testid="scanner-candidate-evaluations">
          <CardHeader>
            <CardTitle className="text-base">Evaluations</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <SimpleTable
              headers={["Evaluated (UTC)", "Score", "Quality", "Decision"]}
              rows={candidate.evaluations.map((e) => [
                formatUtc(e.evaluatedAt),
                e.score.toFixed(0),
                e.quality,
                e.decision,
              ])}
              empty="No evaluations recorded."
            />
          </CardContent>
        </Card>
      </div>

      <Card data-testid="scanner-candidate-outcome">
        <CardHeader>
          <CardTitle className="text-base">Outcome disclosure</CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {candidate.outcome ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>Kind: {candidate.outcome.kind}</span>
              <span>Result: {candidate.outcome.result ?? "—"}</span>
              <span>P/L: {candidate.outcome.pnl ?? "—"}</span>
              <span>Note: {candidate.outcome.note ?? "—"}</span>
            </div>
          ) : (
            <p>
              No outcome is linked to this candidate. A recorded outcome is descriptive only and
              does not imply that scanner scores predict future results.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border p-2">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xs font-medium break-words">{value || "—"}</div>
    </div>
  );
}

function SimpleTable({
  headers,
  rows,
  empty,
}: {
  headers: string[];
  rows: string[][];
  empty: string;
}) {
  return (
    <div
      className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
      role="region"
      aria-label="Scrollable evidence table"
      tabIndex={0}
    >
      <Table>
        <TableHeader>
          <TableRow>
            {headers.map((h) => (
              <TableHead key={h}>{h}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            <TableRow key={i}>
              {row.map((cell, j) => (
                <TableCell key={j} className="max-w-64 text-xs text-muted-foreground">
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
          {rows.length === 0 ? (
            <TableRow>
              <TableCell
                colSpan={headers.length}
                className="text-center text-xs text-muted-foreground"
              >
                {empty}
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  );
}
