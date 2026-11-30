"use client";

/**
 * Phase 17 — scanner analytics and data-integrity disclosure.
 *
 * All aggregates come from precomputed server data. Counts describe stored
 * candidate records; they are not evidence that a score predicts outcomes.
 */
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ScannerRiskNotice } from "@/components/forex/scanner/ScannerRiskNotice";
import type { ScannerAnalyticsDTO } from "@/lib/scanner/types";

function entries(record: Record<string, number>): Array<[string, number]> {
  return Object.entries(record).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function ScannerAnalyticsClient({ analytics }: { analytics: ScannerAnalyticsDTO }) {
  return (
    <div className="space-y-6" data-testid="scanner-analytics">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Scanner analytics</h1>
        <p className="text-sm text-muted-foreground">
          Counts of saved scanner results and data-quality checks.
        </p>
      </div>

      <ScannerRiskNotice />

      <div
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        data-testid="scanner-analytics-cards"
      >
        <StatCard title="Total candidates" value={analytics.totalCandidates} />
        <StatCard title="Alerts sent" value={analytics.alertsSent} />
        <StatCard
          title="Data-integrity warnings"
          value={analytics.dataIntegrityWarnings}
          tone={analytics.dataIntegrityWarnings > 0 ? "warn" : "ok"}
        />
        <StatCard
          title="Completed-candle checks passed"
          value={analytics.lookaheadChecksPassed}
          tone={analytics.lookaheadChecksPassed > 0 ? "ok" : "muted"}
        />
      </div>

      <div className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
        <strong className="text-foreground">Completed candles only.</strong> Checked evaluations use
        completed candles only — no future bars and no partial-candle assumptions. Records with a
        failed or missing check are not used for research.
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <CountCard
          title="By decision"
          rows={entries(analytics.byDecision)}
          testId="scanner-analytics-decision"
        />
        <CountCard
          title="By quality"
          rows={entries(analytics.byQuality)}
          testId="scanner-analytics-quality"
        />
        <CountCard
          title="By direction"
          rows={entries(analytics.byDirection)}
          testId="scanner-analytics-direction"
        />
        <Card data-testid="scanner-analytics-symbol">
          <CardHeader>
            <CardTitle className="text-base">By symbol</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <div
              className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
              role="region"
              aria-label="Scrollable scanner analytics table"
              tabIndex={0}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Symbol</TableHead>
                    <TableHead>Count</TableHead>
                    <TableHead>Average score</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {analytics.bySymbol.map((row) => (
                    <TableRow key={row.symbol}>
                      <TableCell className="font-mono text-xs">{row.symbol}</TableCell>
                      <TableCell className="tabular-nums text-xs">{row.count}</TableCell>
                      <TableCell className="tabular-nums text-xs">
                        {row.averageScore.toFixed(1)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {analytics.bySymbol.length === 0 ? <EmptyRow colSpan={3} /> : null}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card data-testid="scanner-analytics-daily">
        <CardHeader>
          <CardTitle className="text-base">Daily activity</CardTitle>
          <CardDescription>
            Detections, ready candidates and blocked results by UTC day.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <div
            className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
            role="region"
            aria-label="Scrollable scanner analytics table"
            tabIndex={0}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date (UTC)</TableHead>
                  <TableHead>Detected</TableHead>
                  <TableHead>Ready</TableHead>
                  <TableHead>Blocked</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.daily.map((d) => (
                  <TableRow key={d.date}>
                    <TableCell className="text-xs">{d.date}</TableCell>
                    <TableCell className="tabular-nums text-xs">{d.detected}</TableCell>
                    <TableCell className="tabular-nums text-xs">{d.ready}</TableCell>
                    <TableCell className="tabular-nums text-xs">{d.blocked}</TableCell>
                  </TableRow>
                ))}
                {analytics.daily.length === 0 ? <EmptyRow colSpan={4} /> : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function StatCard({
  title,
  value,
  tone = "default",
}: {
  title: string;
  value: number;
  tone?: "default" | "ok" | "warn" | "muted";
}) {
  return (
    <Card className="gap-1 p-4">
      <CardDescription>{title}</CardDescription>
      <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      {tone !== "default" ? (
        <Badge variant={tone === "warn" ? "destructive" : tone === "ok" ? "default" : "secondary"}>
          {tone === "warn" ? "review" : tone === "ok" ? "clean" : "no data"}
        </Badge>
      ) : null}
    </Card>
  );
}

function CountCard({
  title,
  rows,
  testId,
}: {
  title: string;
  rows: Array<[string, number]>;
  testId: string;
}) {
  return (
    <Card data-testid={testId}>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="px-0">
        <div
          className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
          role="region"
          aria-label="Scrollable scanner analytics table"
          tabIndex={0}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bucket</TableHead>
                <TableHead>Count</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(([key, count]) => (
                <TableRow key={key}>
                  <TableCell className="text-xs">{key.replaceAll("_", " ")}</TableCell>
                  <TableCell className="tabular-nums text-xs">{count}</TableCell>
                </TableRow>
              ))}
              {rows.length === 0 ? <EmptyRow colSpan={2} /> : null}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function EmptyRow({ colSpan }: { colSpan: number }) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="text-center text-xs text-muted-foreground">
        No records.
      </TableCell>
    </TableRow>
  );
}
