"use client";

import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { COPILOT_DISCLAIMER } from "@/lib/ai-copilot/constants";
import type { CopilotSettingsDTO } from "@/lib/ai-copilot/contracts";
import { FOREX_TIMEFRAMES, METHODOLOGY_PROFILES } from "@/lib/ai-copilot/constants";
import {
  addCopilotMemoryAction,
  clearCopilotMemoriesAction,
  updateCopilotSettingsAction,
} from "@/server/actions/ai-copilot";

function Toggle({
  label,
  description,
  checked,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2.5 text-xs">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-3.5 accent-primary"
        data-testid={testId}
      />
      <span>
        <span className="block font-medium text-foreground">{label}</span>
        <span className="mt-0.5 block text-[11px] text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

export function CopilotSettingsPanel({
  settings,
  memories,
  onSaved,
  onMemoryChanged,
}: {
  settings: CopilotSettingsDTO;
  memories: { id: string; fact: string }[];
  onSaved: (next: CopilotSettingsDTO) => void;
  onMemoryChanged?: () => void;
}) {
  const [draft, setDraft] = useState(settings);
  const [memoryFact, setMemoryFact] = useState("");
  const [busy, startTransition] = useTransition();

  useEffect(() => setDraft(settings), [settings]);

  function save() {
    startTransition(async () => {
      const res = await updateCopilotSettingsAction(draft);
      if (!res.ok || !res.data) {
        toast({
          title: "Could not save settings",
          description: res.message,
          variant: "destructive",
        });
        return;
      }
      onSaved(res.data);
      toast({ title: "Settings saved" });
    });
  }

  function toggleTimeframe(value: string) {
    const next = draft.defaultTimeframes.includes(value)
      ? draft.defaultTimeframes.filter((item) => item !== value)
      : [...draft.defaultTimeframes, value];
    if (next.length > 0 && next.length <= 5) setDraft({ ...draft, defaultTimeframes: next });
  }

  function toggleMethodology(value: (typeof METHODOLOGY_PROFILES)[number]["id"]) {
    const next = draft.methodology.includes(value)
      ? draft.methodology.filter((item) => item !== value)
      : [...draft.methodology, value];
    if (next.length > 0) setDraft({ ...draft, methodology: next });
  }

  return (
    <div className="space-y-4" data-testid="copilot-settings-panel">
      <div className="space-y-2">
        <Toggle
          label="Enable AI Forex Copilot"
          description="Allows the workspace to prepare answers from your own RiskGuard data."
          checked={draft.enabled}
          onChange={(enabled) => setDraft({ ...draft, enabled })}
          testId="copilot-setting-enabled"
        />
        <Toggle
          label="Allow provider analysis"
          description={
            settings.provider
              ? `Sends the bounded context shown in “What data was shared” to ${settings.provider}. No email, name, or unrelated data.`
              : "No provider is configured; answers always use the deterministic fallback."
          }
          checked={draft.dataSharingConsent}
          disabled={!settings.provider}
          onChange={(dataSharingConsent) => setDraft({ ...draft, dataSharingConsent })}
          testId="copilot-setting-consent"
        />
        <Toggle
          label="Chart screenshot analysis"
          description="Allows authenticated image uploads when a vision-capable provider is configured."
          checked={draft.screenshotAnalysis}
          onChange={(screenshotAnalysis) => setDraft({ ...draft, screenshotAnalysis })}
          testId="copilot-setting-screenshots"
        />
        <Toggle
          label="Journal coaching"
          description="Uses your own recorded trades for performance reflections. No trade advice."
          checked={draft.tradingCoach}
          onChange={(tradingCoach) => setDraft({ ...draft, tradingCoach })}
          testId="copilot-setting-coach"
        />
        <Toggle
          label="Include conversation history"
          description="Includes a bounded recent exchange to keep follow-up questions coherent."
          checked={draft.conversationHistory}
          onChange={(conversationHistory) => setDraft({ ...draft, conversationHistory })}
          testId="copilot-setting-history"
        />
        <Toggle
          label="Enable memory"
          description="Stores only short facts you add yourself. Off by default; clearable at any time."
          checked={draft.memoryEnabled}
          onChange={(memoryEnabled) => setDraft({ ...draft, memoryEnabled })}
          testId="copilot-setting-memory"
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs">
          <span className="font-medium">Default instrument</span>
          <Input
            value={draft.defaultInstrument}
            maxLength={24}
            onChange={(event) =>
              setDraft({ ...draft, defaultInstrument: event.target.value.toUpperCase() })
            }
            data-testid="copilot-setting-instrument"
          />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium">Response detail</span>
          <select
            value={draft.responseLength}
            onChange={(event) =>
              setDraft({
                ...draft,
                responseLength: event.target.value as CopilotSettingsDTO["responseLength"],
              })
            }
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="SHORT">Short</option>
            <option value="MEDIUM">Medium</option>
            <option value="LONG">Long</option>
          </select>
        </label>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium">Analysis timeframes (up to 5)</p>
        <div className="flex flex-wrap gap-1.5">
          {FOREX_TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              aria-pressed={draft.defaultTimeframes.includes(tf)}
              onClick={() => toggleTimeframe(tf)}
              className={`rounded border px-2 py-1 text-[11px] ${
                draft.defaultTimeframes.includes(tf)
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-border text-muted-foreground"
              }`}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium">Methodology labels</p>
        <div className="flex flex-wrap gap-1.5">
          {METHODOLOGY_PROFILES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={draft.methodology.includes(item.id)}
              onClick={() => toggleMethodology(item.id)}
              className={`rounded border px-2 py-1 text-[11px] ${
                draft.methodology.includes(item.id)
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-border text-muted-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2 rounded-md border border-border p-2.5">
        <p className="text-xs font-medium">Memory</p>
        {memories.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">No saved memory items.</p>
        ) : (
          <ul className="space-y-1 text-[11px]">
            {memories.map((item) => (
              <li key={item.id} className="rounded bg-muted/30 px-2 py-1">
                {item.fact}
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2">
          <Input
            value={memoryFact}
            maxLength={240}
            placeholder="e.g. I prefer D1 then H4 context"
            onChange={(event) => setMemoryFact(event.target.value)}
            data-testid="copilot-memory-input"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !settings.memoryEnabled || memoryFact.trim().length < 3}
            onClick={() =>
              startTransition(async () => {
                const res = await addCopilotMemoryAction(memoryFact);
                if (!res.ok)
                  toast({
                    title: "Could not save memory",
                    description: res.message,
                    variant: "destructive",
                  });
                else {
                  setMemoryFact("");
                  toast({ title: "Memory saved" });
                  onMemoryChanged?.();
                }
              })
            }
          >
            Add
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy || memories.length === 0}
            onClick={() =>
              startTransition(async () => {
                const res = await clearCopilotMemoriesAction();
                if (!res.ok) {
                  toast({
                    title: "Could not clear memory",
                    description: res.message,
                    variant: "destructive",
                  });
                  return;
                }
                toast({ title: "Memory cleared" });
                onMemoryChanged?.();
              })
            }
          >
            Clear
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-md text-[10px] text-muted-foreground">{COPILOT_DISCLAIMER}</p>
        <Button type="button" onClick={save} disabled={busy} data-testid="copilot-settings-save">
          {busy ? "Saving…" : "Save settings"}
        </Button>
      </div>
    </div>
  );
}
