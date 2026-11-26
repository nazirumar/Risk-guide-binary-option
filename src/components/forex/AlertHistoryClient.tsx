"use client";

/**
 * Phase 10 — Alert history & investigation (spec §11).
 * Filters: search / severity / category / account / acknowledged / resolved /
 * date range. Detail: observed value vs threshold, escalation history and
 * delivery records. Acknowledging here NEVER resolves the condition (§11).
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  acknowledgeAlertAction,
  getAlertDetailAction,
  getAlertHistoryAction,
  resolveAlertAction,
} from "@/server/actions/monitoring";

interface AlertRow {
  id: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  ruleKey: string;
  status: string;
  accountId: string | null;
  positionRef: string | null;
  escalationLevel: number;
  observedValue: { value?: string; label?: string } | null;
  threshold: { value?: string; label?: string } | null;
  dataSource: string;
  detectedAt: string;
  eventAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  lastSeenAt: string;
}
interface Detail {
  ok: boolean;
  alert?: AlertRow & { description: string };
  history?: { id: string; kind: string; detail: unknown; createdAt: string }[];
  deliveries?: {
    id: string;
    channel: string;
    status: string;
    detail: string | null;
    createdAt: string;
  }[];
  message?: string;
}

const SEVERITY_STYLE: Record<string, string> = {
  INFO: "border-border bg-muted text-muted-foreground",
  LOW: "border-sky-600/40 bg-sky-600/10 text-sky-700",
  MEDIUM: "border-amber-600/40 bg-amber-600/10 text-amber-700",
  HIGH: "border-orange-600/40 bg-orange-600/10 text-orange-700",
  CRITICAL: "border-red-600/40 bg-red-600/10 text-red-700",
};

export function AlertHistoryClient() {
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [total, setTotal] = useState(0);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [filters, setFilters] = useState({
    search: "",
    severity: "",
    category: "",
    acknowledged: "",
    resolved: "",
    from: "",
    to: "",
  });

  const load = useCallback(async () => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
    const res = await fetch(`/api/forex/monitoring/alerts?${qs.toString()}`, { cache: "no-store" });
    const json = await res.json();
    if (json.ok) {
      setAlerts(json.alerts);
      setTotal(json.total);
    }
  }, [filters]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = (id: string) =>
    startTransition(async () => {
      const res = await getAlertDetailAction(id);
      setDetail(res as Detail);
    });

  const ack = (id: string) =>
    startTransition(async () => {
      const res = await acknowledgeAlertAction(id);
      setMessage(res.message);
      void load();
      if (detail?.alert?.id === id) void openDetail(id);
    });

  const resolve = (id: string) =>
    startTransition(async () => {
      const res = await resolveAlertAction({ id });
      setMessage(res.message);
      void load();
      if (detail?.alert?.id === id) void openDetail(id);
    });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Risk alert history</h1>
        <span className="text-xs text-muted-foreground">{total} alert(s)</span>
        <Link href="/app/forex/monitoring" className="ml-auto text-sm text-primary underline">
          ← Monitoring Center
        </Link>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      {/* Filters */}
      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-sm">
          <div>
            <Label className="text-xs">Search</Label>
            <Input
              className="w-44"
              value={filters.search}
              onChange={(e) => setFilters({ ...filters, search: e.target.value })}
              placeholder="title or description"
            />
          </div>
          <div>
            <Label className="text-xs">Severity</Label>
            <select
              aria-label="Severity filter"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={filters.severity}
              onChange={(e) => setFilters({ ...filters, severity: e.target.value })}
            >
              <option value="">any</option>
              {["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Category</Label>
            <select
              aria-label="Category filter"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={filters.category}
              onChange={(e) => setFilters({ ...filters, category: e.target.value })}
            >
              <option value="">any</option>
              {[
                "ACCOUNT_RISK",
                "POSITION_RISK",
                "PORTFOLIO_RISK",
                "MARGIN_RISK",
                "DRAWDOWN",
                "DAILY_LOSS",
                "NEWS_RISK",
                "CONNECTION",
                "DATA_QUALITY",
                "POSITION_CHANGE",
                "SYSTEM",
              ].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Acknowledged</Label>
            <select
              aria-label="Acknowledged filter"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={filters.acknowledged}
              onChange={(e) => setFilters({ ...filters, acknowledged: e.target.value })}
            >
              <option value="">any</option>
              <option value="yes">yes</option>
              <option value="no">no</option>
            </select>
          </div>
          <div>
            <Label className="text-xs">Resolved</Label>
            <select
              aria-label="Resolved filter"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={filters.resolved}
              onChange={(e) => setFilters({ ...filters, resolved: e.target.value })}
            >
              <option value="">any</option>
              <option value="yes">resolved</option>
              <option value="no">unresolved</option>
            </select>
          </div>
          <div>
            <Label className="text-xs">From</Label>
            <Input
              className="w-36"
              type="date"
              value={filters.from}
              onChange={(e) => setFilters({ ...filters, from: e.target.value })}
            />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input
              className="w-36"
              type="date"
              value={filters.to}
              onChange={(e) => setFilters({ ...filters, to: e.target.value })}
            />
          </div>
        </CardContent>
      </Card>

      {/* List */}
      <div className="space-y-1">
        {alerts.length === 0 && (
          <p className="text-sm text-muted-foreground">No alerts match the filters.</p>
        )}
        {alerts.map((a) => (
          <button
            key={a.id}
            className="flex w-full flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-left text-sm hover:bg-muted/40"
            onClick={() => openDetail(a.id)}
          >
            <span
              className={`rounded border px-1.5 py-0.5 text-xs ${SEVERITY_STYLE[a.severity] ?? ""}`}
            >
              {a.severity}
            </span>
            <span className="font-medium">{a.title}</span>
            {a.escalationLevel > 0 && (
              <span className="text-xs text-orange-700">×{a.escalationLevel} escalated</span>
            )}
            <span className="ml-auto text-xs text-muted-foreground">
              {a.detectedAt.slice(0, 16).replace("T", " ")}Z
            </span>
            <span
              className={`rounded px-1.5 py-0.5 text-xs ${a.status === "RESOLVED" ? "bg-muted text-muted-foreground" : a.status === "ACKNOWLEDGED" ? "bg-sky-600/10 text-sky-700" : "bg-amber-600/10 text-amber-700"}`}
            >
              {a.status}
            </span>
          </button>
        ))}
      </div>

      {/* Detail */}
      {detail?.alert && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{detail.alert.title}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>{detail.alert.description}</p>
            <div className="grid grid-cols-2 gap-2 text-xs md:grid-cols-4">
              <p>
                <b>Observed:</b> {detail.alert.observedValue?.value ?? "—"}{" "}
                {detail.alert.observedValue?.label ?? ""}
              </p>
              <p>
                <b>Threshold:</b> {detail.alert.threshold?.value ?? "—"}{" "}
                {detail.alert.threshold?.label ?? ""}
              </p>
              <p>
                <b>Rule:</b> {detail.alert.ruleKey}
              </p>
              <p>
                <b>Source:</b> {detail.alert.dataSource}
              </p>
              <p>
                <b>Position:</b> {detail.alert.positionRef ?? "—"}
              </p>
              <p>
                <b>Detected:</b> {detail.alert.detectedAt.slice(0, 16).replace("T", " ")}Z
              </p>
              <p>
                <b>Last seen:</b> {detail.alert.lastSeenAt.slice(0, 16).replace("T", " ")}Z
              </p>
              <p>
                <b>Status:</b> {detail.alert.status}
              </p>
            </div>
            {detail.alert.status !== "RESOLVED" && (
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => ack(detail.alert!.id)}
                  disabled={pending}
                >
                  Acknowledge (condition stays open)
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => resolve(detail.alert!.id)}
                  disabled={pending}
                >
                  Resolve
                </Button>
              </div>
            )}
            {detail.alert.resolvedAt && (
              <p className="text-xs text-muted-foreground">
                Resolved {detail.alert.resolvedAt.slice(0, 16).replace("T", " ")}Z —{" "}
                {detail.alert.resolutionNote}
              </p>
            )}

            <div>
              <p className="font-semibold">Lifecycle history</p>
              <ul className="list-disc pl-4 text-xs">
                {detail.history?.map((h) => (
                  <li key={h.id}>
                    {h.createdAt.slice(0, 16).replace("T", " ")}Z · <b>{h.kind}</b>
                    {h.detail ? ` — ${JSON.stringify(h.detail)}` : ""}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="font-semibold">Notification deliveries</p>
              <ul className="list-disc pl-4 text-xs">
                {(detail.deliveries?.length ?? 0) === 0 && (
                  <li className="list-none text-muted-foreground">
                    No delivery attempts recorded.
                  </li>
                )}
                {detail.deliveries?.map((d) => (
                  <li
                    key={d.id}
                    className={
                      d.status === "FAILED"
                        ? "text-red-700"
                        : d.status === "SKIPPED"
                          ? "text-muted-foreground"
                          : ""
                    }
                  >
                    {d.createdAt.slice(0, 16).replace("T", " ")}Z · {d.channel} → <b>{d.status}</b>
                    {d.detail ? ` (${d.detail})` : ""}
                  </li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
