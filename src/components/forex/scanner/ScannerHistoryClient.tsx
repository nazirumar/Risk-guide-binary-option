"use client";

/**
 * Phase 17 — filterable candidate history.
 *
 * The server provides the user's bounded history snapshot; filtering happens
 * locally so switching status/decision/symbol/score needs no round trip.
 */
import { useMemo, useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ScannerCandidateTable } from "@/components/forex/scanner/ScannerCandidateTable";
import { ScannerRiskNotice } from "@/components/forex/scanner/ScannerRiskNotice";
import { SCANNER_STATUSES, type ScannerCandidateDTO } from "@/lib/scanner/types";

const DECISIONS = [
  "TRADE_CANDIDATE",
  "TRADE_CANDIDATE_WITH_WARNINGS",
  "WATCH",
  "NO_TRADE",
  "BLOCKED",
  "INSUFFICIENT_DATA",
] as const;

const ALL = "all";

export function ScannerHistoryClient({ candidates }: { candidates: ScannerCandidateDTO[] }) {
  const [status, setStatus] = useState(ALL);
  const [decision, setDecision] = useState(ALL);
  const [symbol, setSymbol] = useState(ALL);
  const [minScore, setMinScore] = useState("");

  const symbols = useMemo(
    () => Array.from(new Set(candidates.map((c) => c.symbol))).sort(),
    [candidates],
  );

  const filtered = useMemo(() => {
    const threshold = minScore.trim() === "" ? null : Number(minScore);
    return candidates.filter((c) => {
      if (status !== ALL && c.status !== status) return false;
      if (decision !== ALL && c.decision !== decision) return false;
      if (symbol !== ALL && c.symbol !== symbol) return false;
      if (threshold !== null && Number.isFinite(threshold) && c.score < threshold) return false;
      return true;
    });
  }, [candidates, status, decision, symbol, minScore]);

  return (
    <div className="space-y-6" data-testid="scanner-history">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Candidate history</h1>
        <p className="text-sm text-muted-foreground">
          Past evaluations with their recorded status, decision, score and data state.
        </p>
      </div>

      <ScannerRiskNotice />

      <Card data-testid="scanner-history-filters">
        <CardHeader>
          <CardTitle className="text-base">Filters</CardTitle>
          <CardDescription>
            Historical outcomes are descriptive. Scores are ranking heuristics, never probabilities
            of success.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="scanner-history-status">Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger id="scanner-history-status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All statuses</SelectItem>
                  {SCANNER_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s.replaceAll("_", " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="scanner-history-decision">Decision</Label>
              <Select value={decision} onValueChange={setDecision}>
                <SelectTrigger id="scanner-history-decision" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All decisions</SelectItem>
                  {DECISIONS.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d.replaceAll("_", " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="scanner-history-symbol">Symbol</Label>
              <Select value={symbol} onValueChange={setSymbol}>
                <SelectTrigger id="scanner-history-symbol" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All symbols</SelectItem>
                  {symbols.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="scanner-history-score">Minimum score</Label>
              <Input
                id="scanner-history-score"
                type="number"
                min={0}
                max={100}
                value={minScore}
                onChange={(e) => setMinScore(e.target.value)}
                placeholder="0"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card data-testid="scanner-history-results">
        <CardHeader>
          <CardTitle className="text-base">Results ({filtered.length})</CardTitle>
        </CardHeader>
        <CardContent className="px-0">
          <ScannerCandidateTable
            candidates={filtered}
            emptyMessage="No candidates match these filters."
          />
        </CardContent>
      </Card>
    </div>
  );
}
