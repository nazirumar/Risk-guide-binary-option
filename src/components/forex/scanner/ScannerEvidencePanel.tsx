"use client";

import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatUtc, statusTone } from "@/components/forex/scanner/ScannerCandidateTable";
import type {
  ScannerEvidence,
  ScannerEvidenceCategory,
  ScannerScoreComponent,
} from "@/lib/scanner/types";

/**
 * Phase 17 — transparent evidence and score-component breakdown.
 *
 * Shows exactly which evidence contributed, its status, relative weight,
 * source and observation timestamp. Weights are relative contributions, NOT
 * probabilities; hard blocks and missing data are surfaced explicitly.
 */
type Grouped = {
  category: ScannerEvidenceCategory;
  codes: string[];
  weight: number;
  pass: number;
  fail: number;
  other: number;
};

function groupEvidence(evidence: ScannerEvidence[]): Grouped[] {
  const map = new Map<string, Grouped>();
  for (const e of evidence) {
    const current =
      map.get(e.category) ??
      ({ category: e.category, codes: [], weight: 0, pass: 0, fail: 0, other: 0 } as Grouped);
    current.codes.push(e.code);
    current.weight += e.weight ?? 0;
    if (e.status === "PASS") current.pass += 1;
    else if (e.status === "FAIL") current.fail += 1;
    else current.other += 1;
    map.set(e.category, current);
  }
  return Array.from(map.values()).sort((a, b) => b.weight - a.weight);
}

export function ScannerEvidencePanel({
  evidence,
  components,
  conflicts = [],
  missing = [],
  hardBlocks = [],
  warnings = [],
}: {
  evidence: ScannerEvidence[];
  components?: ScannerScoreComponent[];
  conflicts?: string[];
  missing?: string[];
  hardBlocks?: string[];
  warnings?: string[];
}) {
  const groups = groupEvidence(evidence);

  return (
    <div className="space-y-5" data-testid="scanner-evidence-panel">
      <div>
        <h3 className="mb-1 text-sm font-semibold">Score component breakdown</h3>
        <p className="mb-2 text-xs text-muted-foreground">
          Relative evidence weight after correlated-evidence de-duplication. This is a ranking
          heuristic, not a probability of a winning trade.
        </p>
        <div className="overflow-x-auto rounded-md border border-border">
          <Table data-testid="scanner-score-components">
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>Codes</TableHead>
                <TableHead>Relative weight</TableHead>
                <TableHead>Pass / fail / other</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {components && components.length > 0
                ? components.map((c) => (
                    <TableRow
                      key={c.category}
                      data-testid={`scanner-score-component-${c.category}`}
                    >
                      <TableCell className="font-mono text-xs">{c.category}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {c.codes.join(", ") || "—"}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">
                        raw {c.raw} × {c.weight} = {c.weighted.toFixed(2)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusTone(c.status)}>{c.status}</Badge>
                      </TableCell>
                    </TableRow>
                  ))
                : groups.map((g) => (
                    <TableRow
                      key={g.category}
                      data-testid={`scanner-score-component-${g.category}`}
                    >
                      <TableCell className="font-mono text-xs">{g.category}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {g.codes.join(", ") || "—"}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">{g.weight.toFixed(2)}</TableCell>
                      <TableCell className="tabular-nums text-xs">
                        {g.pass} / {g.fail} / {g.other}
                      </TableCell>
                    </TableRow>
                  ))}
              {!components?.length && groups.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-xs text-muted-foreground">
                    No scored evidence was recorded for this evaluation.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      </div>

      <div>
        <h3 className="mb-1 text-sm font-semibold">Evidence with provenance</h3>
        <p className="mb-2 text-xs text-muted-foreground">
          Every observation records its source, timeframe and UTC observation time. Missing data is
          labelled — it is never treated as live.
        </p>
        <div className="overflow-x-auto rounded-md border border-border">
          <Table data-testid="scanner-evidence-table">
            <TableHeader>
              <TableRow>
                <TableHead>Category / code</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Detail</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Timeframe</TableHead>
                <TableHead>Observed (UTC)</TableHead>
                <TableHead>Level / time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {evidence.map((e, index) => (
                <TableRow key={`${e.code}-${index}`} data-testid={`scanner-evidence-row-${index}`}>
                  <TableCell className="text-xs">
                    <span className="font-mono">{e.category}</span>
                    <span className="mt-0.5 block font-medium">{e.label}</span>
                    <span className="block text-[10px] text-muted-foreground">
                      {e.code}
                      {e.required ? " · required" : ""}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant={statusTone(e.status)}>{e.status}</Badge>
                  </TableCell>
                  <TableCell className="max-w-64 text-xs text-muted-foreground">
                    {e.detail ?? "—"}
                  </TableCell>
                  <TableCell className="text-xs">{e.source}</TableCell>
                  <TableCell className="text-xs">{e.timeframe ?? "—"}</TableCell>
                  <TableCell className="text-xs tabular-nums">{formatUtc(e.observedAt)}</TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {e.level ?? "—"}
                    {e.timestamp ? <span className="block text-[10px]">{e.timestamp}</span> : null}
                  </TableCell>
                </TableRow>
              ))}
              {evidence.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-xs text-muted-foreground">
                    No evidence rows were stored for this candidate.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <NoticeList title="Conflicts" items={conflicts} tone="warning" testId="scanner-conflicts" />
        <NoticeList title="Missing data" items={missing} tone="muted" testId="scanner-missing" />
        <NoticeList
          title="Hard blocks"
          items={hardBlocks}
          tone="danger"
          testId="scanner-hard-blocks"
        />
        <NoticeList title="Warnings" items={warnings} tone="warning" testId="scanner-warnings" />
      </div>
    </div>
  );
}

function NoticeList({
  title,
  items,
  tone,
  testId,
}: {
  title: string;
  items: string[];
  tone: "warning" | "danger" | "muted";
  testId: string;
}) {
  return (
    <div className="rounded-md border border-border p-3" data-testid={testId}>
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title} ({items.length})
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">None recorded.</p>
      ) : (
        <ul className="space-y-1 text-xs">
          {items.map((item, i) => (
            <li
              key={`${item}-${i}`}
              className={
                tone === "danger"
                  ? "text-loss"
                  : tone === "warning"
                    ? "text-warning"
                    : "text-muted-foreground"
              }
            >
              • {item}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
