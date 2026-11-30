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
            <div key={action.id} className="flex flex-col gap-0.5">
              <button
                type="button"
                disabled={disabled || blocked}
                title={
                  blocked ? "Enable screenshot analysis and upload a chart first." : action.prompt
                }
                onClick={() => onAction(action.prompt, action.task)}
                className="min-h-9 rounded-md border border-border px-3 text-left text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground disabled:opacity-50"
                data-testid={`copilot-quick-${action.id}`}
              >
                {action.label}
              </button>
              {blocked && (
                <span className="px-1 text-[10px] leading-tight text-muted-foreground">
                  Upload a chart first
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
