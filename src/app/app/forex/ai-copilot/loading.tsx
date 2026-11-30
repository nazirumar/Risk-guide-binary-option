import { Skeleton } from "@/components/ui/skeleton";

export default function CopilotLoading() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading AI Copilot">
      <span className="sr-only">Loading AI Copilot workspace…</span>
      <Skeleton className="h-12 w-full" />
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)_300px]">
        <Skeleton className="h-[620px] w-full" />
        <Skeleton className="h-[620px] w-full" />
        <Skeleton className="h-[620px] w-full" />
      </div>
    </div>
  );
}
