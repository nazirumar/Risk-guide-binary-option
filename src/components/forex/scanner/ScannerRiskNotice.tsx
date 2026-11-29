import { AlertTriangle } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Phase 17 — scanner-specific risk notice.
 *
 * The app shell already renders the general RiskDisclaimer in its footer, but
 * the scanner needs the stronger, feature-specific wording on every scanner
 * page. Rendered once by the scanner layout so it is visible everywhere in
 * the section (dashboard, watchlists, detail, settings, history, analytics).
 */
export const SCANNER_RISK_DISCLAIMER =
  "Decision-support research only. No trade execution. Scanner scores are not probabilities or guarantees. Stale/missing data is never presented as live. Risk checks apply when a trade is placed.";

export function ScannerRiskNotice({
  className,
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      role="note"
      data-testid="scanner-risk-disclaimer"
      className={cn(
        "rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200",
        compact ? "p-2.5 text-xs" : "p-3 text-xs sm:text-sm",
        className,
      )}
    >
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          <strong className="font-semibold">Scanner risk disclaimer.</strong>{" "}
          {SCANNER_RISK_DISCLAIMER}
        </span>
      </p>
    </div>
  );
}
