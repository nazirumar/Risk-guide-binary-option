"use client";

/**
 * Phase 8 — Economic calendar UI (spec §5) + import/manual entry (§3) +
 * news-risk settings editor (§7). Data source is ALWAYS labeled; stale
 * synchronization is displayed as stale; revised/cancelled events are
 * visually distinct; no event is ever implied "live".
 */
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ECONOMIC_CATEGORIES,
  ECONOMIC_CATEGORY_LABELS,
  ECONOMIC_EVENT_STATUSES,
  ECONOMIC_IMPACTS,
  type EconomicCategory,
  type EconomicEventStatus,
  type EconomicImpact,
} from "@/lib/calendar";
import type { NewsRiskConfig } from "@/lib/calendar/defaults";
import {
  importEconomicEventsCsvAction,
  getCalendarCsvTemplateAction,
  createManualCalendarEventAction,
  refreshCalendarAction,
  saveNewsRiskSettingsAction,
} from "@/server/actions/forex-calendar";

// ─── shapes (mirror the server payload) ──────────────────────────────────────

interface CalendarEventRow {
  id: string;
  provider: string;
  eventName: string;
  country: string;
  currency: string;
  category: string | null;
  scheduledAt: string;
  impact: EconomicImpact;
  previousValue: string | null;
  forecastValue: string | null;
  actualValue: string | null;
  unit: string | null;
  status: EconomicEventStatus;
  description: string | null;
  sourceUpdatedAt: string | null;
  updatedAt: string;
}

interface SyncView {
  totalEvents: number;
  providers: {
    provider: string;
    lastSuccessAt: string | null;
    lastAttemptAt: string | null;
    lastErrorAt: string | null;
    lastError: string | null;
    eventsImported: number;
    requestsToday: number;
    health: string;
  }[];
}

interface EventRevision {
  id: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  source: string;
  createdAt: string;
}

type Tab = "calendar" | "import" | "settings";
type ViewKey = "today" | "tomorrow" | "week" | "upcoming" | "history" | "custom";

interface Props {
  initialEvents: { rows: CalendarEventRow[]; total: number };
  initialSync: SyncView;
  initialSettings: NewsRiskConfig;
  categories: string[];
}

const IMPACT_STYLE: Record<EconomicImpact, string> = {
  HIGH: "border-red-600/40 bg-red-600/10 text-red-700",
  MEDIUM: "border-amber-600/40 bg-amber-600/10 text-amber-700",
  LOW: "border-border bg-muted text-muted-foreground",
  UNKNOWN: "border-border bg-muted text-muted-foreground",
};

const STATUS_STYLE: Record<EconomicEventStatus, string> = {
  SCHEDULED: "text-sky-700",
  UPCOMING: "text-sky-700",
  RELEASED: "text-emerald-700",
  REVISED: "text-violet-700",
  DELAYED: "text-amber-700",
  CANCELLED: "text-red-700 line-through",
  UNKNOWN: "text-muted-foreground",
};

/** Currency → flag emoji for the common trading currencies (display only). */
const FLAGS: Record<string, string> = {
  USD: "🇺🇸",
  EUR: "🇪🇺",
  GBP: "🇬🇧",
  JPY: "🇯🇵",
  CHF: "🇨🇭",
  AUD: "🇦🇺",
  NZD: "🇳🇿",
  CAD: "🇨🇦",
};

