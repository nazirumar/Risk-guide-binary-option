"use client";

/**
 * Phase 14 — Robustness reports library (§15).
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { listRobustnessReportsAction } from "@/server/actions/robustness";

const CLASS_STYLE: Record<string, string> = {
  ROBUST: "text-emerald-700",
  MODERATELY_ROBUST: "text-sky-700",
  FRAGILE: "text-amber-700",
  LIKELY_OVERFITTED: "text-red-700",
  INSUFFICIENT_DATA: "text-muted-foreground",
};

export function RobustnessListClient() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listRobustnessReportsAction>> | null>(
    null,
  );

  const load = useCallback(async () => {
    setRows(await listRobustnessReportsAction());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Robustness reports</h1>
        <Link
          className="ml-auto text-sm text-primary underline"
          href="/app/forex-strategy-portfolio"
        >
          ← Portfolio lab
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">
        Transparent, evidence-based classifications (ROBUST → LIKELY_OVERFITTED). The score is a
        rule-based research heuristic — NOT a probability of future profitability (§7).
      </p>
      <div className="grid gap-2 md:grid-cols-2">
        {rows?.ok &&
          rows.reports.map((r) => (
            <Card key={r.id}>
              <CardContent className="py-3 text-sm">
                <Link className="font-semibold underline" href={`/app/forex-robustness/${r.id}`}>
                  {r.kind === "STRATEGY" ? "Strategy" : "Portfolio"} report · {r.scopeId.slice(-8)}
                  {r.versionNumber ? ` v${r.versionNumber}` : ""}
                </Link>
                <p className={`mt-1 font-semibold ${CLASS_STYLE[r.classification] ?? ""}`}>
                  {r.classification} · score {r.score}/100
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {r.createdAt.slice(0, 16).replace("T", " ")}
                </p>
              </CardContent>
            </Card>
          ))}
        {rows?.ok && rows.reports.length === 0 && (
          <Card>
            <CardContent className="py-3 text-xs text-muted-foreground">
              No reports yet — build one from a portfolio dashboard or run walk-forward first.
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
