import { Gauge } from "lucide-react";

import type { CopilotUsageDTO } from "@/lib/ai-copilot/contracts";
import { cn } from "@/lib/utils";

export function CopilotUsageMeter({ usage }: { usage: CopilotUsageDTO }) {
  const remaining = Math.max(0, usage.messageLimit - usage.messagesToday);
  const pct =
    usage.messageLimit > 0 ? Math.min(100, (usage.messagesToday / usage.messageLimit) * 100) : 0;
  return (
    <div
      className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2.5"
      data-testid="copilot-usage"
    >
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Gauge className="size-3.5" aria-hidden="true" />
          Daily messages
        </span>
        <span className="tabular-nums">
          {remaining}/{usage.messageLimit} left
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", pct > 85 ? "bg-destructive" : "bg-primary")}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-[10px] text-muted-foreground tabular-nums">
        {usage.tokensToday.toLocaleString()} tokens · est. ${usage.estimatedCostUsd.toFixed(4)}{" "}
        today
      </p>
      <p className="text-[10px] text-muted-foreground">
        {usage.provider
          ? `Provider: ${usage.provider}${usage.model ? ` · ${usage.model}` : ""}`
          : "Provider: unavailable — deterministic fallback"}
      </p>
    </div>
  );
}
