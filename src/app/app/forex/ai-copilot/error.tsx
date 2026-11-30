"use client";

import { AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/button";

export default function CopilotError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="rounded-md border border-destructive/40 bg-destructive/10 p-4" role="alert">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <AlertTriangle className="size-4" aria-hidden="true" />
        The Copilot workspace could not load.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {error.message || "An unexpected error occurred."}{" "}
        {error.digest ? `Reference: ${error.digest}` : ""}
      </p>
      <Button className="mt-3" size="sm" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