export function ForexCalendarClient({
  initialEvents,
  initialSync,
  initialSettings,
  categories,
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("calendar");

  const [events, setEvents] = useState<CalendarEventRow[]>(initialEvents.rows.map(toPlain));
  const [total, setTotal] = useState(initialEvents.total);
  const [sync, setSync] = useState<SyncView>(initialSync);
  const [view, setView] = useState<ViewKey>("week");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [currency, setCurrency] = useState("");
  const [impact, setImpact] = useState<"" | EconomicImpact>("");
  const [status, setStatus] = useState<"" | EconomicEventStatus>("");
  const [category, setCategory] = useState("");
  const [expanded, setExpanded] = useState<Record<string, EventRevision[] | "loading">>({});
  const [settings, setSettings] = useState<NewsRiskConfig>(initialSettings);

  const range = useMemo(
    () => computeRange(view, customFrom, customTo),
    [view, customFrom, customTo],
  );

  const loadEvents = useCallback(async () => {
    const params = new URLSearchParams({
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      pageSize: "200",
    });
    if (currency) params.set("currency", currency);
    if (impact) params.set("impact", impact);
    if (status) params.set("status", status);
    if (category) params.set("category", category);
    const res = await fetch(`/api/forex/calendar/events?${params.toString()}`);
    const json = await res.json();
    if (json.ok) {
      setEvents((json.events as CalendarEventRow[]).map(toPlain));
      setTotal(json.total as number);
    }
  }, [range, currency, impact, status, category]);

  useEffect(() => {
    const timer = setTimeout(() => void loadEvents(), 300);
    return () => clearTimeout(timer);
  }, [loadEvents]);

  const refreshSync = async () => {
    const res = await fetch("/api/forex/calendar/sync-status");
    const json = await res.json();
    if (json.ok) {
      setSync({ totalEvents: json.totalEvents, providers: json.providers });
      setMessage(
        `Source label: ${json.dataLabel}. Provider configured: ${json.providerConfigured ? "yes" : "no"}.`,
      );
    }
  };

  // Group by UTC day for the calendar display.
  const grouped = useMemo(() => {
    const groups = new Map<string, CalendarEventRow[]>();
    for (const e of events) {
      const key = e.scheduledAt.slice(0, 10);
      const list = groups.get(key) ?? [];
      list.push(e);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [events]);

  const dataFreshness = sync.providers.some((p) => p.health === "OK")
    ? { label: "calendar data present", stale: false }
    : sync.providers.some((p) => p.health === "ERROR")
      ? { label: "last synchronization FAILED — data may be stale", stale: true }
      : { label: "no synchronization yet — manual/CSV data only", stale: true };

  const run = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    startTransition(async () => {
      const res = await fn();
      setMessage(res.message);
      if (res.ok) {
        router.refresh();
        void loadEvents();
        void refreshSync();
      }
    });

  const openDetail = async (eventId: string) => {
    if (expanded[eventId] && expanded[eventId] !== "loading") {
      setExpanded((m) => {
        const next = { ...m };
        delete next[eventId];
        return next;
      });
      return;
    }
    setExpanded((m) => ({ ...m, [eventId]: "loading" }));
    const res = await fetch(`/api/forex/calendar/events/${eventId}`);
    const json = await res.json();
    setExpanded((m) => ({
      ...m,
      [eventId]: json.ok ? (json.event.revisions as EventRevision[]) : [],
    }));
  };

  return (
    <div className="space-y-4">
      {/* Source + freshness banner (§5 — never imply live) */}
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">
        <span className="font-semibold">Data source:</span>
        <SourceBadge sync={sync} />
        <span className={dataFreshness.stale ? "text-amber-700" : "text-muted-foreground"}>
          · {dataFreshness.label}
        </span>
        <span className="text-muted-foreground">· {sync.totalEvents} events stored</span>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={pending}
          onClick={() => run(() => refreshCalendarAction())}
        >
          Refresh from provider
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void refreshSync()}>
          Check sync status
        </Button>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 rounded-lg border border-border p-1 text-sm">
        {(
          [
            ["calendar", "Calendar"],
            ["import", "Import & manual"],
            ["settings", "News-risk settings"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            className={`flex-1 rounded-md px-3 py-1.5 font-medium ${tab === key ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "calendar" && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Calendar — {total} event(s) in range</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {/* Views + filters */}
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["today", "Today"],
                  ["tomorrow", "Tomorrow"],
                  ["week", "This week"],
                  ["upcoming", "Upcoming"],
                  ["history", "History"],
                  ["custom", "Custom"],
                ] as [ViewKey, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${view === key ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`}
                  onClick={() => setView(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            {view === "custom" && (
              <div className="flex flex-wrap gap-2">
                <Input
                  type="date"
                  aria-label="From date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="w-40"
                />
                <Input
                  type="date"
                  aria-label="To date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="w-40"
                />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Input
                placeholder="Currency (USD)"
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              />
              <select
                aria-label="Impact filter"
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={impact}
                onChange={(e) => setImpact(e.target.value as never)}
              >
                <option value="">Any impact</option>
                {ECONOMIC_IMPACTS.map((i) => (
                  <option key={i} value={i}>
                    {i}
                  </option>
                ))}
              </select>
              <select
                aria-label="Status filter"
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={status}
                onChange={(e) => setStatus(e.target.value as never)}
              >
                <option value="">Any status</option>
                {ECONOMIC_EVENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <select
                aria-label="Category filter"
                className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">Any category</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {ECONOMIC_CATEGORY_LABELS[c as EconomicCategory] ?? c}
                  </option>
                ))}
              </select>
            </div>

            {/* Grouped event list */}
            {grouped.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No events in this range. Import CSV data or create manual events on the Import tab.
              </p>
            )}
            {grouped.map(([day, rows]) => (
              <div key={day} className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {day} (UTC)
                </p>
                {rows.map((e) => (
                  <div key={e.id} className="rounded-md border border-border">
                    <button
                      className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-muted/40"
                      onClick={() => void openDetail(e.id)}
                    >
                      <span aria-hidden>{FLAGS[e.currency] ?? "🏳️"}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-xs font-semibold ${IMPACT_STYLE[e.impact]}`}
                      >
                        {e.impact}
                      </span>
                      <span className="font-medium">{e.eventName}</span>
                      <span className="text-xs text-muted-foreground">
                        {e.currency} · {localTime(e.scheduledAt)}
                      </span>
                      <span className={`text-xs font-medium ${STATUS_STYLE[e.status]}`}>
                        {e.status}
                      </span>
                      <span className="ml-auto flex gap-4 text-xs text-muted-foreground">
                        <span>prev {fmtVal(e.previousValue)}</span>
                        <span>fcst {fmtVal(e.forecastValue)}</span>
                        <span className="font-semibold text-foreground">
                          act {fmtVal(e.actualValue)}
                        </span>
                      </span>
                    </button>
                    {expanded[e.id] && (
                      <div className="border-t border-border/60 px-3 py-2 text-xs">
                        {expanded[e.id] === "loading" && (
                          <p className="text-muted-foreground">Loading history…</p>
                        )}
                        {Array.isArray(expanded[e.id]) && (
                          <>
                            <p className="text-muted-foreground">
                              Source: {e.provider} · last updated {localTime(e.updatedAt)}
                              {e.description ? ` · ${e.description}` : ""}
                            </p>
                            {(expanded[e.id] as EventRevision[]).length === 0 && (
                              <p className="pt-1 text-muted-foreground">
                                No revisions recorded for this event.
                              </p>
                            )}
                            {(expanded[e.id] as EventRevision[]).length > 0 && (
                              <ul className="list-disc space-y-0.5 pl-4 pt-1">
                                {(expanded[e.id] as EventRevision[]).map((r) => (
                                  <li key={r.id}>
                                    <b>{r.field}</b>: {r.oldValue ?? "∅"} → {r.newValue ?? "∅"}{" "}
                                    <span className="text-muted-foreground">
                                      ({r.source}, {localTime(r.createdAt)})
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {tab === "import" && <ImportTab pending={pending} run={run} />}

      {tab === "settings" && (
        <SettingsTab pending={pending} run={run} settings={settings} setSettings={setSettings} />
      )}
    </div>
  );
}

// ─── subcomponents ───────────────────────────────────────────────────────────

function SourceBadge({ sync }: { sync: SyncView }) {
  const providers = sync.providers.map((p) => p.provider);
  const label = providers.includes("MOCK")
    ? "MOCK (test fixture — NEVER live data)"
    : providers.includes("CSV")
      ? "CSV import + manual entries"
      : providers.length > 0
        ? providers.join(", ")
        : "Manual entries only";
  const tone = providers.includes("MOCK")
    ? "border-violet-600/40 bg-violet-600/10 text-violet-700"
    : providers.includes("CSV") || providers.includes("MANUAL")
      ? "border-sky-600/40 bg-sky-600/10 text-sky-700"
      : "border-border bg-muted text-muted-foreground";
  return (
    <span className={`rounded border px-1.5 py-0.5 text-xs font-semibold ${tone}`}>{label}</span>
  );
}

function fmtVal(v: string | null): string {
  return v ?? "—";
}

/** Display in the viewer's local timezone (Intl handles DST correctly, §4). */
function localTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(
      new Date(iso),
    );
  } catch {
    return iso;
  }
}

function toPlain(e: CalendarEventRow): CalendarEventRow {
  return { ...e };
}

function computeRange(
  view: ViewKey,
  customFrom: string,
  customTo: string,
): { from: Date; to: Date } {
  const now = new Date();
  const startOfDay = (d: Date) =>
    new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (view === "today") {
    const from = startOfDay(now);
    return { from, to: new Date(from.getTime() + 86_400_000) };
  }
  if (view === "tomorrow") {
    const from = new Date(startOfDay(now).getTime() + 86_400_000);
    return { from, to: new Date(from.getTime() + 86_400_000) };
  }
  if (view === "week") {
    const from = startOfDay(now);
    return { from, to: new Date(from.getTime() + 7 * 86_400_000) };
  }
  if (view === "upcoming") {
    return { from: now, to: new Date(now.getTime() + 30 * 86_400_000) };
  }
  if (view === "history") {
    return { from: new Date(now.getTime() - 30 * 86_400_000), to: now };
  }
  const from = customFrom ? startOfDay(new Date(customFrom)) : startOfDay(now);
  const toBase = customTo ? startOfDay(new Date(customTo)) : from;
  return { from, to: new Date(toBase.getTime() + 86_400_000) };
}

// ─── Import & manual tab ─────────────────────────────────────────────────────

function ImportTab({
  pending,
  run,
}: {
  pending: boolean;
  run: (fn: () => Promise<{ ok: boolean; message: string }>) => void;
}) {
  const [csv, setCsv] = useState("");
  const [errors, setErrors] = useState<{ line: number; message: string }[]>([]);
  const [manual, setManual] = useState({
    eventName: "",
    country: "",
    currency: "",
    scheduledAt: "",
    impact: "MEDIUM",
    status: "SCHEDULED",
    previousValue: "",
    forecastValue: "",
    actualValue: "",
    unit: "",
    category: "",
    description: "",
  });

  const downloadTemplate = () => {
    void getCalendarCsvTemplateAction().then((res) => {
      const blob = new Blob([res.csv], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "economic-events-template.csv";
      a.click();
      URL.revokeObjectURL(a.href);
    });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">CSV import (validated, all-or-nothing)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Columns: name, country, currency, scheduledAt (ISO-8601 WITH explicit UTC offset — e.g.
            2026-12-01T13:30:00Z), impact (LOW/MEDIUM/HIGH/UNKNOWN), previous, forecast, actual,
            unit, status, category, description. Rows carry a &quot;CSV import&quot; source label;
            invalid rows reject the whole import so the calendar never mixes verified and broken
            data.
          </p>
          <Button variant="outline" size="sm" onClick={downloadTemplate}>
            Download template
          </Button>
          <textarea
            aria-label="CSV content"
            className="min-h-[180px] w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs"
            placeholder={ECONOMIC_CATEGORIES.length ? "Paste CSV rows here…" : ""}
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
          />
          <Button
            disabled={pending || csv.trim().length < 10}
            onClick={() =>
              run(async () => {
                const res = await importEconomicEventsCsvAction({ csv });
                setErrors(res.ok ? [] : (res.errors ?? []));
                if (res.ok) setCsv("");
                return res;
              })
            }
          >
            Import CSV
          </Button>
          {errors.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-xs text-red-700">
              {errors.map((e, i) => (
                <li key={i}>
                  Line {e.line}: {e.message}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Manual event (labeled &quot;MANUAL&quot;)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <Input
              aria-label="Event name"
              placeholder="Event name"
              value={manual.eventName}
              onChange={(e) => setManual({ ...manual, eventName: e.target.value })}
            />
            <Input
              aria-label="Country"
              placeholder="Country"
              value={manual.country}
              onChange={(e) => setManual({ ...manual, country: e.target.value })}
            />
            <Input
              aria-label="Currency"
              placeholder="USD"
              value={manual.currency}
              onChange={(e) => setManual({ ...manual, currency: e.target.value.toUpperCase() })}
            />
            <Input
              aria-label="Scheduled at (ISO with offset)"
              placeholder="2026-12-01T13:30:00Z"
              value={manual.scheduledAt}
              onChange={(e) => setManual({ ...manual, scheduledAt: e.target.value })}
            />
            <select
              aria-label="Impact"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={manual.impact}
              onChange={(e) => setManual({ ...manual, impact: e.target.value })}
            >
              {ECONOMIC_IMPACTS.map((i) => (
                <option key={i} value={i}>
                  {i}
                </option>
              ))}
            </select>
            <select
              aria-label="Status"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={manual.status}
              onChange={(e) => setManual({ ...manual, status: e.target.value })}
            >
              {ECONOMIC_EVENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <Input
              aria-label="Previous value"
              placeholder="Previous"
              value={manual.previousValue}
              onChange={(e) => setManual({ ...manual, previousValue: e.target.value })}
            />
            <Input
              aria-label="Forecast value"
              placeholder="Forecast"
              value={manual.forecastValue}
              onChange={(e) => setManual({ ...manual, forecastValue: e.target.value })}
            />
            <Input
              aria-label="Actual value"
              placeholder="Actual"
              value={manual.actualValue}
              onChange={(e) => setManual({ ...manual, actualValue: e.target.value })}
            />
            <Input
              aria-label="Unit"
              placeholder="Unit (%, K)"
              value={manual.unit}
              onChange={(e) => setManual({ ...manual, unit: e.target.value })}
            />
          </div>
          <select
            aria-label="Category"
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
            value={manual.category}
            onChange={(e) => setManual({ ...manual, category: e.target.value })}
          >
            <option value="">— category —</option>
            {ECONOMIC_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {ECONOMIC_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
          <Input
            aria-label="Description"
            placeholder="Description (optional)"
            value={manual.description}
            onChange={(e) => setManual({ ...manual, description: e.target.value })}
          />
          <Button
            disabled={
              pending ||
              !manual.eventName ||
              !manual.country ||
              manual.currency.length !== 3 ||
              !manual.scheduledAt
            }
            onClick={() =>
              run(() =>
                createManualCalendarEventAction({
                  ...manual,
                  previousValue: manual.previousValue || null,
                  forecastValue: manual.forecastValue || null,
                  actualValue: manual.actualValue || null,
                  unit: manual.unit || null,
                  category: manual.category || null,
                  description: manual.description || null,
                }),
              )
            }
          >
            Save manual event
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── News-risk settings tab ──────────────────────────────────────────────────

function SettingsTab({
  pending,
  run,
  settings,
  setSettings,
}: {
  pending: boolean;
  run: (fn: () => Promise<{ ok: boolean; message: string }>) => void;
  settings: NewsRiskConfig;
  setSettings: (s: NewsRiskConfig) => void;
}) {
  const patch = (p: Partial<NewsRiskConfig>) => setSettings({ ...settings, ...p });
  const patchWindow = (
    impact: "HIGH" | "MEDIUM" | "LOW",
    key: "beforeMin" | "afterMin",
    value: number,
  ) =>
    setSettings({
      ...settings,
      windows: { ...settings.windows, [impact]: { ...settings.windows[impact], [key]: value } },
    });
  const patchMode = (impact: "HIGH" | "MEDIUM" | "LOW", mode: "OFF" | "WARN" | "BLOCK") =>
    setSettings({ ...settings, blackoutModes: { ...settings.blackoutModes, [impact]: mode } });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">
          News-risk rules (personal — spec §7: examples, not universal rules)
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => patch({ enabled: e.target.checked })}
          />
          Enable news-risk evaluation (calendar data feeds planner + risk engine)
        </label>

        <div className="grid gap-3 md:grid-cols-3">
          {(["HIGH", "MEDIUM", "LOW"] as const).map((imp) => (
            <div key={imp} className="rounded-md border border-border p-3">
              <p className="pb-2 text-sm font-semibold">{imp}</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">Before (min)</Label>
                  <Input
                    inputMode="numeric"
                    value={settings.windows[imp].beforeMin}
                    onChange={(e) => patchWindow(imp, "beforeMin", Number(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <Label className="text-xs">After (min)</Label>
                  <Input
                    inputMode="numeric"
                    value={settings.windows[imp].afterMin}
                    onChange={(e) => patchWindow(imp, "afterMin", Number(e.target.value) || 0)}
                  />
                </div>
                <div className="col-span-2">
                  <Label className="text-xs">Blackout mode</Label>
                  <select
                    aria-label={`${imp} blackout mode`}
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                    value={settings.blackoutModes[imp]}
                    onChange={(e) => patchMode(imp, e.target.value as never)}
                  >
                    <option value="OFF">OFF — ignore</option>
                    <option value="WARN">WARN — allow with warning</option>
                    <option value="BLOCK">BLOCK — blocking rule</option>
                  </select>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label>Watch currencies (comma-separated ISO codes; empty = all mapped)</Label>
            <Input
              value={settings.watchCurrencies.join(",")}
              onChange={(e) =>
                patch({
                  watchCurrencies: e.target.value
                    .split(",")
                    .map((s) => s.trim().toUpperCase())
                    .filter((s) => s.length === 3),
                })
              }
              placeholder="USD, EUR"
            />
          </div>
          <div className="space-y-1">
            <Label>Risk-engine integration (§8)</Label>
            <select
              aria-label="Risk engine mode"
              className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              value={settings.riskEngineMode}
              onChange={(e) => patch({ riskEngineMode: e.target.value as never })}
            >
              <option value="OFF">OFF — risk engine ignores news</option>
              <option value="WARN">WARN — warning only</option>
              <option value="BLOCK">BLOCK — blocking rule</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label>Mandatory calendar validation</Label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={settings.requireCalendarData}
                onChange={(e) => patch({ requireCalendarData: e.target.checked })}
              />
              Missing/stale calendar yields INSUFFICIENT_DATA (never a silent ALLOW)
            </label>
          </div>
          <div className="space-y-1">
            <Label>Data staleness limit (hours)</Label>
            <Input
              inputMode="numeric"
              value={settings.dataMaxAgeHours}
              onChange={(e) => patch({ dataMaxAgeHours: Number(e.target.value) || 48 })}
            />
          </div>
        </div>

        <div className="space-y-1">
          <Label>Disabled event categories</Label>
          <div className="flex flex-wrap gap-2">
            {ECONOMIC_CATEGORIES.map((c) => {
              const disabled = settings.disabledCategories.includes(c);
              return (
                <button
                  key={c}
                  className={`rounded-full border px-2.5 py-0.5 text-xs ${disabled ? "border-red-600/40 bg-red-600/10 text-red-700 line-through" : "hover:bg-muted"}`}
                  onClick={() =>
                    patch({
                      disabledCategories: disabled
                        ? settings.disabledCategories.filter((x) => x !== c)
                        : [...settings.disabledCategories, c],
                    })
                  }
                >
                  {ECONOMIC_CATEGORY_LABELS[c]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-md border border-border p-3">
          <p className="pb-2 text-sm font-semibold">Approaching-event notifications (§11)</p>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={settings.notifications.enabled}
              onChange={(e) =>
                patch({ notifications: { ...settings.notifications, enabled: e.target.checked } })
              }
            />
            Notify me about upcoming events
          </label>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <div>
              <Label className="text-xs">Min impact</Label>
              <select
                aria-label="Minimum notification impact"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={settings.notifications.minImpact}
                onChange={(e) =>
                  patch({
                    notifications: {
                      ...settings.notifications,
                      minImpact: e.target.value as never,
                    },
                  })
                }
              >
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Minutes before</Label>
              <Input
                inputMode="numeric"
                value={settings.notifications.minutesBefore}
                onChange={(e) =>
                  patch({
                    notifications: {
                      ...settings.notifications,
                      minutesBefore: Number(e.target.value) || 30,
                    },
                  })
                }
              />
            </div>
            <div>
              <Label className="text-xs">Currencies (empty = all)</Label>
              <Input
                value={settings.notifications.currencies.join(",")}
                onChange={(e) =>
                  patch({
                    notifications: {
                      ...settings.notifications,
                      currencies: e.target.value
                        .split(",")
                        .map((s) => s.trim().toUpperCase())
                        .filter((s) => s.length === 3),
                    },
                  })
                }
              />
            </div>
            <div>
              <Label className="text-xs">Quiet hours (UTC, HH:MM-HH:MM)</Label>
              <div className="flex gap-1">
                <Input
                  aria-label="Quiet start"
                  value={settings.notifications.quietHours?.start ?? ""}
                  onChange={(e) =>
                    patch({
                      notifications: {
                        ...settings.notifications,
                        quietHours: e.target.value
                          ? {
                              start: e.target.value,
                              end: settings.notifications.quietHours?.end ?? "23:59",
                            }
                          : null,
                      },
                    })
                  }
                  placeholder="22:00"
                />
                <Input
                  aria-label="Quiet end"
                  value={settings.notifications.quietHours?.end ?? ""}
                  onChange={(e) =>
                    patch({
                      notifications: {
                        ...settings.notifications,
                        quietHours: e.target.value
                          ? {
                              start: settings.notifications.quietHours?.start ?? "00:00",
                              end: e.target.value,
                            }
                          : null,
                      },
                    })
                  }
                  placeholder="07:00"
                />
              </div>
            </div>
          </div>
        </div>

        <Button disabled={pending} onClick={() => run(() => saveNewsRiskSettingsAction(settings))}>
          Save news-risk settings
        </Button>
      </CardContent>
    </Card>
  );
}
