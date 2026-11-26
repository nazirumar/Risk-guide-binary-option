"use client";

/**
 * Phase 9 — Setup Intelligence dashboard (spec §10) inside the Forex Planner.
 *
 * The client submits EVIDENCE ONLY — every score, the risk decision and the
 * outcome come from the server (spec §12: "Do not trust client-side scores").
 * Layout: setup overview → quality score → evidence breakdown (expandable) →
 * confluence panel → risk summary → decision panel. Responsive; nothing overflows.
 */
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SETUP_CATEGORIES,
  SETUP_CATEGORY_LABELS,
  STRATEGY_TYPES,
  type SetupCategory,
  type SetupEvaluationResult,
  type EvidenceStatus,
} from "@/lib/setup-intel/types";
import {
  archiveSetupProfileAction,
  createSetupProfileAction,
  duplicateSetupProfileAction,
  evaluateSetupAction,
  getSetupEvaluationHistoryAction,
  listSetupProfilesAction,
  restoreDefaultProfilesAction,
} from "@/server/actions/setup-intel";

export interface SetupIntelTarget {
  level: number;
  price: string;
}

interface ProfileRow {
  id: string | null;
  name: string;
  strategyType: string;
  weights: Record<string, number>;
  config: Record<string, unknown>;
  isTemplate: boolean;
}

interface HistoryRow {
  id: string;
  symbol: string;
  direction: string;
  classification: string;
  outcome: string;
  overallScore: string;
  evaluatedAt: string;
  profileName: string | null;
}

interface Props {
  accountId: string;
  symbol: string;
  direction: "BUY" | "SELL";
  entry: string;
  stopLoss: string;
  targets: SetupIntelTarget[];
  volume: string;
  plannedEntryTime: string;
  timeframe: string;
}

const EVIDENCE_STATUS_STYLE: Record<EvidenceStatus, string> = {
  STRONG: "border-emerald-600/40 bg-emerald-600/10 text-emerald-700",
  MODERATE: "border-sky-600/40 bg-sky-600/10 text-sky-700",
  WEAK: "border-amber-600/40 bg-amber-600/10 text-amber-700",
  NEUTRAL: "border-border bg-muted text-muted-foreground",
  MISSING: "border-border bg-muted text-muted-foreground italic",
  CONFLICTED: "border-red-600/40 bg-red-600/10 text-red-700",
};

const OUTCOME_STYLE: Record<string, string> = {
  TRADE_CANDIDATE: "border-emerald-600/40 bg-emerald-600/10 text-emerald-700",
  TRADE_CANDIDATE_WITH_WARNINGS: "border-amber-600/40 bg-amber-600/10 text-amber-700",
  NO_TRADE: "border-red-600/40 bg-red-600/10 text-red-700",
  INSUFFICIENT_DATA: "border-border bg-muted text-muted-foreground",
};

const CLASSIFICATION_STYLE: Record<string, string> = {
  EXCELLENT: "text-emerald-700",
  STRONG: "text-sky-700",
  MODERATE: "text-amber-700",
  WEAK: "text-orange-700",
  INVALID: "text-red-700",
  INSUFFICIENT_DATA: "text-muted-foreground",
};

