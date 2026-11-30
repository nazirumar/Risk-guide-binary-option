import { ScannerNavTabs } from "@/components/forex/scanner/ScannerNavTabs";

/**
 * Phase 17 — Forex Market Scanner section layout.
 *
 * The scanner-specific risk notice is rendered on each page (not here) so it
 * appears directly alongside the data the user is reading. This layout only
 * provides section navigation and a short scope label.
 */
export default function ScannerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <ScannerNavTabs />
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          Research only — no trade execution
        </p>
      </div>
      {children}
    </div>
  );
}
