import Link from "next/link";
import { notFound } from "next/navigation";

import { CopilotWorkspace } from "@/components/forex/ai-copilot/CopilotWorkspace";
import { copilotContextSchema } from "@/lib/ai-copilot/validation";
import { requireUser } from "@/server/lib/require-user";
import { listCopilotConversations, listCopilotMemories } from "@/server/lib/ai-copilot/persistence";
import { getCopilotSettings } from "@/server/lib/ai-copilot/settings";
import { getCopilotUsage } from "@/server/lib/ai-copilot/usage";
import { getScannerCandidate } from "@/server/lib/scanner/read";

export const dynamic = "force-dynamic";

export default async function CopilotCandidatePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { userId } = await requireUser();
  const candidate = await getScannerCandidate(userId, id);
  if (!candidate) notFound();

  const [settings, usage, conversations, memories] = await Promise.all([
    getCopilotSettings(userId),
    getCopilotUsage(userId),
    listCopilotConversations(userId),
    listCopilotMemories(userId),
  ]);

  const parsedContext = copilotContextSchema.safeParse({
    instrument: candidate.symbol ?? undefined,
    candidateId: id,
  });

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <Link href="/app/forex/ai-copilot" className="action-link">
          ← Workspace
        </Link>
        <div className="w-full sm:w-auto">
          <h1 className="text-2xl font-bold tracking-tight">Candidate review</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Investigate owned scanner candidate {candidate.symbol} using stored evidence only.
          </p>
        </div>
      </header>

      <CopilotWorkspace
        initialSettings={settings}
        initialUsage={usage}
        initialConversations={conversations}
        initialContext={parsedContext.success ? parsedContext.data : undefined}
        memories={memories}
        candidateId={id}
      />
    </div>
  );
}
