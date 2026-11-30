"use client";

import { Sparkles } from "lucide-react";

import { QUICK_ACTIONS } from "@/lib/ai-copilot/constants";
import type { CopilotTask } from "@/lib/ai-copilot/contracts";

export function CopilotQuickActions({
  onAction,
  disabled,
  screenshotEnabled,
  hasScreenshot,
}: {
  onAction: (prompt: string, task: CopilotTask) => void;
  disabled: boolean;
  screenshotEnabled: boolean;
  hasScreenshot: boolean;
}) {
  return (
    <div
      className="space-y-2 rounded-md border border-border p-2.5"
      data-testid="copilot-quick-actions"
    >
      <p className="flex items-center gap-1.5 text-xs font-medium">
        <Sparkles className="size-3.5" aria-hidden="true" />
        Quick actions
      </p>
      <div className="flex flex-wrap gap-1.5">
        {QUICK_ACTIONS.map((action) => {
          const needsScreenshot = action.task === "SCREENSHOT_ANALYSIS";
          const blocked = needsScreenshot && (!screenshotEnabled || !hasScreenshot);
          return (
            <button
              key={action.id}
              type="button"
              disabled={disabled || blocked}
              title={
                blocked ? "Enable screenshot analysis and upload a chart first." : action.prompt
              }
              onClick={() => onAction(action.prompt, action.task)}
              className="rounded-md border border-border px-2 py-1 text-left text-[10px] text-muted-foreground hover:border-primary/50 hover:text-foreground disabled:opacity-50"
              data-testid={`copilot-quick-${action.id}`}
            >
              {action.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
