"use client";

/**
 * Phase 17 — section navigation for the Forex Market Scanner.
 *
 * Uses shadcn Tabs purely as a navigation control: each tab is a real link so
 * it can be opened in a new tab or copied. The active tab is derived from the
 * current pathname so direct links and refreshes stay in sync.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const BASE = "/app/forex/scanner";

const TABS = [
  { value: "overview", label: "Overview", href: BASE },
  { value: "watchlists", label: "Watchlists", href: `${BASE}/watchlists` },
  { value: "history", label: "Candidate history", href: `${BASE}/history` },
  { value: "analytics", label: "Analytics", href: `${BASE}/analytics` },
  { value: "settings", label: "Settings", href: `${BASE}/settings` },
] as const;

export function ScannerNavTabs() {
  const pathname = usePathname();

  const active =
    TABS.slice()
      .reverse()
      .find((tab) => (tab.href === BASE ? pathname === BASE : pathname.startsWith(tab.href)))
      ?.value ?? "overview";

  return (
    <Tabs value={active} data-testid="scanner-nav">
      <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 sm:w-fit sm:justify-center">
        {TABS.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} asChild>
            <Link href={tab.href} className="min-h-9 px-3 text-xs sm:text-sm">
              {tab.label}
            </Link>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
