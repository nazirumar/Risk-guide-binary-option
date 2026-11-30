import { Suspense } from "react";

import { CopilotNavTabs } from "@/components/forex/ai-copilot/CopilotNavTabs";

/** Phase 18M — protected AI Forex Copilot section. */
export default function CopilotLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          Evidence-grounded research — no trade execution
        </p>
        <Suspense fallback={null}>
          <CopilotNavTabs />
        </Suspense>
      </div>
      {children}
    </div>
  );
}
