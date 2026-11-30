"use client";

/**
 * Phase 17 — watchlist detail: metadata, settings and instrument controls.
 *
 * Every mutation is a server action scoped by userId server-side. Pinning,
 * disabling and strategy/timeframe assignment are per-instrument and must be
 * saved explicitly; action messages render inline.
 */
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Play, Plus, Save, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  addScannerWatchlistInstrumentAction,
  removeScannerWatchlistInstrumentAction,
  requestScannerRunAction,
  updateScannerWatchlistAction,
  updateScannerWatchlistInstrumentAction,
} from "@/server/actions/forex-scanner";
import type { ScannerWatchlistDTO } from "@/lib/scanner/types";
import { ScannerRiskNotice } from "@/components/forex/scanner/ScannerRiskNotice";

type ActionMessage = { kind: "success" | "error"; text: string } | null;
type RowDraft = {
  id: string;
  symbol: string;
  pinned: boolean;
  enabled: boolean;
  position: number;
  strategies: string;
  timeframes: string;
};

function toDrafts(watchlist: ScannerWatchlistDTO): RowDraft[] {
  return [...watchlist.instruments]
    .sort((a, b) => a.position - b.position || a.symbol.localeCompare(b.symbol))
    .map((i) => ({
      id: i.id,
      symbol: i.symbol,
      pinned: i.pinned,
      enabled: i.enabled,
      position: i.position,
      strategies: i.strategies.join(", "),
      timeframes: i.timeframes.join(", "),
    }));
}

