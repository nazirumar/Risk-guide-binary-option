"use client";

/**
 * Phase 14 — Portfolio library (§18): list, open, archive, delete.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  listPortfoliosAction,
  archivePortfolioAction,
  deletePortfolioAction,
} from "@/server/actions/portfolio";

interface Row {
  id: string;
  name: string;
  description: string;
  status: string;
  instruments: string[];
  timeframes: string[];
  startDate: string;
  endDate: string;
  currentVersion: number;
  strategyCount: number;
  allocationMethod: string;
  lastSimulation: { id: string; status: string; createdAt: string } | null;
  updatedAt: string;
}

export function PortfolioLibraryClient() {
  const [rows, setRows] = useState<Row[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await listPortfoliosAction();
    if (res.ok) setRows(res.portfolios as Row[]);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = rows.filter((r) =>
    showArchived ? r.status === "ARCHIVED" : r.status === "ACTIVE",
  );

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Strategy portfolio lab</h1>
        <nav className="ml-auto flex flex-wrap gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-robustness">
            Robustness reports
          </Link>
          <Link className="text-primary underline" href="/app/forex-strategies">
            Strategy Builder
          </Link>
        </nav>
      </div>
      <p className="text-xs text-muted-foreground">
        Research &amp; simulation only — no live broker execution. Portfolios reference EXACT
        strategy versions; editing a strategy later never silently alters past results (§2).
      </p>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      <div className="flex flex-wrap gap-2 text-sm">
        <Button
          size="sm"
          onClick={() => window.location.assign("/app/forex-strategy-portfolio/new")}
        >
          + New portfolio
        </Button>
        <Button size="sm" variant="outline" onClick={() => setShowArchived(!showArchived)}>
          {showArchived ? "Show active" : "Show archived"}
        </Button>
        <span className="text-xs text-muted-foreground self-center">
          {visible.length} portfolios
        </span>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        {visible.map((r) => (
          <Card key={r.id}>
            <CardContent className="py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  className="font-semibold underline"
                  href={`/app/forex-strategy-portfolio/${r.id}`}
                >
                  {r.name}
                </Link>
                <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">
                  {r.allocationMethod}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  v{r.currentVersion} · {r.strategyCount} strategies · {r.startDate} → {r.endDate}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {r.description || "No description."}
              </p>
              <p className="mt-1 text-[10px] text-muted-foreground">
                {r.instruments.join(", ")} · {r.timeframes.join(", ")} · last sim:{" "}
                {r.lastSimulation
                  ? `${r.lastSimulation.status} @ ${r.lastSimulation.createdAt.slice(0, 10)}`
                  : "never"}
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => window.location.assign(`/app/forex-strategy-portfolio/${r.id}`)}
                >
                  Open
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() =>
                    void (async () => {
                      const res = await archivePortfolioAction({
                        portfolioId: r.id,
                        status: r.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE",
                      });
                      setMessage(res.message);
                      void load();
                    })()
                  }
                >
                  {r.status === "ACTIVE" ? "Archive" : "Unarchive"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs text-red-600"
                  onClick={() =>
                    void (async () => {
                      const res = await deletePortfolioAction({ portfolioId: r.id });
                      setMessage(res.message);
                      void load();
                    })()
                  }
                >
                  Delete
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
        {visible.length === 0 && (
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">No portfolios yet</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Create one from your saved builder strategies (exact versions are frozen into the
              composition).
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
