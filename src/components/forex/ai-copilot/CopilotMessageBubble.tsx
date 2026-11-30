"use client";

import { Bot, User } from "lucide-react";

import type { CopilotMessageDTO } from "@/lib/ai-copilot/contracts";
import { assessmentLabel } from "@/lib/ai-copilot/assessment";
import { parseSetupAssessment } from "@/lib/ai-copilot/validation";
import { CopilotEvidenceCard } from "./CopilotEvidenceCard";
import { cn } from "@/lib/utils";

export function CopilotMessageBubble({
  message,
  pending = false,
}: {
  message: CopilotMessageDTO;
  pending?: boolean;
}) {
  const isAssistant = message.role === "assistant";
  const analysis = message.analysis;
  return (
    <div
      className={cn(
        "rounded-lg border p-3 text-sm whitespace-pre-line",
        isAssistant ? "mr-6 border-border bg-background" : "ml-6 border-primary/30 bg-primary/10",
        pending && "opacity-80",
      )}
      data-testid={`copilot-message-${message.role}`}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-wide text-muted-foreground">
        {isAssistant ? (
          <>
            <Bot className="size-3.5" aria-hidden="true" />
            Copilot{" "}
            {message.source === "fallback" ? "· rule-based" : message.source === "ai" ? "· AI" : ""}
            {message.mode && <span>· {message.mode}</span>}
            {analysis?.assessment && (
              <span className="rounded border border-primary/40 px-1.5 py-0.5 normal-case tracking-normal">
                {assessmentLabel(parseSetupAssessment(analysis.assessment))}
              </span>
            )}
          </>
        ) : (
          <>
            <User className="size-3.5" aria-hidden="true" />
            You
          </>
        )}
      </div>

      <div aria-live={isAssistant ? "polite" : undefined}>{message.content}</div>

      {isAssistant && pending && (
        <p className="mt-2 text-[11px] text-muted-foreground">Generating…</p>
      )}

      {isAssistant && analysis && analysis.evidence.length > 0 && (
        <details className="mt-3">
          <summary className="flex min-h-9 cursor-pointer items-center text-xs font-medium text-muted-foreground hover:text-foreground">
            Evidence ({analysis.evidence.length}) · statuses
          </summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {analysis.evidence.slice(0, 12).map((item) => (
              <CopilotEvidenceCard key={item.id} evidence={item} />
            ))}
          </div>
        </details>
      )}

      {isAssistant && message.sharedContext != null && (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="flex min-h-9 cursor-pointer items-center gap-1 font-medium hover:text-foreground">
            What data was shared
          </summary>
          <pre className="mt-1 max-h-44 overflow-auto rounded bg-muted/40 p-2 font-mono text-[10px] whitespace-pre-wrap">
            {JSON.stringify(message.sharedContext, null, 2)}
          </pre>
        </details>
      )}
    </div>
  );
}
