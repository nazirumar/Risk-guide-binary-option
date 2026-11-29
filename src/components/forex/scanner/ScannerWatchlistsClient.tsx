"use client";

/**
 * Phase 17 — watchlist list/create/delete.
 *
 * Scoped server-side by userId; this component only holds form state and
 * renders action results inline.
 */
import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  createScannerWatchlistAction,
  deleteScannerWatchlistAction,
} from "@/server/actions/forex-scanner";
import type { ScannerWatchlistDTO } from "@/lib/scanner/types";
import { formatUtc } from "@/components/forex/scanner/ScannerCandidateTable";
import { ScannerRiskNotice } from "@/components/forex/scanner/ScannerRiskNotice";

type ActionMessage = { kind: "success" | "error"; text: string } | null;

export function ScannerWatchlistsClient({ watchlists }: { watchlists: ScannerWatchlistDTO[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [instruments, setInstruments] = useState("");
  const [message, setMessage] = useState<ActionMessage>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onCreate(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    startTransition(async () => {
      const res = await createScannerWatchlistAction({
        name,
        description: description.trim() || null,
        enabled,
        settings: {},
        instruments: instruments
          .split(/[\s,]+/)
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      });
      setMessage({ kind: res.ok ? "success" : "error", text: res.message });
      if (res.ok) {
        setName("");
        setDescription("");
        setInstruments("");
        setEnabled(true);
        router.refresh();
      }
    });
  }

  function onDelete(w: ScannerWatchlistDTO) {
    setMessage(null);
    setBusyId(w.id);
    startTransition(async () => {
      const res = await deleteScannerWatchlistAction(w.id);
      setMessage({ kind: res.ok ? "success" : "error", text: res.message });
      setBusyId(null);
      if (res.ok) router.refresh();
    });
  }

  return (
    <div className="space-y-6" data-testid="scanner-watchlists">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Scanner watchlists</h1>
        <p className="text-sm text-muted-foreground">
          Group the instruments you want evaluated, then attach strategies and timeframes.
        </p>
      </div>

      <ScannerRiskNotice />

      {message ? (
        <p
          role="status"
          data-testid="scanner-watchlist-message"
          className={
            message.kind === "success"
              ? "rounded-md border border-profit/40 bg-profit/10 p-2.5 text-xs text-profit"
              : "rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
          }
        >
          {message.text}
        </p>
      ) : null}

      <Card data-testid="scanner-watchlist-create">
        <CardHeader>
          <CardTitle className="text-base">Create watchlist</CardTitle>
          <CardDescription>
            Symbols may be separated by commas, spaces or new lines. Limits are enforced by the save
            action.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onCreate} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="scanner-wl-name">Name</Label>
                <Input
                  id="scanner-wl-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="London session majors"
                  disabled={pending}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="scanner-wl-description">Description (optional)</Label>
                <Input
                  id="scanner-wl-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={pending}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="scanner-wl-instruments">Instruments</Label>
              <Textarea
                id="scanner-wl-instruments"
                value={instruments}
                onChange={(e) => setInstruments(e.target.value)}
                placeholder="EURUSD, GBPUSD, USDJPY"
                rows={2}
                disabled={pending}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Switch
                  id="scanner-wl-enabled"
                  checked={enabled}
                  onCheckedChange={(v) => setEnabled(v === true)}
                  disabled={pending}
                />
                <Label htmlFor="scanner-wl-enabled" className="text-xs">
                  Enable this watchlist for scans
                </Label>
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={pending}
                data-testid="scanner-wl-create-submit"
              >
                {pending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Plus className="size-4" />
                )}
                Create watchlist
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card data-testid="scanner-watchlist-list">
        <CardHeader>
          <CardTitle className="text-base">Your watchlists ({watchlists.length})</CardTitle>
          <CardDescription>
            Open a watchlist to edit its instruments, strategies and timeframes.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {watchlists.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              No watchlists yet. Create one above to start scanning instruments.
            </p>
          ) : (
            watchlists.map((w) => (
              <div
                key={w.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
                data-testid={`scanner-watchlist-row-${w.id}`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/app/forex/scanner/watchlists/${w.id}`}
                      className="font-medium hover:underline"
                    >
                      {w.name}
                    </Link>
                    <Badge variant={w.enabled ? "default" : "secondary"}>
                      {w.enabled ? "Enabled" : "Paused"}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {w.description || "No description"} · {w.instruments.length} instrument
                    {w.instruments.length === 1 ? "" : "s"} · updated {formatUtc(w.updatedAt)}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" asChild>
                    <Link href={`/app/forex/scanner/watchlists/${w.id}`}>Edit</Link>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={pending || busyId === w.id}
                    onClick={() => onDelete(w)}
                    aria-label={`Delete ${w.name}`}
                    data-testid={`scanner-watchlist-delete-${w.id}`}
                  >
                    <Trash2 className="size-4 text-destructive" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
