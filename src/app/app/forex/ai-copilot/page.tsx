import { CopilotWorkspace } from "@/components/forex/ai-copilot/CopilotWorkspace";
import { requireUser } from "@/server/lib/require-user";
import {
  getCopilotConversation,
  listCopilotConversations,
  listCopilotMemories,
} from "@/server/lib/ai-copilot/persistence";
import { getCopilotSettings } from "@/server/lib/ai-copilot/settings";
import { getCopilotUsage } from "@/server/lib/ai-copilot/usage";
import { copilotContextSchema } from "@/lib/ai-copilot/validation";

export const dynamic = "force-dynamic";

export default async function CopilotPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { userId } = await requireUser();
  const raw = await searchParams;
  const conversationId = typeof raw.conversation === "string" ? raw.conversation : null;
  const candidateId = typeof raw.candidate === "string" ? raw.candidate : null;

  const [settings, usage, conversations, memories, conversation] = await Promise.all([
    getCopilotSettings(userId),
    getCopilotUsage(userId),
    listCopilotConversations(userId),
    listCopilotMemories(userId),
    conversationId ? getCopilotConversation(userId, conversationId) : Promise.resolve(null),
  ]);

  const parsedContext = copilotContextSchema.safeParse({
    instrument: typeof raw.instrument === "string" ? raw.instrument : undefined,
    candidateId: candidateId ?? undefined,
  });

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">AI Forex Copilot</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Grounded market, setup, scanner, risk, news, strategy and journal analysis from your own
            RiskGuard data.
          </p>
        </div>
      </header>

      <CopilotWorkspace
        initialSettings={settings}
        initialUsage={usage}
        initialConversations={conversations}
        initialConversation={conversation}
        initialContext={parsedContext.success ? parsedContext.data : undefined}
        memories={memories}
        candidateId={candidateId}
      />
    </div>
  );
}
