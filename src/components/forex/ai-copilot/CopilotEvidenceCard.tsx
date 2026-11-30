import { ExternalLink } from "lucide-react";

import type { AIEvidence, EvidenceStatus } from "@/lib/ai-copilot/contracts";
import { cn } from "@/lib/utils";

const STATUS_CLASSES: Record<EvidenceStatus, string> = {
  FACT: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  INTERPRETATION: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  HYPOTHESIS: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  UNKNOWN: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
};

export function CopilotEvidenceCard({ evidence }: { evidence: AIEvidence }) {
  const meta = [
    evidence.instrument,
    evidence.timeframe,
    evidence.provider,
    evidence.freshness,
    evidence.timestamp,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className="rounded-md border border-border bg-muted/20 p-2.5 text-xs"
      data-testid="copilot-evidence-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span
          className={cn(
            "rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide",
            STATUS_CLASSES[evidence.status],
          )}
        >
          {evidence.status}
        </span>
        {evidence.href && (
          <a
            href={evidence.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-xs text-primary underline-offset-4 hover:bg-accent hover:underline"
          >
            Source <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        )}
      </div>
      <p className="mt-1.5 font-medium text-foreground">{evidence.kind}</p>
      {evidence.value && (
        <p className="mt-0.5 font-mono text-[11px] text-foreground/90">{evidence.value}</p>
      )}
      {meta && <p className="mt-0.5 text-[10px] text-muted-foreground">{meta}</p>}
      <p className="mt-1 text-[11px] text-muted-foreground">{evidence.explanation}</p>
    </div>
  );
}
