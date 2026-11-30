"use client";

import { useRef } from "react";
import { Bot, Plus, Settings2, ShieldCheck, UploadCloud } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { COPILOT_ALLOWED_IMAGE_TYPES, COPILOT_MAX_UPLOAD_BYTES } from "@/lib/ai-copilot/constants";
import type {
  CopilotContextSelection,
  CopilotConversationDTO,
  CopilotSettingsDTO,
  CopilotTask,
  CopilotUsageDTO,
} from "@/lib/ai-copilot/contracts";
import { FOREX_TIMEFRAMES, METHODOLOGY_PROFILES } from "@/lib/ai-copilot/constants";
import { CopilotUsageMeter } from "./CopilotUsageMeter";
import { CopilotQuickActions } from "./CopilotQuickActions";

export function CopilotContextSidebar({
  context,
  onContextChange,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  usage,
  settings,
  onOpenSettings,
  onQuickAction,
  onUpload,
  uploadInfo,
  uploading,
  hasScreenshot,
  busy,
}: {
  context: CopilotContextSelection;
  onContextChange: (next: CopilotContextSelection) => void;
  conversations: CopilotConversationDTO[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  usage: CopilotUsageDTO | null;
  settings: CopilotSettingsDTO;
  onOpenSettings: () => void;
  onQuickAction: (prompt: string, task: CopilotTask) => void;
  onUpload: (file: File) => void;
  uploadInfo: string | null;
  uploading: boolean;
  hasScreenshot: boolean;
  busy: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  function toggleTimeframe(value: string) {
    const current = context.timeframes ?? [];
    const next = current.includes(value)
      ? current.filter((tf) => tf !== value)
      : [...current, value];
    onContextChange({ ...context, timeframes: next.slice(0, 5), timeframe: next[0] ?? null });
  }

  return (
    <aside className="space-y-3" data-testid="copilot-context-sidebar">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <Bot className="size-4" aria-hidden="true" />
          Context
        </div>
        <Button variant="ghost" size="sm" onClick={onOpenSettings} disabled={busy}>
          <Settings2 className="size-3.5 mr-1" aria-hidden="true" />
          Settings
        </Button>
      </div>

      {usage && <CopilotUsageMeter usage={usage} />}

      <div className="space-y-2 rounded-md border border-border p-2.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium">Conversations</p>
          <Button variant="outline" size="sm" onClick={onNewConversation} disabled={busy}>
            <Plus className="size-3.5 mr-1" aria-hidden="true" />
            New
          </Button>
        </div>
        <div className="max-h-32 space-y-1 overflow-y-auto">
          {conversations.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">No previous analyses.</p>
          ) : (
            conversations.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectConversation(item.id)}
                disabled={busy}
                className={`block w-full truncate rounded px-2 py-1.5 text-left text-[11px] ${
                  item.id === activeConversationId
                    ? "bg-primary/15 text-foreground"
                    : "text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                }`}
                data-testid={`copilot-conversation-${item.id}`}
              >
                {item.title} <span className="opacity-60">({item.messageCount})</span>
              </button>
            ))
          )}
        </div>
      </div>

      <div className="space-y-2 rounded-md border border-border p-2.5">
        <p className="text-xs font-medium">Analysis scope</p>
        <label className="block space-y-1 text-[11px] text-muted-foreground">
          Instrument
          <Input
            value={context.instrument ?? ""}
            placeholder={settings.defaultInstrument}
            maxLength={24}
            onChange={(event) =>
              onContextChange({ ...context, instrument: event.target.value.toUpperCase() || null })
            }
            data-testid="copilot-context-instrument"
          />
        </label>
        <p className="text-[11px] text-muted-foreground">Timeframes</p>
        <div className="flex flex-wrap gap-1">
          {FOREX_TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              aria-pressed={(context.timeframes ?? []).includes(tf)}
              onClick={() => toggleTimeframe(tf)}
              className={`rounded border px-1.5 py-0.5 text-[10px] ${
                (context.timeframes ?? []).includes(tf)
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-border text-muted-foreground"
              }`}
            >
              {tf}
            </button>
          ))}
        </div>
        <label className="block space-y-1 text-[11px] text-muted-foreground">
          Scanner candidate ID
          <Input
            value={context.candidateId ?? ""}
            placeholder="optional"
            maxLength={64}
            onChange={(event) =>
              onContextChange({ ...context, candidateId: event.target.value || null })
            }
            data-testid="copilot-context-candidate"
          />
        </label>
        <label className="block space-y-1 text-[11px] text-muted-foreground">
          Account ID for risk overview
          <Input
            value={context.accountId ?? ""}
            placeholder="optional"
            maxLength={64}
            onChange={(event) =>
              onContextChange({ ...context, accountId: event.target.value || null })
            }
            data-testid="copilot-context-account"
          />
        </label>
        <label className="block space-y-1 text-[11px] text-muted-foreground">
          Setup notes (explicit values only)
          <Textarea
            value={context.notes ?? ""}
            rows={3}
            maxLength={500}
            placeholder="Example: LONG EURUSD entry 1.0842 SL 1.0820 0.10 lots"
            onChange={(event) => onContextChange({ ...context, notes: event.target.value || null })}
            data-testid="copilot-context-notes"
          />
        </label>
        <div className="flex flex-wrap gap-1">
          {METHODOLOGY_PROFILES.map((item) => {
            const active = (context.methodology ?? []).includes(item.id);
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onContextChange({
                    ...context,
                    methodology: active
                      ? (context.methodology ?? []).filter((m) => m !== item.id)
                      : [...(context.methodology ?? []), item.id],
                  })
                }
                className={`rounded border px-1.5 py-0.5 text-[10px] ${
                  active
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border text-muted-foreground"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <CopilotQuickActions
        onAction={onQuickAction}
        disabled={busy || !settings.enabled}
        screenshotEnabled={settings.enabled && settings.screenshotAnalysis}
        hasScreenshot={hasScreenshot}
      />

      {settings.enabled && settings.screenshotAnalysis && (
        <div className="space-y-2 rounded-md border border-border p-2.5">
          <p className="text-xs font-medium">Chart screenshot</p>
          <input
            ref={fileRef}
            type="file"
            accept={COPILOT_ALLOWED_IMAGE_TYPES.join(",")}
            className="hidden"
            data-testid="copilot-file-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onUpload(file);
              event.target.value = "";
            }}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => fileRef.current?.click()}
            disabled={busy || uploading}
          >
            <UploadCloud className="size-3.5 mr-1" aria-hidden="true" />
            {uploading ? "Uploading…" : "Upload chart"}
          </Button>
          <p className="text-[10px] text-muted-foreground">
            PNG/JPEG/WebP up to {Math.round(COPILOT_MAX_UPLOAD_BYTES / 1024 / 1024)} MB. Stored
            privately and served only to you.
          </p>
          {uploadInfo && <p className="text-[10px] text-info">{uploadInfo}</p>}
        </div>
      )}

      <p className="flex items-start gap-1.5 rounded-md border border-border bg-muted/20 p-2 text-[10px] text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        Only the context shown here and in “What data was shared” is used. Email, name and other
        users&apos; data are never sent.
      </p>
    </aside>
  );
}
