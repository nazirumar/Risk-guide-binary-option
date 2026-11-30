"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const BASE = "/app/forex/ai-copilot";

const TABS = [
  { value: "workspace", label: "Workspace", href: BASE },
  { value: "candidate", label: "Candidate review", href: `${BASE}/candidate` },
] as const;

function safeDecode(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const decoded = decodeURIComponent(value);
    return decoded.length > 0 && decoded.length <= 64 ? decoded : null;
  } catch {
    return null;
  }
}

/** Section navigation. Candidate review appears only when an owned id is known. */
export function CopilotNavTabs({ candidateId }: { candidateId?: string | null }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const onCandidateRoute = pathname.includes("/candidate/");
  const active = onCandidateRoute ? "candidate" : "workspace";
  const pathId = onCandidateRoute
    ? safeDecode(pathname.split("/candidate/")[1]?.split("/")[0])
    : null;
  const resolvedCandidateId =
    safeDecode(candidateId) ?? pathId ?? safeDecode(searchParams.get("candidate"));
  const tabs = resolvedCandidateId
    ? TABS.map((tab) =>
        tab.value === "candidate"
          ? { ...tab, href: `${BASE}/candidate/${encodeURIComponent(resolvedCandidateId)}` }
          : tab,
      )
    : [TABS[0]];

  return (
    <Tabs
      value={active}
      onValueChange={(value) => {
        const tab = tabs.find((item) => item.value === value);
        if (tab) router.push(tab.href);
      }}
      data-testid="copilot-nav"
    >
      <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 sm:w-fit">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} className="text-xs sm:text-sm">
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
