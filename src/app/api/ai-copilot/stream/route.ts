import { copilotSendMessageSchema } from "@/lib/ai-copilot/validation";
import { redactSecrets } from "@/lib/ai-copilot/security";
import { rateLimitCopilotMessage } from "@/lib/rate-limit";
import { requireUser } from "@/server/lib/require-user";
import { getCopilotSettings } from "@/server/lib/ai-copilot/settings";
import { runCopilotTurn } from "@/server/lib/ai-copilot/run";

/** NDJSON token stream for the Copilot workspace. Never returns provider keys. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function jsonError(message: string, status: number): Response {
  return Response.json({ error: redactSecrets(message) }, { status });
}

export async function POST(request: Request): Promise<Response> {
  const { userId } = await requireUser();

  const raw = await request.json().catch(() => null);
  const parsed = copilotSendMessageSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonError(parsed.error.issues[0]?.message ?? "Invalid Copilot request.", 400);
  }

  const settings = await getCopilotSettings(userId);
  if (!settings.enabled) {
    return jsonError("Enable the AI Forex Copilot in settings first.", 403);
  }

  const burst = await rateLimitCopilotMessage(userId);
  if (!burst.success) {
    return jsonError("Too many Copilot messages. Try again shortly.", 429);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      const close = () => {
        if (closed) return;
        closed = true;
        controller.close();
      };

      try {
        await runCopilotTurn({
          userId,
          request: parsed.data,
          signal: request.signal,
          onEvent: send,
        });
        send({ type: "done" });
      } catch (error) {
        if (request.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
          close();
          return;
        }
        send({
          type: "error",
          message: redactSecrets(
            error instanceof Error ? error.message : "The Copilot request failed.",
          ).slice(0, 200),
        });
        send({ type: "done" });
      } finally {
        close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
