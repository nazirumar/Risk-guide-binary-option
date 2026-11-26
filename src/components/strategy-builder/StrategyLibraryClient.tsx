"use client";

/**
 * Phase 13 — Strategy Library (spec §12): my strategies, favorites, archived,
 * templates; per-card validation status / rule count / last backtest; actions:
 * edit, duplicate, archive, delete, export, favorite, backtest-link.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  listBuilderStrategiesAction,
  createStrategyAction,
  duplicateStrategyAction,
  archiveStrategyAction,
  deleteBuilderStrategyAction,
  toggleFavoriteAction,
  exportStrategyAction,
} from "@/server/actions/strategy-builder";

interface StrategyRow {
  id: string;
  name: string;
  description: string;
  category: string;
  marketType: string;
  supportedInstruments: string[];
  entryTimeframe: string;
  htfTimeframe: string | null;
  currentVersion: number;
  status: string;
  favorite: boolean;
  source: string;
  validationStatus: string | null;
  conditionCount: number;
  lastBacktestAt: string | null;
  updatedAt: string;
}
interface TemplateRow {
  key: string;
  title: string;
  category: string;
  description: string;
  entryTimeframe: string;
  htfTimeframe: string | null;
  conditionCount: number;
}

const STATUS_STYLE: Record<string, string> = {
  VALID: "border-emerald-600/40 text-emerald-700",
  VALID_WITH_WARNINGS: "border-amber-600/40 text-amber-700",
  INVALID: "border-red-600/40 text-red-700",
  INSUFFICIENT_DATA: "border-sky-600/40 text-sky-700",
};

export function StrategyLibraryClient() {
  const [rows, setRows] = useState<StrategyRow[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = await listBuilderStrategiesAction();
    if (list.ok) {
      setRows(list.strategies as StrategyRow[]);
      setTemplates(list.templates as TemplateRow[]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const downloadExport = async (id: string, name: string): Promise<void> => {
    const res = await exportStrategyAction({ strategyId: id });
    if (res.ok) {
      const blob = new Blob([res.payload], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${name.replace(/\s+/g, "-").toLowerCase()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } else setMessage(res.message);
  };

  const visible = rows.filter((r) =>
    showArchived ? r.status === "ARCHIVED" : r.status === "ACTIVE",
  );
  const favorites = visible.filter((r) => r.favorite);

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Strategy library</h1>
        <nav className="ml-auto flex flex-wrap gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-research">
            Research
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting">
            Backtesting
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      <div className="flex flex-wrap gap-2 text-sm">
        <Button size="sm" onClick={() => window.location.assign("/app/forex-strategies/builder")}>
          + New blank strategy
        </Button>
        <Button size="sm" variant="outline" onClick={() => setShowArchived(!showArchived)}>
          {showArchived ? "Show active" : "Show archived"}
        </Button>
        <span className="text-xs text-muted-foreground self-center">
          {visible.length} strategies · private to your account
        </span>
      </div>

      {favorites.length > 0 && !showArchived && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">★ Favorites</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 md:grid-cols-2">
            {visible.filter((r) => r.favorite).map((r) => card(r))}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            My strategies {showArchived ? "(archived)" : ""}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 md:grid-cols-2">
          {visible.filter((r) => !r.favorite || showArchived).map((r) => card(r))}
          {visible.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No strategies yet — start from a template below or create a blank one.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Built-in templates (§13 — duplicate &amp; customize)
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 md:grid-cols-2">
          {templates.map((t) => (
            <div key={t.key} className="rounded-md border border-border/60 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{t.title}</span>
                <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">
                  {t.category}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {t.conditionCount} rules · {t.entryTimeframe}
                  {t.htfTimeframe ? ` + ${t.htfTimeframe}` : ""}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{t.description}</p>
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void (async () => {
                      const res = await createStrategyAction({ templateKey: t.key });
                      setMessage(res.message);
                      if (res.ok)
                        window.location.assign(
                          `/app/forex-strategies/builder?id=${res.strategyId}`,
                        );
                    })()
                  }
                >
                  Use template
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );

  function card(r: StrategyRow): React.ReactNode {
    return (
      <div key={r.id} className="rounded-md border border-border/60 p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-label="Toggle favorite"
            className={r.favorite ? "text-amber-500" : "text-muted-foreground"}
            onClick={() =>
              void (async () => {
                await toggleFavoriteAction(r.id);
                void load();
              })
            }
          >
            ★
          </button>
          <Link
            className="font-semibold underline"
            href={`/app/forex-strategies/builder?id=${r.id}`}
          >
            {r.name}
          </Link>
          <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">
            {r.category}
          </span>
          {r.validationStatus && (
            <span
              className={`rounded border px-1 text-[10px] ${STATUS_STYLE[r.validationStatus] ?? ""}`}
            >
              {r.validationStatus}
            </span>
          )}
          <span className="ml-auto text-[10px] text-muted-foreground">
            v{r.currentVersion} · {r.conditionCount} rules · {r.entryTimeframe}
            {r.htfTimeframe ? ` + ${r.htfTimeframe}` : ""}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{r.description || "No description."}</p>
        <p className="mt-1 text-[10px] text-muted-foreground">
          {r.supportedInstruments.join(", ") || "any instrument"} · last backtest:{" "}
          {r.lastBacktestAt ? r.lastBacktestAt.slice(0, 10) : "never"} · updated{" "}
          {r.updatedAt.slice(0, 10)}
        </p>
        <div className="mt-2 flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => window.location.assign(`/app/forex-strategies/builder?id=${r.id}`)}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() =>
              void (async () => {
                const res = await duplicateStrategyAction(r.id);
                setMessage(res.message);
                void load();
              })()
            }
          >
            Duplicate
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() => void downloadExport(r.id, r.name)}
          >
            Export
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() =>
              void (async () => {
                const res = await archiveStrategyAction({
                  strategyId: r.id,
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
                const res = await deleteBuilderStrategyAction(r.id);
                setMessage(res.message);
                void load();
              })()
            }
          >
            Delete
          </Button>
        </div>
      </div>
    );
  }
}
