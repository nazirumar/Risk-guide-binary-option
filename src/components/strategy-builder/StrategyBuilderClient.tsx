"use client";

/**
 * Phase 13 — Strategy Builder workspace (spec §2/§8/§9/§10/§11/§13/§14).
 * Professional quant-tool layout: meta → visual rule trees → entry/exit/risk/
 * filters → validate/explain/preview/save/version/export/backtest. Undo via a
 * definition snapshot stack. NO user code anywhere (§4/§21).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RuleTreeEditor, type CatalogEntry } from "@/components/strategy-builder/RuleTreeEditor";
import {
  listBuilderStrategiesAction,
  createStrategyAction,
  updateStrategyAction,
  getStrategyAction,
  validateStrategyAction,
  explainStrategyAction,
  previewStrategyAction,
  exportStrategyAction,
  runStrategyBacktestAction,
} from "@/server/actions/strategy-builder";
import { researchDashboardAction } from "@/server/actions/research";
import { TIMEFRAMES } from "@/lib/backtesting/types";
import {
  STRATEGY_CATEGORIES,
  emptyDefinition,
  emptyGroup,
  type StrategyDefinitionDoc,
  type RuleGroup,
} from "@/lib/strategy-builder/types";
import type { ValidationIssue, ValidationStatus } from "@/lib/strategy-builder/validate";

const STATUS_STYLE: Record<ValidationStatus, string> = {
  VALID: "border-emerald-600/40 text-emerald-700",
  VALID_WITH_WARNINGS: "border-amber-600/40 text-amber-700",
  INVALID: "border-red-600/40 text-red-700",
  INSUFFICIENT_DATA: "border-sky-600/40 text-sky-700",
};

export function StrategyBuilderClient() {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [datasets, setDatasets] = useState<
    { id: string; name: string; symbol: string; timeframe: string; candleCount: number }[]
  >([]);
  const [strategies, setStrategies] = useState<
    { id: string; name: string; currentVersion: number }[]
  >([]);
  const [def, setDef] = useState<StrategyDefinitionDoc>(emptyDefinition());
  const [strategyId, setStrategyId] = useState<string | null>(null);
  const [version, setVersion] = useState(1);
  const [dirty, setDirty] = useState(false);
  const [history, setHistory] = useState<StrategyDefinitionDoc[]>([]);
  const [issues, setIssues] = useState<{
    status: ValidationStatus;
    issues: ValidationIssue[];
  } | null>(null);
  const [explanation, setExplanation] = useState<Awaited<
    ReturnType<typeof explainStrategyAction>
  > | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewStrategyAction>> | null>(
    null,
  );
  const [previewDataset, setPreviewDataset] = useState("");
  const [backtestDataset, setBacktestDataset] = useState("");
  const [backtestFrom, setBacktestFrom] = useState("2026-01-05");
  const [backtestTo, setBacktestTo] = useState("2026-01-09");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const list = await listBuilderStrategiesAction();
      if (list.ok) {
        setCatalog(list.catalog as CatalogEntry[]);
        setStrategies(
          (list.strategies as { id: string; name: string; currentVersion: number }[]).map((s) => ({
            id: s.id,
            name: s.name,
            currentVersion: s.currentVersion,
          })),
        );
      }
      const dash = await researchDashboardAction();
      if (dash.ok) setDatasets(dash.datasets as typeof datasets);
      // Load ?id= or ?template=
      const params = new URLSearchParams(window.location.search);
      const id = params.get("id");
      const template = params.get("template");
      if (id) {
        const got = await getStrategyAction({ strategyId: id });
        if (got.ok) {
          setDef(got.definition);
          setStrategyId(id);
          setVersion(got.strategy.currentVersion);
        }
      } else if (template) {
        const blank = emptyDefinition();
        blank.meta.name = template.replace(/-/g, " ");
        setDef(blank);
      }
    })();
  }, []);

  const mutate = useCallback(
    (next: StrategyDefinitionDoc) => {
      setHistory((h) => [...h.slice(-29), def]);
      setDef(next);
      setDirty(true);
    },
    [def],
  );

  const undo = (): void => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setDef(prev);
    setDirty(true);
  };

  const onValidate = async (): Promise<void> => {
    setBusy(true);
    const res = await validateStrategyAction({
      definition: def,
      datasetId: previewDataset || undefined,
    });
    if (res.ok) setIssues({ status: res.validation.status, issues: res.validation.issues });
    setBusy(false);
  };
  const onExplain = async (): Promise<void> => {
    const res = await explainStrategyAction({ definition: def });
    setExplanation(res);
    if (!res.ok) setMessage(res.message);
  };
  const onPreview = async (): Promise<void> => {
    if (!previewDataset) {
      setMessage("Pick a dataset for the preview.");
      return;
    }
    setBusy(true);
    const res = await previewStrategyAction({
      definition: def,
      datasetId: previewDataset,
      bars: 300,
    });
    setPreview(res);
    setBusy(false);
  };
  const onSave = async (): Promise<void> => {
    setBusy(true);
    if (!strategyId) {
      const res = await createStrategyAction({ definition: def, name: def.meta.name });
      if (res.ok) {
        setStrategyId(res.strategyId);
        setVersion(1);
        setDirty(false);
        setMessage(`Created as v1. ${res.message}`);
      } else setMessage(res.message);
    } else {
      const res = await updateStrategyAction({
        strategyId,
        definition: def,
        changeSummary: `Builder edit (v${version} → new)`,
      });
      if (res.ok) {
        setVersion(res.version ?? version + 1);
        setDirty(false);
        setMessage(res.message);
      } else setMessage(res.message);
    }
    setBusy(false);
  };
  const onExport = async (): Promise<void> => {
    if (!strategyId) {
      setMessage("Save the strategy first to export.");
      return;
    }
    const res = await exportStrategyAction({ strategyId });
    if (res.ok) {
      const blob = new Blob([res.payload], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${def.meta.name.replace(/\s+/g, "-").toLowerCase()}-v${version}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } else setMessage(res.message);
  };
  const onBacktest = async (): Promise<void> => {
    if (!strategyId) {
      setMessage("Save the strategy first.");
      return;
    }
    if (!backtestDataset) {
      setMessage("Pick a dataset for the backtest.");
      return;
    }
    if (issues?.status === "INVALID") {
      setMessage("Fix validation errors before backtesting.");
      return;
    }
    setBusy(true);
    const res = await runStrategyBacktestAction({
      strategyId,
      datasetId: backtestDataset,
      startDate: backtestFrom,
      endDate: backtestTo,
    });
    setBusy(false);
    if (res.ok) {
      const runId = (res as unknown as { runId?: string }).runId;
      setMessage(`Backtest queued/complete — ${res.message ?? ""}`);
      if (runId) window.location.href = `/app/forex-backtesting/results/${runId}`;
    } else setMessage(res.message);
  };

  const entryDir = def.entryAction.direction;
  const statusBadge = issues ? (
    <span className={`rounded border px-2 py-0.5 text-xs ${STATUS_STYLE[issues.status]}`}>
      {issues.status}
    </span>
  ) : null;

  const ruleSummary = useMemo(() => {
    const count = (g: RuleGroup): number =>
      g.conditions.length + g.groups.reduce((s, x) => s + count(x), 0);
    return `${count(def.longEntry)} long / ${count(def.shortEntry)} short conditions`;
  }, [def]);

  return (
    <div className="space-y-4 p-3 md:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold">Strategy Builder</h1>
        <span className="text-xs text-muted-foreground">
          {strategyId
            ? `${strategyId ? "saved" : ""} · v${version}${dirty ? " (unsaved edits)" : ""}`
            : "new strategy"}{" "}
          · {ruleSummary}
        </span>
        {statusBadge}
        <div className="ml-auto flex flex-wrap gap-2">
          <Link className="text-sm text-primary underline" href="/app/forex-strategies">
            ← Library
          </Link>
          <Button size="sm" variant="outline" onClick={undo} disabled={history.length === 0}>
            Undo
          </Button>
          <Button size="sm" variant="outline" onClick={() => void onValidate()} disabled={busy}>
            Validate
          </Button>
          <Button size="sm" variant="outline" onClick={() => void onExplain()} disabled={busy}>
            Explain
          </Button>
          <Button size="sm" onClick={() => void onSave()} disabled={busy}>
            Save {strategyId ? "as new version" : ""}
          </Button>
        </div>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      {issues && issues.status === "INVALID" && (
        <div className="rounded-md border border-red-600/40 bg-red-600/5 px-3 py-2 text-sm">
          <p className="font-semibold text-red-700">
            Cannot save/backtest — {issues.issues.filter((i) => i.severity === "ERROR").length}{" "}
            error(s):
          </p>
          <ul className="mt-1 list-disc pl-4 text-xs">
            {issues.issues
              .filter((i) => i.severity === "ERROR")
              .slice(0, 8)
              .map((i, k) => (
                <li key={k}>
                  <b>{i.code}</b> at {i.rulePath}: {i.message}
                  {i.suggestion ? ` — ${i.suggestion}` : ""}
                </li>
              ))}
          </ul>
        </div>
      )}

      {/* Load existing / dataset pickers */}
      <Card>
        <CardContent className="flex flex-wrap items-end gap-2 py-3 text-sm">
          <div>
            <Label className="text-xs">Open strategy</Label>
            <select
              aria-label="Open strategy"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={strategyId ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                if (!id) return;
                window.location.href = `/app/forex-strategies/builder?id=${id}`;
              }}
            >
              <option value="">— new —</option>
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} (v{s.currentVersion})
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Preview dataset</Label>
            <select
              aria-label="Preview dataset"
              className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
              value={previewDataset}
              onChange={(e) => setPreviewDataset(e.target.value)}
            >
              <option value="">— pick —</option>
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.symbol} {d.timeframe})
                </option>
              ))}
            </select>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void onPreview()}
            disabled={busy || !previewDataset}
          >
            Preview signals
          </Button>
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          {/* Meta */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Strategy definition</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm md:grid-cols-2">
              <div>
                <Label className="text-xs">Name</Label>
                <Input
                  value={def.meta.name}
                  onChange={(e) => mutate({ ...def, meta: { ...def.meta, name: e.target.value } })}
                />
              </div>
              <div>
                <Label className="text-xs">Category (label / starting profile)</Label>
                <select
                  aria-label="Strategy category"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={def.meta.category}
                  onChange={(e) =>
                    mutate({ ...def, meta: { ...def.meta, category: e.target.value } })
                  }
                >
                  {STRATEGY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <Label className="text-xs">Description</Label>
                <Input
                  value={def.meta.description}
                  onChange={(e) =>
                    mutate({ ...def, meta: { ...def.meta, description: e.target.value } })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Entry timeframe</Label>
                <select
                  aria-label="Entry timeframe"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={def.meta.entryTimeframe}
                  onChange={(e) =>
                    mutate({ ...def, meta: { ...def.meta, entryTimeframe: e.target.value } })
                  }
                >
                  {TIMEFRAMES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">Higher timeframe (HTF context)</Label>
                <select
                  aria-label="HTF timeframe"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={def.meta.htfTimeframe ?? ""}
                  onChange={(e) =>
                    mutate({ ...def, meta: { ...def.meta, htfTimeframe: e.target.value || null } })
                  }
                >
                  <option value="">— none —</option>
                  {TIMEFRAMES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">Instruments (comma-separated)</Label>
                <Input
                  value={def.meta.supportedInstruments.join(", ")}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      meta: {
                        ...def.meta,
                        supportedInstruments: e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Market type</Label>
                <Input
                  value={def.meta.marketType}
                  onChange={(e) =>
                    mutate({ ...def, meta: { ...def.meta, marketType: e.target.value } })
                  }
                />
              </div>
            </CardContent>
          </Card>

          {/* Rule trees (§8) */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Entry rules — LONG tree</CardTitle>
            </CardHeader>
            <CardContent>
              <RuleTreeEditor
                group={def.longEntry}
                catalog={catalog}
                depth={1}
                pathLabel="LONG entry"
                htfAvailable={def.meta.htfTimeframe != null}
                onChange={(g: RuleGroup) => mutate({ ...def, longEntry: g })}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">
                Entry rules — SHORT tree (also used for opposite-signal exits)
              </CardTitle>
            </CardHeader>
            <CardContent>
              <RuleTreeEditor
                group={def.shortEntry}
                catalog={catalog}
                depth={1}
                pathLabel="SHORT entry"
                htfAvailable={def.meta.htfTimeframe != null}
                onChange={(g: RuleGroup) => mutate({ ...def, shortEntry: g })}
              />
            </CardContent>
          </Card>

          {/* Entry action + exits (§6/§7) */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Entry action &amp; position management</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm md:grid-cols-3">
              <div>
                <Label className="text-xs">Trade direction</Label>
                <select
                  aria-label="Trade direction"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={entryDir}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      entryAction: {
                        ...def.entryAction,
                        direction: e.target.value as "LONG" | "SHORT",
                      },
                    })
                  }
                >
                  <option value="LONG">LONG</option>
                  <option value="SHORT">SHORT</option>
                </select>
              </div>
              {(
                [
                  [
                    "entryPrice",
                    "Entry price reference",
                    [
                      "CLOSE",
                      "PREV_HIGH",
                      "PREV_LOW",
                      "FVG_MIDPOINT",
                      "FVG_BOUNDARY",
                      "OB_BOUNDARY",
                      "LIQUIDITY_LEVEL",
                      "STRUCTURE_LEVEL",
                      "ATR_OFFSET",
                      "FIXED",
                    ],
                  ],
                  [
                    "stopLoss",
                    "Stop-loss reference",
                    ["FIXED_PIPS", "ATR_MULT", "STRUCTURE_LEVEL", "FVG_BOUNDARY", "SWING_LEVEL"],
                  ],
                  [
                    "target",
                    "Target reference",
                    ["RR_MULTIPLE", "FIXED_PIPS", "ATR_MULT", "STRUCTURE_LEVEL"],
                  ],
                ] as const
              ).map(([field, label, options]) => (
                <div key={field}>
                  <Label className="text-xs">{label}</Label>
                  <select
                    aria-label={label}
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                    value={def.entryAction[field]?.source ?? ""}
                    onChange={(e) =>
                      mutate({
                        ...def,
                        entryAction: {
                          ...def.entryAction,
                          [field]: e.target.value ? { source: e.target.value, params: {} } : null,
                        },
                      })
                    }
                  >
                    {field !== "entryPrice" && <option value="">— none —</option>}
                    {options.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                  {def.entryAction[field]?.source === "ATR_MULT" && (
                    <Input
                      className="mt-1 h-8 text-xs"
                      type="number"
                      step="0.1"
                      aria-label={`${label} ATR multiple`}
                      value={String(def.entryAction[field]!.params.mult ?? 1.5)}
                      onChange={(e) =>
                        mutate({
                          ...def,
                          entryAction: {
                            ...def.entryAction,
                            [field]: {
                              source: def.entryAction[field]!.source,
                              params: {
                                ...def.entryAction[field]!.params,
                                mult: Number(e.target.value),
                              },
                            },
                          },
                        })
                      }
                    />
                  )}
                  {def.entryAction[field]?.source === "FIXED_PIPS" && (
                    <Input
                      className="mt-1 h-8 text-xs"
                      type="number"
                      aria-label={`${label} pips`}
                      value={String(def.entryAction[field]!.params.pips ?? 20)}
                      onChange={(e) =>
                        mutate({
                          ...def,
                          entryAction: {
                            ...def.entryAction,
                            [field]: {
                              source: def.entryAction[field]!.source,
                              params: {
                                ...def.entryAction[field]!.params,
                                pips: Number(e.target.value),
                              },
                            },
                          },
                        })
                      }
                    />
                  )}
                  {def.entryAction[field]?.source === "RR_MULTIPLE" && (
                    <Input
                      className="mt-1 h-8 text-xs"
                      type="number"
                      step="0.1"
                      aria-label={`${label} RR`}
                      value={String(def.entryAction[field]!.params.rr ?? 2)}
                      onChange={(e) =>
                        mutate({
                          ...def,
                          entryAction: {
                            ...def.entryAction,
                            [field]: {
                              source: def.entryAction[field]!.source,
                              params: {
                                ...def.entryAction[field]!.params,
                                rr: Number(e.target.value),
                              },
                            },
                          },
                        })
                      }
                    />
                  )}
                </div>
              ))}
              <div>
                <Label className="text-xs">Minimum RR</Label>
                <Input
                  type="number"
                  step="0.1"
                  value={def.entryAction.minRR}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      entryAction: { ...def.entryAction, minRR: Number(e.target.value) },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Max entry delay (bars)</Label>
                <Input
                  type="number"
                  value={def.entryAction.maxEntryDelayBars}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      entryAction: {
                        ...def.entryAction,
                        maxEntryDelayBars: Number(e.target.value),
                      },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Opposite-signal exit</Label>
                <select
                  aria-label="Opposite signal exit"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={String(def.exit.oppositeSignalExit)}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      exit: { ...def.exit, oppositeSignalExit: e.target.value === "true" },
                    })
                  }
                >
                  <option value="true">Yes</option>
                  <option value="false">No</option>
                </select>
              </div>
              <div>
                <Label className="text-xs">Time exit (bars, blank = never)</Label>
                <Input
                  type="number"
                  value={def.exit.maxBarsInTrade ?? ""}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      exit: {
                        ...def.exit,
                        maxBarsInTrade: e.target.value === "" ? null : Number(e.target.value),
                      },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Session-close exit</Label>
                <select
                  aria-label="Session close exit"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={def.exit.sessionCloseExit ?? ""}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      exit: { ...def.exit, sessionCloseExit: e.target.value || null },
                    })
                  }
                >
                  <option value="">— none —</option>
                  {["Asia", "London", "New York", "London/NY overlap"].map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-3">
                <Label className="text-xs">
                  Partial targets (R multiple → % of remaining; sum ≤ 100)
                </Label>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {def.exit.partialTargets.map((t, i) => (
                    <span
                      key={i}
                      className="flex items-center gap-1 rounded border border-border/60 px-2 py-1 text-xs"
                    >
                      <Input
                        className="h-7 w-16 text-xs"
                        type="number"
                        step="0.1"
                        aria-label={`Partial ${i + 1} R multiple`}
                        value={t.rMultiple}
                        onChange={(e) =>
                          mutate({
                            ...def,
                            exit: {
                              ...def.exit,
                              partialTargets: def.exit.partialTargets.map((x, xi) =>
                                xi === i ? { ...x, rMultiple: Number(e.target.value) } : x,
                              ),
                            },
                          })
                        }
                      />
                      R →
                      <Input
                        className="h-7 w-16 text-xs"
                        type="number"
                        aria-label={`Partial ${i + 1} percent`}
                        value={t.percent}
                        onChange={(e) =>
                          mutate({
                            ...def,
                            exit: {
                              ...def.exit,
                              partialTargets: def.exit.partialTargets.map((x, xi) =>
                                xi === i ? { ...x, percent: Number(e.target.value) } : x,
                              ),
                            },
                          })
                        }
                      />
                      %
                      <button
                        type="button"
                        className="text-red-600"
                        onClick={() =>
                          mutate({
                            ...def,
                            exit: {
                              ...def.exit,
                              partialTargets: def.exit.partialTargets.filter((_, xi) => xi !== i),
                            },
                          })
                        }
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                  {def.exit.partialTargets.length < 3 && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        mutate({
                          ...def,
                          exit: {
                            ...def.exit,
                            partialTargets: [
                              ...def.exit.partialTargets,
                              { rMultiple: 1, percent: 50 },
                            ],
                          },
                        })
                      }
                    >
                      + partial
                    </Button>
                  )}
                  <span
                    className={`text-xs ${def.exit.partialTargets.reduce((s, t) => s + t.percent, 0) > 100 ? "text-red-600" : "text-muted-foreground"}`}
                  >
                    sum {def.exit.partialTargets.reduce((s, t) => s + t.percent, 0)}%
                  </span>
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground">
                  Breakeven-after-TP1 and trailing stops are not offered: the simulator cannot
                  modify a stop after entry (documented limitation).
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Filters + risk (§5J/K/L) */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Filters &amp; risk configuration</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm md:grid-cols-3">
              <div>
                <Label className="text-xs">Trade only in sessions</Label>
                <div className="flex flex-wrap gap-1">
                  {["Asia", "London", "New York", "London/NY overlap"].map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={`rounded border px-1.5 py-0.5 text-[10px] ${def.filters.sessions.includes(s) ? "border-primary bg-primary/10" : "border-border"}`}
                      onClick={() =>
                        mutate({
                          ...def,
                          filters: {
                            ...def.filters,
                            sessions: def.filters.sessions.includes(s)
                              ? def.filters.sessions.filter((x) => x !== s)
                              : [...def.filters.sessions, s],
                          },
                        })
                      }
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <Label className="text-xs">News blackout (minutes)</Label>
                <Input
                  type="number"
                  value={def.filters.newsBlackoutMinutes}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      filters: { ...def.filters, newsBlackoutMinutes: Number(e.target.value) },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Max spread (points)</Label>
                <Input
                  type="number"
                  value={def.filters.maxSpreadPoints ?? ""}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      filters: {
                        ...def.filters,
                        maxSpreadPoints: e.target.value === "" ? null : Number(e.target.value),
                      },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Min ATR (points)</Label>
                <Input
                  type="number"
                  value={def.filters.minAtrPoints ?? ""}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      filters: {
                        ...def.filters,
                        minAtrPoints: e.target.value === "" ? null : Number(e.target.value),
                      },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Max ATR (points)</Label>
                <Input
                  type="number"
                  value={def.filters.maxAtrPoints ?? ""}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      filters: {
                        ...def.filters,
                        maxAtrPoints: e.target.value === "" ? null : Number(e.target.value),
                      },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Risk % per trade</Label>
                <Input
                  type="number"
                  step="0.1"
                  value={def.risk.riskPercentPerTrade}
                  onChange={(e) =>
                    mutate({
                      ...def,
                      risk: { ...def.risk, riskPercentPerTrade: Number(e.target.value) },
                    })
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Max RR cap</Label>
                <Input
                  type="number"
                  step="0.5"
                  value={def.risk.maxRR}
                  onChange={(e) =>
                    mutate({ ...def, risk: { ...def.risk, maxRR: Number(e.target.value) } })
                  }
                />
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right rail: explanation / preview / backtest (§9/§14) */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Sandbox preview (§14)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <Label className="text-xs">Backtest dataset</Label>
                  <select
                    aria-label="Backtest dataset"
                    className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                    value={backtestDataset}
                    onChange={(e) => setBacktestDataset(e.target.value)}
                  >
                    <option value="">— pick —</option>
                    {datasets.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.symbol} {d.timeframe})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">From</Label>
                  <Input
                    type="date"
                    value={backtestFrom}
                    onChange={(e) => setBacktestFrom(e.target.value)}
                  />
                </div>
                <div>
                  <Label className="text-xs">To</Label>
                  <Input
                    type="date"
                    value={backtestTo}
                    onChange={(e) => setBacktestTo(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void onBacktest()} disabled={busy}>
                  Run backtest (Phase 11 engine)
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void onExport()}
                  disabled={!strategyId}
                >
                  Export JSON
                </Button>
              </div>
              <p className="text-[10px] text-muted-foreground">
                Backtests reuse the verified simulator (spread/slippage/commission/news/risk gates).
                Entries fill at the next bar&apos;s open; risk-engine blocks always override
                signals.
              </p>
            </CardContent>
          </Card>

          {explanation?.ok && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Auto-generated explanation (§9)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                <p>{explanation.explanation.summary}</p>
                <p>
                  <b>Entry:</b> {explanation.explanation.entryLogic}
                </p>
                <p>
                  <b>Exit:</b> {explanation.explanation.exitLogic}
                </p>
                <p>{explanation.explanation.filters}</p>
                <p>{explanation.explanation.riskRules}</p>
                <p>
                  {explanation.explanation.timeframes} {explanation.explanation.supportedMarkets}
                </p>
                <details>
                  <summary className="cursor-pointer text-primary">Known limitations</summary>
                  <ul className="mt-1 list-disc pl-4">
                    {explanation.explanation.knownLimitations.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                </details>
              </CardContent>
            </Card>
          )}

          {preview?.ok && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Preview — sample signals (§16 evidence)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                <p>
                  {preview.summary.barsEvaluated} bars evaluated · {preview.summary.passBars} pass ·{" "}
                  {preview.summary.noDataBars} with missing data
                </p>
                {preview.signals.map((s, i) => (
                  <details key={i} className="rounded border border-border/60 p-2">
                    <summary className="cursor-pointer">
                      Signal @ {new Date(s.time).toISOString().slice(0, 16).replace("T", " ")} — all{" "}
                      {s.conditions.length} conditions PASS
                    </summary>
                    <table className="mt-1 w-full">
                      <tbody>
                        {s.conditions.map((c, k) => (
                          <tr key={k}>
                            <td className="pr-2">{c.label}</td>
                            <td className="text-emerald-700">{c.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                ))}
                {preview.signals.length === 0 && (
                  <p className="text-muted-foreground">
                    No signals in the preview window — adjust rules or dataset.
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {issues && issues.status !== "INVALID" && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Validation report (§10)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-xs">
                {issues.issues.length === 0 && (
                  <p className="text-emerald-700">No issues — the definition is fully valid.</p>
                )}
                {issues.issues.map((i, k) => (
                  <p key={k}>
                    <b
                      className={
                        i.severity === "ERROR"
                          ? "text-red-600"
                          : i.severity === "WARNING"
                            ? "text-amber-600"
                            : "text-sky-600"
                      }
                    >
                      {i.code}
                    </b>{" "}
                    [{i.rulePath}] {i.message}
                    {i.suggestion ? ` — ${i.suggestion}` : ""}
                  </p>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
