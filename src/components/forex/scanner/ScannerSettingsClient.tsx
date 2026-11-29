"use client";

/**
 * Phase 17 — master scanner configuration.
 *
 * Simple controls cover the frequently changed fields; advanced sections
 * (score/ranking weights, news and risk filters, alert preferences) are
 * edited as JSON and validated locally before the server action validates
 * them again. Alerts remain disabled until explicitly enabled and saved.
 */
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { saveScannerConfigurationAction } from "@/server/actions/forex-scanner";
import { DEFAULT_SCANNER_CONFIG } from "@/lib/scanner/defaults";
import { ScannerRiskNotice } from "@/components/forex/scanner/ScannerRiskNotice";

type ActionMessage = { kind: "success" | "error"; text: string } | null;

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asList(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : fallback;
}

function jsonText(value: unknown, fallback: unknown): string {
  return JSON.stringify(value ?? fallback, null, 2);
}

function parseObject(text: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

export function ScannerSettingsClient({ config }: { config: Record<string, unknown> }) {
  const router = useRouter();
  const initial: Record<string, unknown> = { ...DEFAULT_SCANNER_CONFIG, ...config };
  const [enabled, setEnabled] = useState(initial.enabled === true);
  const [interval, setInterval] = useState(String(asNumber(initial.scanIntervalMinutes, 15)));
  const [minScore, setMinScore] = useState(String(asNumber(initial.minScore, 70)));
  const [timeframes, setTimeframes] = useState(
    asList(initial.timeframes, [...DEFAULT_SCANNER_CONFIG.timeframes]).join(", "),
  );
  const [profiles, setProfiles] = useState(asList(initial.strategyProfiles, ["ICT"]).join(", "));
  const [sessions, setSessions] = useState(
    asList(initial.sessionFilters, ["LONDON", "NEW_YORK"]).join(", "),
  );
  const [scoreWeights, setScoreWeights] = useState(() =>
    jsonText(initial.scoreWeights, DEFAULT_SCANNER_CONFIG.scoreWeights),
  );
  const [rankingWeights, setRankingWeights] = useState(() =>
    jsonText(initial.rankingWeights, DEFAULT_SCANNER_CONFIG.rankingWeights),
  );
  const [newsFilters, setNewsFilters] = useState(() =>
    jsonText(initial.newsFilters, DEFAULT_SCANNER_CONFIG.newsFilters),
  );
  const [riskFilters, setRiskFilters] = useState(() =>
    jsonText(initial.riskFilters, DEFAULT_SCANNER_CONFIG.riskFilters),
  );
  const [alertPrefs, setAlertPrefs] = useState(() =>
    jsonText(initial.alertPrefs, DEFAULT_SCANNER_CONFIG.alertPrefs),
  );
  const [message, setMessage] = useState<ActionMessage>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    let input: Record<string, unknown>;
    try {
      input = {
        ...initial,
        enabled,
        scanIntervalMinutes: Number(interval),
        minScore: Number(minScore),
        timeframes: timeframes.split(/[\s,]+/).filter(Boolean),
        strategyProfiles: profiles.split(/[\s,]+/).filter(Boolean),
        sessionFilters: sessions.split(/[\s,]+/).filter(Boolean),
        scoreWeights: parseObject(scoreWeights, "Score weights"),
        rankingWeights: parseObject(rankingWeights, "Ranking weights"),
        newsFilters: parseObject(newsFilters, "News filters"),
        riskFilters: parseObject(riskFilters, "Risk filters"),
        alertPrefs: parseObject(alertPrefs, "Alert preferences"),
      };
    } catch (error) {
      setMessage({
        kind: "error",
        text: error instanceof Error ? error.message : "Invalid configuration JSON.",
      });
      return;
    }
    startTransition(async () => {
      const res = await saveScannerConfigurationAction(input);
      setMessage({ kind: res.ok ? "success" : "error", text: res.message });
      if (res.ok) router.refresh();
    });
  }

  return (
    <div className="space-y-6" data-testid="scanner-settings">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Scanner settings</h1>
        <p className="text-sm text-muted-foreground">
          Master configuration for scanning, scoring, ranking, filtering and alerts.
        </p>
      </div>

      <ScannerRiskNotice />

      {message ? (
        <p
          role="status"
          data-testid="scanner-settings-message"
          className={
            message.kind === "success"
              ? "rounded-md border border-profit/40 bg-profit/10 p-2.5 text-xs text-profit"
              : "rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
          }
        >
          {message.text}
        </p>
      ) : null}

      <form onSubmit={onSubmit} className="space-y-4">
        <Card data-testid="scanner-settings-basic">
          <CardHeader>
            <CardTitle className="text-base">Scan controls</CardTitle>
            <CardDescription>
              All optional features are off by default. Enabling the scanner never enables trade
              execution or risk-rule overrides.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="scanner-enabled">Scanner enabled</Label>
                <p className="text-xs text-muted-foreground">
                  Off by default. Queued requests stay queued while disabled.
                </p>
              </div>
              <Switch
                id="scanner-enabled"
                checked={enabled}
                onCheckedChange={(v) => setEnabled(v === true)}
                disabled={pending}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="scanner-interval">Scan interval (minutes)</Label>
                <Input
                  id="scanner-interval"
                  type="number"
                  min={5}
                  max={1440}
                  value={interval}
                  onChange={(e) => setInterval(e.target.value)}
                  disabled={pending}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="scanner-min-score">Minimum score</Label>
                <Input
                  id="scanner-min-score"
                  type="number"
                  min={0}
                  max={100}
                  value={minScore}
                  onChange={(e) => setMinScore(e.target.value)}
                  disabled={pending}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="scanner-timeframes">Timeframes</Label>
                <Input
                  id="scanner-timeframes"
                  value={timeframes}
                  onChange={(e) => setTimeframes(e.target.value)}
                  placeholder="H4, H1, M15, M5"
                  disabled={pending}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="scanner-profiles">Strategy profiles</Label>
                <Input
                  id="scanner-profiles"
                  value={profiles}
                  onChange={(e) => setProfiles(e.target.value)}
                  placeholder="ICT, SMC"
                  disabled={pending}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="scanner-sessions">Session filters</Label>
                <Input
                  id="scanner-sessions"
                  value={sessions}
                  onChange={(e) => setSessions(e.target.value)}
                  placeholder="LONDON, NEW_YORK"
                  disabled={pending}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card data-testid="scanner-settings-advanced">
          <CardHeader>
            <CardTitle className="text-base">Filters, weights and alerts</CardTitle>
            <CardDescription>
              Each field must be a JSON object. The server validates bounds and rejects unknown enum
              values. Score weights are relative evidence contributions, never win rates.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 lg:grid-cols-2">
            <JsonField
              label="Score weights"
              id="scanner-score-weights"
              value={scoreWeights}
              onChange={setScoreWeights}
              disabled={pending}
            />
            <JsonField
              label="Ranking weights"
              id="scanner-ranking-weights"
              value={rankingWeights}
              onChange={setRankingWeights}
              disabled={pending}
            />
            <JsonField
              label="News filters"
              id="scanner-news-filters"
              value={newsFilters}
              onChange={setNewsFilters}
              disabled={pending}
            />
            <JsonField
              label="Risk filters"
              id="scanner-risk-filters"
              value={riskFilters}
              onChange={setRiskFilters}
              disabled={pending}
            />
            <div className="lg:col-span-2">
              <JsonField
                label="Alert preferences (off by default)"
                id="scanner-alert-prefs"
                value={alertPrefs}
                onChange={setAlertPrefs}
                disabled={pending}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                No alert channel sends anything unless <code>alertPrefs.enabled</code> is true and
                the corresponding channel is selected. Risk-engine blocks cannot be bypassed.
              </p>
            </div>
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="sm" disabled={pending} data-testid="scanner-settings-save">
            {pending ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
            Save configuration
          </Button>
          <span className="text-xs text-muted-foreground">
            Scores rank research ideas; they are not probabilities or trade instructions.
          </span>
        </div>
      </form>
    </div>
  );
}

function JsonField({
  label,
  id,
  value,
  onChange,
  disabled,
}: {
  label: string;
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={7}
        className="font-mono text-xs"
        disabled={disabled}
      />
    </div>
  );
}