function parseList(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ScannerWatchlistDetailClient({ watchlist }: { watchlist: ScannerWatchlistDTO }) {
  const router = useRouter();
  const [name, setName] = useState(watchlist.name);
  const [description, setDescription] = useState(watchlist.description ?? "");
  const [enabled, setEnabled] = useState(watchlist.enabled);
  const [settingsJson, setSettingsJson] = useState(() =>
    JSON.stringify(watchlist.settings ?? {}, null, 2),
  );
  const [newSymbol, setNewSymbol] = useState("");
  const [rows, setRows] = useState<RowDraft[]>(() => toDrafts(watchlist));
  const [message, setMessage] = useState<ActionMessage>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const dirtyRowsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setName(watchlist.name);
    setDescription(watchlist.description ?? "");
    setEnabled(watchlist.enabled);
    setSettingsJson(JSON.stringify(watchlist.settings ?? {}, null, 2));
    setRows((current) => {
      const incoming = toDrafts(watchlist);
      const currentBySymbol = new Map(current.map((row) => [row.symbol, row]));
      return incoming.map((row) =>
        dirtyRowsRef.current.has(row.symbol) ? (currentBySymbol.get(row.symbol) ?? row) : row,
      );
    });
  }, [watchlist]);

  function report(res: { ok: boolean; message: string }, refresh = true) {
    setMessage({ kind: res.ok ? "success" : "error", text: res.message });
    if (res.ok && refresh) router.refresh();
  }

  function onSaveMeta(e: FormEvent) {
    e.preventDefault();
    let settings: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(settingsJson);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Settings must be a JSON object.");
      }
      settings = parsed as Record<string, unknown>;
    } catch (error) {
      setMessage({
        kind: "error",
        text:
          error instanceof Error
            ? `Invalid settings JSON: ${error.message}`
            : "Invalid settings JSON.",
      });
      return;
    }
    setMessage(null);
    setBusy("meta");
    startTransition(async () => {
      const res = await updateScannerWatchlistAction(watchlist.id, {
        name,
        description: description.trim() || null,
        enabled,
        settings,
      });
      report(res);
      setBusy(null);
    });
  }

  function onAdd(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setBusy("add");
    startTransition(async () => {
      const res = await addScannerWatchlistInstrumentAction(
        watchlist.id,
        newSymbol.trim().toUpperCase(),
      );
      if (res.ok) setNewSymbol("");
      report(res);
      setBusy(null);
    });
  }

  function onRemove(symbol: string) {
    setMessage(null);
    setBusy(`remove-${symbol}`);
    startTransition(async () => {
      const res = await removeScannerWatchlistInstrumentAction(watchlist.id, symbol);
      report(res);
      setBusy(null);
    });
  }

  function onSaveRow(row: RowDraft) {
    setMessage(null);
    setBusy(`row-${row.symbol}`);
    startTransition(async () => {
      const res = await updateScannerWatchlistInstrumentAction(watchlist.id, row.symbol, {
        pinned: row.pinned,
        enabled: row.enabled,
        strategies: parseList(row.strategies),
        timeframes: parseList(row.timeframes),
      });
      if (res.ok) dirtyRowsRef.current.delete(row.symbol);
      report(res);
      setBusy(null);
    });
  }

  function onRun() {
    setMessage(null);
    setBusy("run");
    startTransition(async () => {
      const res = await requestScannerRunAction({
        watchlistId: watchlist.id,
        symbol: null,
        profile: null,
      });
      report(res, false);
      setBusy(null);
    });
  }

  function patchRow(symbol: string, patch: Partial<RowDraft>) {
    dirtyRowsRef.current.add(symbol);
    setRows((current) => current.map((r) => (r.symbol === symbol ? { ...r, ...patch } : r)));
  }

  return (
    <div className="space-y-6" data-testid="scanner-watchlist-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{watchlist.name}</h1>
          <p className="text-sm text-muted-foreground">
            {watchlist.description || "No description"} · {rows.length} instrument
            {rows.length === 1 ? "" : "s"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={watchlist.enabled ? "default" : "secondary"}>
            {watchlist.enabled ? "Enabled" : "Paused"}
          </Badge>
          <Button
            variant="outline"
            size="sm"
            onClick={onRun}
            disabled={pending}
            data-testid="scanner-watchlist-run"
          >
            {busy === "run" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Play className="size-4" />
            )}
            Run watchlist scan
          </Button>
        </div>
      </div>

      <ScannerRiskNotice />

      {message ? (
        <p
          role="status"
          data-testid="scanner-watchlist-detail-message"
          className={
            message.kind === "success"
              ? "rounded-md border border-profit/40 bg-profit/10 p-2.5 text-xs text-profit"
              : "rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
          }
        >
          {message.text}
        </p>
      ) : null}

      <Card data-testid="scanner-watchlist-edit">
        <CardHeader>
          <CardTitle className="text-base">Watchlist settings</CardTitle>
          <CardDescription>
            Advanced settings are checked when you save; unrecognized entries are ignored.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSaveMeta} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="scanner-wl-detail-name">Name</Label>
                <Input
                  id="scanner-wl-detail-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={pending}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="scanner-wl-detail-description">Description</Label>
                <Input
                  id="scanner-wl-detail-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={pending}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="scanner-wl-detail-enabled"
                checked={enabled}
                onCheckedChange={(v) => setEnabled(v === true)}
                disabled={pending}
              />
              <Label htmlFor="scanner-wl-detail-enabled" className="text-xs">
                Include in scans
              </Label>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="scanner-wl-detail-settings">Settings (JSON object)</Label>
              <Textarea
                id="scanner-wl-detail-settings"
                value={settingsJson}
                onChange={(e) => setSettingsJson(e.target.value)}
                rows={5}
                className="font-mono text-xs"
                disabled={pending}
              />
            </div>
            <Button type="submit" size="sm" disabled={pending} data-testid="scanner-wl-detail-save">
              {busy === "meta" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Save className="size-4" />
              )}
              Save watchlist
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card data-testid="scanner-watchlist-instruments">
        <CardHeader>
          <CardTitle className="text-base">Instruments</CardTitle>
          <CardDescription>
            Pin priority symbols, pause individual instruments, and assign strategies/timeframes
            (comma-separated). Changes are saved per row.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={onAdd} className="flex flex-wrap items-end gap-2">
            <div className="w-full min-w-0 space-y-1.5 sm:min-w-40 sm:flex-1">
              <Label htmlFor="scanner-wl-add-symbol">Add instrument symbol</Label>
              <Input
                id="scanner-wl-add-symbol"
                value={newSymbol}
                onChange={(e) => setNewSymbol(e.target.value)}
                placeholder="EURUSD"
                disabled={pending}
              />
            </div>
            <Button
              type="submit"
              className="min-h-9"
              disabled={pending}
              data-testid="scanner-wl-add-submit"
            >
              {busy === "add" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              Add
            </Button>
          </form>

          <div className="rounded-md border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Symbol</TableHead>
                  <TableHead>Pinned</TableHead>
                  <TableHead>Enabled</TableHead>
                  <TableHead>Strategies</TableHead>
                  <TableHead>Timeframes</TableHead>
                  <TableHead>Save</TableHead>
                  <TableHead>Remove</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id} data-testid={`scanner-instrument-row-${row.symbol}`}>
                    <TableCell className="font-mono text-xs font-semibold">{row.symbol}</TableCell>
                    <TableCell>
                      <Switch
                        checked={row.pinned}
                        onCheckedChange={(v) => patchRow(row.symbol, { pinned: v === true })}
                        disabled={pending}
                        aria-label={`Pin ${row.symbol}`}
                      />
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={row.enabled}
                        onCheckedChange={(v) => patchRow(row.symbol, { enabled: v === true })}
                        disabled={pending}
                        aria-label={`Enable ${row.symbol}`}
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        value={row.strategies}
                        onChange={(e) => patchRow(row.symbol, { strategies: e.target.value })}
                        className="h-8 w-36 text-xs"
                        placeholder="ICT, SMC"
                        disabled={pending}
                        aria-label={`Strategies for ${row.symbol}`}
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        value={row.timeframes}
                        onChange={(e) => patchRow(row.symbol, { timeframes: e.target.value })}
                        className="h-8 w-32 text-xs"
                        placeholder="H4, H1, M15"
                        disabled={pending}
                        aria-label={`Timeframes for ${row.symbol}`}
                      />
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="outline"
                        className="min-h-9"
                        onClick={() => onSaveRow(row)}
                        disabled={pending}
                        data-testid={`scanner-instrument-save-${row.symbol}`}
                      >
                        {busy === `row-${row.symbol}` ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : null}
                        Save
                      </Button>
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => onRemove(row.symbol)}
                        disabled={pending}
                        aria-label={`Remove ${row.symbol}`}
                        data-testid={`scanner-instrument-remove-${row.symbol}`}
                      >
                        <Trash2 className="size-4 text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-xs text-muted-foreground">
                      No instruments yet. Add a symbol above.
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
