"use client";

/**
 * Phase 11 — Historical data management center (spec §5).
 * CSV import is TWO-STEP (preview+validate → confirm import); MT5 import
 * reuses the Phase 6 candle sync; every dataset shows its quality report.
 */
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  deleteDatasetAction,
  importCsvDatasetAction,
  importMt5DatasetAction,
  listDatasetsAction,
  previewCsvDatasetAction,
} from "@/server/actions/backtesting";
import { TIMEFRAMES, type Timeframe } from "@/lib/backtesting/types";
import type { DataQualityReport } from "@/lib/backtesting/data-quality";

interface DatasetRow {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  source: string;
  status: string;
  candleCount: number;
  fromDate: string | null;
  toDate: string | null;
  qualityReport: DataQualityReport | null;
  createdAt: string;
}

export function BacktestingDataClient() {
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [connections, setConnections] = useState<{ id: string; name: string }[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [csvName, setCsvName] = useState("");
  const [csvSymbol, setCsvSymbol] = useState("EURUSD");
  const [csvTimeframe, setCsvTimeframe] = useState<Timeframe>("M15");
  const [preview, setPreview] = useState<{
    candleCount: number;
    rejectedRows: number;
    errors: { row: number; message: string }[];
    quality: DataQualityReport | null;
    fromDate: string | null;
    toDate: string | null;
  } | null>(null);
  const csvText = useRef<string>("");
  const [mt5Name, setMt5Name] = useState("");
  const [mt5Connection, setMt5Connection] = useState("");
  const [mt5Symbol, setMt5Symbol] = useState("EURUSD");
  const [mt5Timeframe, setMt5Timeframe] = useState<Timeframe>("H1");
  const [mt5From, setMt5From] = useState("");
  const [mt5To, setMt5To] = useState("");

  const load = useCallback(async () => {
    const res = await listDatasetsAction();
    if (res.ok) {
      setDatasets(res.datasets as DatasetRow[]);
      setConnections(res.connections);
      if (res.connections.length > 0 && !mt5Connection) setMt5Connection(res.connections[0].id);
    }
  }, [mt5Connection]);

  useEffect(() => {
    void load();
  }, []);

  const onFile = (file: File | null) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      setMessage("File exceeds the 8 MB limit.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      csvText.current = String(reader.result ?? "");
      setMessage(
        `${file.name} loaded (${Math.round(file.size / 1024)} KB) — run Preview & validate.`,
      );
    };
    reader.readAsText(file);
  };

  const runPreview = () =>
    startTransition(async () => {
      if (!csvText.current) {
        setMessage("Choose a CSV file first.");
        return;
      }
      const res = await previewCsvDatasetAction({
        csv: csvText.current,
        symbol: csvSymbol,
        timeframe: csvTimeframe,
      });
      setPreview(
        res.ok
          ? {
              candleCount: res.candleCount,
              rejectedRows: res.rejectedRows,
              errors: res.errors,
              quality: res.quality,
              fromDate: res.fromDate,
              toDate: res.toDate,
            }
          : null,
      );
      setMessage(res.message);
    });

  const confirmImport = () =>
    startTransition(async () => {
      if (!csvText.current) {
        setMessage("Choose a CSV file first.");
        return;
      }
      if (!csvName) {
        setMessage("Name the dataset first.");
        return;
      }
      const res = await importCsvDatasetAction({
        name: csvName,
        symbol: csvSymbol,
        timeframe: csvTimeframe,
        csv: csvText.current,
      });
      setMessage(res.message);
      if (res.ok) {
        setPreview(null);
        csvText.current = "";
        void load();
      }
    });

  const importMt5 = () =>
    startTransition(async () => {
      if (!mt5Name || !mt5Connection || !mt5From || !mt5To) {
        setMessage("Fill in the MT5 import fields.");
        return;
      }
      const res = await importMt5DatasetAction({
        name: mt5Name,
        connectionId: mt5Connection,
        symbol: mt5Symbol,
        timeframe: mt5Timeframe,
        startDate: mt5From,
        endDate: mt5To,
      });
      setMessage(res.message);
      if (res.ok) void load();
    });

  const remove = (id: string) =>
    startTransition(async () => {
      const res = await deleteDatasetAction(id);
      setMessage(res.message);
      void load();
    });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Historical Data Center</h1>
        <nav className="ml-auto flex flex-wrap gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-backtesting">
            Lab
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/new">
            New backtest
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/history">
            History
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/compare">
            Compare
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      {/* CSV import (§5) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Import CSV dataset</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">
            Required columns: time, open, high, low, close (volume/spread optional). Timestamps
            interpreted as UTC (MT5 `yyyy.MM.dd HH:mm` and ISO accepted). Max 8 MB / 150k rows.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <Label className="text-xs">Name</Label>
              <Input
                className="w-44"
                value={csvName}
                onChange={(e) => setCsvName(e.target.value)}
                placeholder="EURUSD M15 2024"
              />
            </div>
            <div>
              <Label className="text-xs">Symbol</Label>
              <Input
                className="w-28"
                value={csvSymbol}
                onChange={(e) => setCsvSymbol(e.target.value.toUpperCase())}
              />
            </div>
            <div>
              <Label className="text-xs">Timeframe</Label>
              <select
                aria-label="Timeframe"
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={csvTimeframe}
                onChange={(e) => setCsvTimeframe(e.target.value as Timeframe)}
              >
                {TIMEFRAMES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <input
              aria-label="CSV file"
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => onFile(e.target.files?.[0] ?? null)}
              className="text-xs"
            />
            <Button size="sm" variant="outline" onClick={runPreview} disabled={pending}>
              Preview & validate
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={confirmImport}
              disabled={pending || !preview}
            >
              Confirm import
            </Button>
          </div>
          {preview && (
            <div className="rounded-md border border-border/60 p-3 text-xs">
              <p>
                <b>{preview.candleCount}</b> candles · {preview.fromDate?.slice(0, 10)} →{" "}
                {preview.toDate?.slice(0, 10)} · {preview.rejectedRows} rejected rows
              </p>
              {preview.quality && (
                <p className="mt-1">
                  Duplicates: {preview.quality.duplicates} · Invalid OHLC:{" "}
                  {preview.quality.invalidOhlc} · Significant gaps:{" "}
                  {preview.quality.significantGaps} · Ordering issues:{" "}
                  {preview.quality.orderingIssues} · Missing volume: {preview.quality.missingVolume}{" "}
                  · Missing spread: {preview.quality.missingSpread}
                  {preview.quality.completenessPercent != null
                    ? ` · Completeness: ${preview.quality.completenessPercent}%`
                    : ""}
                </p>
              )}
              {preview.errors.length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer">First rejected rows</summary>
                  <ul className="list-disc pl-4">
                    {preview.errors.slice(0, 10).map((e, i) => (
                      <li key={i}>
                        row {e.row}: {e.message}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* MT5 import (§4/§5) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Import from MT5 sync (Phase 6 historical candles)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {connections.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No MT5 connections — connect one via the MT5 sync page first (worker keeps M5 90d /
              H1-D 2y of history).
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <Label className="text-xs">Name</Label>
                <Input
                  className="w-44"
                  value={mt5Name}
                  onChange={(e) => setMt5Name(e.target.value)}
                  placeholder="EURUSD H1 from MT5"
                />
              </div>
              <div>
                <Label className="text-xs">Connection</Label>
                <select
                  aria-label="Connection"
                  className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                  value={mt5Connection}
                  onChange={(e) => setMt5Connection(e.target.value)}
                >
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">Symbol</Label>
                <Input
                  className="w-28"
                  value={mt5Symbol}
                  onChange={(e) => setMt5Symbol(e.target.value.toUpperCase())}
                />
              </div>
              <div>
                <Label className="text-xs">Timeframe</Label>
                <select
                  aria-label="MT5 timeframe"
                  className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                  value={mt5Timeframe}
                  onChange={(e) => setMt5Timeframe(e.target.value as Timeframe)}
                >
                  {TIMEFRAMES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">From</Label>
                <Input
                  className="w-36"
                  type="date"
                  value={mt5From}
                  onChange={(e) => setMt5From(e.target.value)}
                />
              </div>
              <div>
                <Label className="text-xs">To</Label>
                <Input
                  className="w-36"
                  type="date"
                  value={mt5To}
                  onChange={(e) => setMt5To(e.target.value)}
                />
              </div>
              <Button size="sm" variant="outline" onClick={importMt5} disabled={pending}>
                Import dataset
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dataset list */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Datasets ({datasets.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {datasets.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No datasets yet — import CSV or MT5 candles above.
            </p>
          )}
          {datasets.map((d) => (
            <div
              key={d.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-1.5 text-xs"
            >
              <span className="font-semibold">{d.name}</span>
              <span className="text-muted-foreground">
                {d.symbol} · {d.timeframe} · {d.candleCount.toLocaleString()} candles ·{" "}
                {d.fromDate?.slice(0, 10)} → {d.toDate?.slice(0, 10)} · {d.source}
              </span>
              {d.qualityReport && d.qualityReport.significantGaps > 0 && (
                <span className="text-amber-700">{d.qualityReport.significantGaps} gap(s)</span>
              )}
              <span className="ml-auto" />
              <Link
                className="text-primary underline"
                href={`/app/forex-backtesting/replay/${d.id}`}
              >
                Replay
              </Link>
              <Button size="sm" variant="ghost" onClick={() => remove(d.id)} disabled={pending}>
                Delete
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
