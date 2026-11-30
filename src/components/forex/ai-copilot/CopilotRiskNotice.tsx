import { AlertTriangle } from "lucide-react";

import { cn } from "@/lib/utils";

export const COPILOT_RISK_DISCLAIMER =
  "AI Forex Copilot is decision-support research only. It does not place trades, guarantee outcomes, or provide financial advice. Deterministic risk checks remain authoritative and stale/missing data is labelled rather than presented as live.";

export function CopilotRiskNotice({ compact = false }: { compact?: boolean }) {
  return (
    <div
      role="note"
      data-testid="copilot-risk-disclaimer"
      className={cn(
        "rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200",
        compact ? "p-2.5 text-xs" : "p-3 text-xs sm:text-sm",
      )}
    >
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          <strong className="font-semibold">Copilot risk disclaimer.</strong>{" "}
          {COPILOT_RISK_DISCLAIMER}
        </span>
      </p>
    </div>
  );
}