export function SetupIntelPanel(props: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [profileId, setProfileId] = useState<string>("");
  const [result, setResult] = useState<SetupEvaluationResult | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [openCategory, setOpenCategory] = useState<string | null>(null);
  const [showEvidence, setShowEvidence] = useState(false);
  const [showProfiles, setShowProfiles] = useState(false);

  // ── evidence inputs (all optional; provenance defaults to USER/manual) ──
  const [regime, setRegime] = useState("UNKNOWN");
  const [htfDirection, setHtfDirection] = useState("NEUTRAL");
  const [htfTimeframe, setHtfTimeframe] = useState("H4");
  const [structureTypes, setStructureTypes] = useState<string[]>([]);
  const [structureDirection, setStructureDirection] = useState("BULLISH");
  const [liquidityTypes, setLiquidityTypes] = useState<string[]>([]);
  const [confirmations, setConfirmations] = useState<string[]>([]);
  const [sessionName, setSessionName] = useState("");
  const [atr, setAtr] = useState("");
  const [spreadPips, setSpreadPips] = useState("");
  const [swingHigh, setSwingHigh] = useState("");
  const [swingLow, setSwingLow] = useState("");
  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileType, setNewProfileType] = useState("CUSTOM");

  const prov = useCallback(
    () => ({
      source: "USER" as const,
      capturedAt: new Date().toISOString(),
      mode: "manual" as const,
    }),
    [],
  );

  const loadProfiles = useCallback(async () => {
    const res = await listSetupProfilesAction();
    if (res.ok) {
      setProfiles(res.profiles as unknown as ProfileRow[]);
      if (!profileId) setProfileId((res.profiles.find((p) => p.id)?.id as string) ?? "");
    }
  }, [profileId]);

  const loadHistory = useCallback(async () => {
    const res = await getSetupEvaluationHistoryAction({});
    if (res.ok) setHistory(res.evaluations as unknown as HistoryRow[]);
  }, []);

  useEffect(() => {
    void loadProfiles();
    void loadHistory();
  }, [loadProfiles, loadHistory]);

  const buildRequest = useCallback(() => {
    const direction = props.direction === "BUY" ? "LONG" : "SHORT";
    const structureEvents = structureTypes.map((t, i) => ({
      type: t,
      direction: structureDirection,
      occurredAt: new Date().toISOString(),
      provenance: prov(),
      _i: i,
    }));
    const liquidityEvents = liquidityTypes.map((t) => ({
      type: t,
      direction: structureDirection,
      provenance: prov(),
    }));
    return {
      tradingAccountId: props.accountId,
      profileId: profileId || null,
      symbol: props.symbol.trim(),
      direction,
      entryPrice: props.entry,
      stopLossPrice: props.stopLoss,
      targetPrices: props.targets.filter((t) => t.price).map((t) => t.price),
      volumeLots: props.volume || null,
      plannedEntryTime: props.plannedEntryTime || null,
      timeframe: props.timeframe || null,
      marketContext: { regime, provenance: prov() },
      htfBias: { direction: htfDirection, timeframe: htfTimeframe, provenance: prov() },
      structure:
        structureEvents.length > 0 ? { events: structureEvents, provenance: prov() } : null,
      liquidity:
        liquidityEvents.length > 0 ? { events: liquidityEvents, provenance: prov() } : null,
      confirmations: confirmations.map((t) => ({
        type: t,
        direction: structureDirection,
        provenance: prov(),
      })),
      session: sessionName ? { name: sessionName, provenance: prov() } : null,
      volatility:
        atr || spreadPips
          ? { atrValue: atr || undefined, spreadPips: spreadPips || undefined, provenance: prov() }
          : null,
      rangeContext: swingHigh && swingLow ? { swingHigh, swingLow, provenance: prov() } : null,
    };
  }, [
    props,
    regime,
    htfDirection,
    htfTimeframe,
    structureTypes,
    structureDirection,
    liquidityTypes,
    confirmations,
    sessionName,
    atr,
    spreadPips,
    swingHigh,
    swingLow,
    profileId,
    prov,
  ]);

  const ready = useMemo(
    () =>
      Boolean(
        props.accountId &&
        props.symbol &&
        props.entry &&
        props.stopLoss &&
        props.targets.some((t) => t.price),
      ),
    [props],
  );

  const run = () =>
    startTransition(async () => {
      const res = await evaluateSetupAction(buildRequest());
      if (res.ok) {
        setResult(res.result);
        setMessage(null);
        void loadHistory();
      } else {
        setMessage(res.message);
      }
    });

  const runProfileOp = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    startTransition(async () => {
      const res = await fn();
      setMessage(res.message);
      if (res.ok) void loadProfiles();
    });

  const profile = profiles.find((p) => p.id === profileId);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">
          Setup intelligence (server-scored, deterministic)
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          Decision support only — scores are computed SERVER-SIDE from the evidence you supply. A
          high score never overrides the risk engine, an invalid stop, a mandatory news blackout or
          missing critical data. It never promises profitability.
        </p>
        {message && (
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
            {message}
          </div>
        )}

        {/* Profile row */}
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <Label>Strategy profile</Label>
            <select
              aria-label="Strategy profile"
              className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
            >
              {profiles.map((p) => (
                <option key={p.id ?? p.name} value={p.id ?? ""}>
                  {p.name} {p.isTemplate ? "(template — pick to copy)" : ""}
                </option>
              ))}
            </select>
          </div>
          <Button variant="outline" size="sm" onClick={() => setShowProfiles((v) => !v)}>
            Manage profiles
          </Button>
          <Button size="sm" disabled={pending || !ready} onClick={run}>
            Run evaluation
          </Button>
        </div>
        {!ready && (
          <p className="text-xs text-amber-700">
            Fill in symbol, entry, stop-loss and at least one target in the planner to run an
            evaluation.
          </p>
        )}

        {showProfiles && (
          <div className="space-y-2 rounded-md border border-border p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <Label className="text-xs">New profile name</Label>
                <Input
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="My ICT setup"
                  className="w-48"
                />
              </div>
              <div>
                <Label className="text-xs">Type</Label>
                <select
                  aria-label="Profile strategy type"
                  className="flex h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                  value={newProfileType}
                  onChange={(e) => setNewProfileType(e.target.value)}
                >
                  {STRATEGY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={pending || !newProfileName}
                onClick={() => {
                  const base = profile ?? profiles[0];
                  void runProfileOp(() =>
                    createSetupProfileAction({
                      name: newProfileName,
                      strategyType: newProfileType,
                      weights: base?.weights ?? {},
                      config: base?.config ?? {},
                    }),
                  );
                }}
              >
                Create (from selected weights)
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={pending || !profileId}
                onClick={() => void runProfileOp(() => duplicateSetupProfileAction(profileId))}
              >
                Duplicate selected
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={pending || !profileId}
                onClick={() => void runProfileOp(() => archiveSetupProfileAction(profileId))}
              >
                Archive selected
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => void runProfileOp(() => restoreDefaultProfilesAction())}
              >
                Restore defaults
              </Button>
            </div>
            {profile && (
              <p className="text-xs text-muted-foreground">
                {profile.name}: weights{" "}
                {Object.entries(profile.weights)
                  .filter(([, w]) => w > 0)
                  .map(([k, w]) => `${k} ${w}`)
                  .join(" · ") || "—"}
              </p>
            )}
            {profile?.config && typeof profile.config === "object" && (
              <p className="text-xs text-muted-foreground">
                Min score{" "}
                {String((profile.config as Record<string, unknown>).minScorePercent ?? "—")}% · min
                RR {String((profile.config as Record<string, unknown>).minRewardRisk ?? "—")} ·
                mandatory:{" "}
                {JSON.stringify(
                  (profile.config as Record<string, unknown>).mandatoryEvidence ?? [],
                )}
              </p>
            )}
          </div>
        )}

        {/* Evidence form */}
        <div className="rounded-md border border-border">
          <button
            className="w-full px-3 py-2 text-left text-sm font-medium hover:bg-muted/40"
            onClick={() => setShowEvidence((v) => !v)}
          >
            {showEvidence ? "▾" : "▸"} Evidence inputs (optional — missing inputs are reported
            honestly, never guessed)
          </button>
          {showEvidence && (
            <div className="space-y-3 border-t border-border/60 px-3 py-2">
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <div>
                  <Label className="text-xs">Market regime</Label>
                  <select
                    aria-label="Market regime"
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                    value={regime}
                    onChange={(e) => setRegime(e.target.value)}
                  >
                    {["TREND", "RANGE", "CONSOLIDATION", "VOLATILE", "TRANSITION", "UNKNOWN"].map(
                      (r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ),
                    )}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">HTF bias</Label>
                  <select
                    aria-label="HTF bias direction"
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                    value={htfDirection}
                    onChange={(e) => setHtfDirection(e.target.value)}
                  >
                    {["BULLISH", "BEARISH", "NEUTRAL"].map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">HTF timeframe</Label>
                  <Input value={htfTimeframe} onChange={(e) => setHtfTimeframe(e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Structure direction</Label>
                  <select
                    aria-label="Structure direction"
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                    value={structureDirection}
                    onChange={(e) => setStructureDirection(e.target.value)}
                  >
                    {["BULLISH", "BEARISH", "NEUTRAL"].map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <ChipGroup
                label="Structure events"
                options={["HH", "HL", "LH", "LL", "BOS", "MSS", "CHOCH"]}
                selected={structureTypes}
                onToggle={(t) =>
                  setStructureTypes((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))
                }
              />
              <ChipGroup
                label="Liquidity observations"
                options={[
                  "SWEEP",
                  "SWEEP_CONFIRMED",
                  "EQUAL_HIGHS",
                  "EQUAL_LOWS",
                  "PREV_DAY_HIGH_TEST",
                  "PREV_DAY_LOW_TEST",
                  "PREV_WEEK_HIGH_TEST",
                  "PREV_WEEK_LOW_TEST",
                  "LIQUIDITY_TARGET_NEAR",
                ]}
                selected={liquidityTypes}
                onToggle={(t) =>
                  setLiquidityTypes((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))
                }
              />
              <ChipGroup
                label="Confirmations (ICT/SMC objects)"
                options={[
                  "FVG",
                  "ORDER_BLOCK",
                  "BREAKER_BLOCK",
                  "PREMIUM_ZONE",
                  "DISCOUNT_ZONE",
                  "SESSION_TIMING",
                  "HTF_ALIGNMENT",
                  "SIGNAL_CONFIRMATION",
                ]}
                selected={confirmations}
                onToggle={(t) =>
                  setConfirmations((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))
                }
              />
              <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                <div>
                  <Label className="text-xs">Session (blank = derive)</Label>
                  <select
                    aria-label="Session"
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                    value={sessionName}
                    onChange={(e) => setSessionName(e.target.value)}
                  >
                    <option value="">derive from time</option>
                    {["ASIA", "LONDON", "NEW_YORK", "SYDNEY", "OFF_HOURS"].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">ATR</Label>
                  <Input
                    value={atr}
                    onChange={(e) => setAtr(e.target.value)}
                    placeholder="0.0012"
                  />
                </div>
                <div>
                  <Label className="text-xs">Spread (pips)</Label>
                  <Input
                    value={spreadPips}
                    onChange={(e) => setSpreadPips(e.target.value)}
                    placeholder="1.5"
                  />
                </div>
                <div>
                  <Label className="text-xs">Range high</Label>
                  <Input value={swingHigh} onChange={(e) => setSwingHigh(e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Range low</Label>
                  <Input value={swingLow} onChange={(e) => setSwingLow(e.target.value)} />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Result dashboard (§10) */}
        {result && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <Card>
                <CardHeader className="pb-1">
                  <CardTitle className="text-sm">Setup overview</CardTitle>
                </CardHeader>
                <CardContent className="space-y-0.5 text-xs">
                  <p>
                    <b>{result.symbol}</b> · {result.direction}
                  </p>
                  <p>
                    Entry {props.entry} · SL {props.stopLoss} · TP{" "}
                    {props.targets
                      .filter((t) => t.price)
                      .map((t) => t.price)
                      .join(", ")}
                  </p>
                  <p className="text-muted-foreground">
                    Evaluated {result.evaluatedAt.slice(0, 16).replace("T", " ")}Z · engine v
                    {result.engineVersion}
                  </p>
                  <p className="text-muted-foreground">
                    Data: {result.dataQuality.status}
                    {result.dataQuality.staleFields.length > 0
                      ? ` (stale: ${result.dataQuality.staleFields.join(", ")})`
                      : ""}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-1">
                  <CardTitle className="text-sm">Setup quality score</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-xs">
                  <p className="text-2xl font-bold">
                    {result.weightedPercent}%
                    <span className="text-sm font-normal text-muted-foreground"> / 100</span>
                  </p>
                  <p
                    className={`font-semibold ${CLASSIFICATION_STYLE[result.classification] ?? ""}`}
                  >
                    {result.classification}
                  </p>
                  <p>
                    Evidence completeness: {result.dataQuality.missingFields.length} missing
                    field(s)
                  </p>
                  <p className="text-muted-foreground">{result.disclosure}</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-1">
                  <CardTitle className="text-sm">Decision</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-xs">
                  <span
                    className={`inline-block rounded border px-2 py-0.5 font-bold ${OUTCOME_STYLE[result.outcome] ?? ""}`}
                  >
                    {result.outcome}
                  </span>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {result.outcomeReasons.map((r, i) => (
                      <li
                        key={i}
                        className={
                          r.severity === "CRITICAL"
                            ? "text-red-700"
                            : r.severity === "WARN"
                              ? "text-amber-700"
                              : ""
                        }
                      >
                        {r.message}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            </div>

            {/* Evidence breakdown */}
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">Evidence breakdown</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                {result.categories.map((c) => (
                  <div key={c.category} className="rounded-md border border-border/60">
                    <button
                      className="flex w-full flex-wrap items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted/40"
                      onClick={() =>
                        setOpenCategory(openCategory === c.category ? null : c.category)
                      }
                    >
                      <span className="font-semibold">
                        {SETUP_CATEGORY_LABELS[c.category as SetupCategory] ?? c.category}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 ${EVIDENCE_STATUS_STYLE[c.status]}`}
                      >
                        {c.status}
                      </span>
                      <span className="ml-auto tabular-nums">
                        {c.score}/{c.max} × w{c.weight}
                      </span>
                      <div className="h-1.5 w-24 overflow-hidden rounded bg-muted">
                        <div
                          className={`h-full ${c.status === "CONFLICTED" ? "bg-red-600" : c.status === "STRONG" ? "bg-emerald-600" : c.status === "MISSING" ? "bg-muted-foreground/40" : "bg-sky-600"}`}
                          style={{ width: `${c.max > 0 ? (c.score / c.max) * 100 : 0}%` }}
                        />
                      </div>
                    </button>
                    {openCategory === c.category && (
                      <div className="space-y-1 border-t border-border/60 px-3 py-2 text-xs">
                        <p>{c.explanation}</p>
                        {c.evidence.length > 0 && (
                          <ul className="list-disc pl-4">
                            {c.evidence.map((e, i) => (
                              <li key={i}>
                                <b>{e.code}</b>: {e.message}
                              </li>
                            ))}
                          </ul>
                        )}
                        {c.missing.length > 0 && (
                          <p className="text-amber-700">Missing: {c.missing.join("; ")}</p>
                        )}
                        {c.contradictions.length > 0 && (
                          <ul className="list-disc pl-4 text-red-700">
                            {c.contradictions.map((x, i) => (
                              <li key={i}>{x}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Confluence panel */}
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">Confluence & conflicts</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-2 text-xs md:grid-cols-2">
                <div>
                  <p className="font-semibold">
                    Supporting ({result.confluence.supporting.length})
                  </p>
                  <ul className="list-disc pl-4">
                    {result.confluence.supporting.slice(0, 12).map((e, i) => (
                      <li key={i}>
                        <b>{e.code}</b> {e.direction ? `(${e.direction.toLowerCase()})` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="font-semibold">
                    Conflicting ({result.confluence.conflicting.length})
                  </p>
                  <ul className="list-disc pl-4">
                    {result.confluence.conflicting.map((c, i) => (
                      <li
                        key={i}
                        className={c.severity === "CRITICAL" ? "text-red-700" : "text-amber-700"}
                      >
                        <b>{c.severity}</b>: {c.message}
                      </li>
                    ))}
                  </ul>
                </div>
                {result.confluence.correlated.length > 0 && (
                  <div>
                    <p className="font-semibold">Correlated (not double-counted)</p>
                    <ul className="list-disc pl-4">
                      {result.confluence.correlated.map((c, i) => (
                        <li key={i}>{c.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {result.confluence.duplicates.length > 0 && (
                  <div>
                    <p className="font-semibold">Duplicates</p>
                    <ul className="list-disc pl-4">
                      {result.confluence.duplicates.map((d, i) => (
                        <li key={i}>{d.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {result.confluence.missingConfirmations.length > 0 && (
                  <div className="md:col-span-2">
                    <p className="font-semibold text-red-700">Mandatory confirmations missing</p>
                    <p>{result.confluence.missingConfirmations.join(", ")}</p>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Risk + news summaries (reused engine results) */}
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">
                  Risk & news summary (authoritative engines)
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-2 text-xs md:grid-cols-2">
                <div>
                  <p className="font-semibold">Phase 4 risk engine</p>
                  <p>
                    Outcome {result.riskSummary.outcome} (severity {result.riskSummary.severity})
                  </p>
                  <p>
                    Planned risk {result.riskSummary.plannedRiskPercent ?? "—"}% · size{" "}
                    {result.riskSummary.positionSizeLots ?? "—"} lots
                  </p>
                  <p>
                    RR (nearest target) {result.riskSummary.plannedRewardRatio ?? "—"}:1 · margin
                    util {result.riskSummary.marginUtilizationPercent ?? "—"}%
                  </p>
                </div>
                <div>
                  <p className="font-semibold">Phase 8 news</p>
                  <p>
                    Outcome {result.newsSummary.outcome} · blackout{" "}
                    {result.newsSummary.blackoutStatus}
                  </p>
                  <p className="text-muted-foreground">
                    Next: {result.newsSummary.nextRelevantEvent ?? "none in window"}
                  </p>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* History */}
        {history.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              Evaluation history ({history.length})
            </summary>
            <ul className="space-y-0.5 pl-4 pt-1 text-xs">
              {history.slice(0, 10).map((h) => (
                <li key={h.id}>
                  {h.evaluatedAt.slice(0, 16).replace("T", " ")}Z · {h.symbol} {h.direction} ·{" "}
                  {h.overallScore}% {h.classification} · {h.outcome}
                  {h.profileName ? ` · ${h.profileName}` : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

function ChipGroup({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string;
  options: string[];
  selected: string[];
  onToggle: (v: string) => void;
}) {
  return (
    <div>
      <Label className="text-xs">{label}</Label>
      <div className="flex flex-wrap gap-1.5 pt-1">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            className={`rounded-full border px-2 py-0.5 text-xs ${selected.includes(o) ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`}
            onClick={() => onToggle(o)}
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}
