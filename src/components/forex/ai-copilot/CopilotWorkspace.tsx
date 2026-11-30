"use client";

import { useRef, useState } from "react";
import { Bot, Loader2, MessageCircle, RefreshCw, Square, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import {
  COPILOT_ALLOWED_IMAGE_TYPES,
  COPILOT_MAX_MESSAGE_CHARS,
  COPILOT_MAX_UPLOAD_BYTES,
  COPILOT_MODES,
  COPILOT_TASKS,
} from "@/lib/ai-copilot/constants";
import type {
  AnalysisSnapshot,
  CopilotContextSelection,
  CopilotConversationDTO,
  CopilotConversationDetailDTO,
  CopilotMessageDTO,
  CopilotSettingsDTO,
  CopilotStreamEvent,
  CopilotUsageDTO,
} from "@/lib/ai-copilot/contracts";
import type { CopilotTask, CopilotMode } from "@/lib/ai-copilot/contracts";
import {
  createCopilotConversationAction,
  getCopilotConversationAction,
  getCopilotWorkspaceAction,
  sendCopilotMessageAction,
  uploadCopilotScreenshotAction,
} from "@/server/actions/ai-copilot";
import { CopilotContextSidebar } from "./CopilotContextSidebar";
import { CopilotEvidenceCard } from "./CopilotEvidenceCard";
import { CopilotMessageBubble } from "./CopilotMessageBubble";
import { CopilotRiskNotice } from "./CopilotRiskNotice";
import { CopilotSettingsPanel } from "./CopilotSettingsPanel";
import { cn } from "@/lib/utils";

function localMessage(content: string, role: "user" | "assistant"): CopilotMessageDTO {
  return {
    id: `local-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    role,
    content,
    createdAt: new Date().toISOString(),
  };
}

type CopilotRequestPayload = {
  content: string;
  mode: CopilotMode;
  task: CopilotTask;
  context: CopilotContextSelection;
  conversationId: string | null;
  attachmentId: string | null;
};

/** Freeze the whole request so Retry cannot inherit a later context change. */
function snapshotRequest(payload: CopilotRequestPayload): CopilotRequestPayload {
  return JSON.parse(JSON.stringify(payload)) as CopilotRequestPayload;
}

export function CopilotWorkspace({
  initialSettings,
  initialUsage,
  initialConversations,
  initialConversation,
  initialContext,
  memories,
  candidateId,
}: {
  initialSettings: CopilotSettingsDTO;
  initialUsage: CopilotUsageDTO;
  initialConversations: CopilotConversationDTO[];
  initialConversation?: CopilotConversationDetailDTO | null;
  initialContext?: CopilotContextSelection;
  memories: { id: string; fact: string }[];
  candidateId?: string | null;
}) {
  const [settings, setSettings] = useState(initialSettings);
  const [usage, setUsage] = useState(initialUsage);
  const [conversations, setConversations] = useState(initialConversations);
  const [activeId, setActiveId] = useState<string | null>(initialConversation?.id ?? null);
  const [messages, setMessages] = useState<CopilotMessageDTO[]>(
    initialConversation?.messages ?? [],
  );
  const [context, setContext] = useState<CopilotContextSelection>({
    instrument: initialContext?.instrument ?? settings.defaultInstrument,
    timeframes: initialContext?.timeframes ?? settings.defaultTimeframes,
    timeframe: initialContext?.timeframe ?? settings.defaultTimeframes[0] ?? null,
    methodology: initialContext?.methodology ?? settings.methodology,
    candidateId: initialContext?.candidateId ?? candidateId ?? null,
    notes: initialContext?.notes ?? null,
  });
  const [mode, setMode] = useState<CopilotMode>("STANDARD");
  const [task, setTask] = useState<CopilotTask>("GENERAL");
  const [question, setQuestion] = useState("");
  const [lastRequest, setLastRequest] = useState<CopilotRequestPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [streaming, setStreaming] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [latestAnalysis, setLatestAnalysis] = useState<AnalysisSnapshot | null>(
    [...(initialConversation?.messages ?? [])].reverse().find((item) => item.analysis)?.analysis ??
      null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadInfo, setUploadInfo] = useState<string | null>(null);
  const [memoryItems, setMemoryItems] = useState(memories);
  const abortRef = useRef<AbortController | null>(null);

  function refreshWorkspace() {
    void getCopilotWorkspaceAction().then((res) => {
      if (!res.ok || !res.data) return;
      setSettings(res.data.settings);
      setUsage(res.data.usage);
      setConversations(res.data.conversations);
      setMemoryItems(res.data.memories);
    });
  }

  async function newConversation() {
    if (busy) return;
    const res = await createCopilotConversationAction("New analysis");
    if (!res.ok || !res.data) {
      toast({
        title: "Could not start analysis",
        description: res.message,
        variant: "destructive",
      });
      return;
    }
    setConversations((prev) => [res.data!, ...prev]);
    setActiveId(res.data.id);
    setMessages([]);
    setLatestAnalysis(null);
    setAttachmentId(null);
    setUploadInfo(null);
    setError(null);
  }

  async function selectConversation(id: string) {
    if (busy || id === activeId) return;
    setError(null);
    const res = await getCopilotConversationAction(id);
    if (!res.ok || !res.data) {
      setError(res.message);
      return;
    }
    setActiveId(id);
    setMessages(res.data.messages);
    setLatestAnalysis(
      [...res.data.messages].reverse().find((item) => item.analysis)?.analysis ?? null,
    );
    setAttachmentId(null);
    setUploadInfo(null);
  }

  async function upload(file: File) {
    if (!settings.enabled || !settings.screenshotAnalysis) {
      setError("Enable the Copilot and screenshot analysis in settings first.");
      return;
    }
    if (uploading || busy) return;
    if (
      !COPILOT_ALLOWED_IMAGE_TYPES.includes(
        file.type as (typeof COPILOT_ALLOWED_IMAGE_TYPES)[number],
      )
    ) {
      setError("Only PNG, JPEG and WebP screenshots are supported.");
      return;
    }
    if (file.size > COPILOT_MAX_UPLOAD_BYTES) {
      setError("Screenshot is too large (2 MB maximum).");
      return;
    }
    setError(null);
    setUploading(true);
    setUploadInfo("Uploading…");
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(new Error("Could not read the image."));
        reader.readAsDataURL(file);
      });
      const res = await uploadCopilotScreenshotAction({
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        base64,
      });
      if (!res.ok || !res.data) {
        setUploadInfo(null);
        setError(res.message);
        return;
      }
      setAttachmentId(res.data.id);
      setUploadInfo(`${res.data.fileName} ready (${Math.round(res.data.size / 1024)} KB)`);
    } catch (caught) {
      setUploadInfo(null);
      setError(caught instanceof Error ? caught.message : "Could not upload the screenshot.");
    } finally {
      setUploading(false);
    }
  }

  function applyStreamEvent(event: CopilotStreamEvent, onSaved: () => void) {
    if (event.type === "status") setStatus(event.message);
    else if (event.type === "tool")
      setStatus(`${event.name} ${event.ok ? "complete" : "unavailable"}`);
    else if (event.type === "delta") setStreaming((prev) => prev + event.text);
    else if (event.type === "analysis") {
      onSaved();
      setError(null);
      setMessages((prev) => [
        ...prev.filter((item) => !item.id.startsWith("local-")),
        event.userMessage,
        event.assistantMessage,
      ]);
      setActiveId(event.conversationId);
      setLatestAnalysis(event.analysis);
      setStreaming("");
      refreshWorkspace();
    } else if (event.type === "error") setError(event.message);
  }

  async function sendRequest(payload: CopilotRequestPayload) {
    const clean = payload.content.trim();
    if (!clean || busy) return;
    if (!settings.enabled) {
      setError("Enable the AI Forex Copilot in settings first.");
      return;
    }

    setTask(payload.task);
    setLastRequest(snapshotRequest(payload));
    setError(null);
    setStatus("Preparing first-party context…");
    setStreaming("");
    const optimistic = localMessage(clean, "user");
    setMessages((prev) => [...prev, optimistic]);
    setBusy(true);
    // Screenshots are bound to a single question; never reuse them silently.
    setAttachmentId(null);
    setUploadInfo(null);
    let savedTurn = false;
    const discardOptimistic = () =>
      setMessages((prev) => prev.filter((item) => item.id !== optimistic.id));

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch("/api/ai-copilot/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify(payload),
      });
      if (!response.ok || !response.body) {
        const failure = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(failure.error ?? `Copilot request failed (${response.status}).`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        try {
          applyStreamEvent(JSON.parse(line) as CopilotStreamEvent, () => {
            savedTurn = true;
          });
        } catch {
          // Ignore malformed keepalive lines.
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) handleLine(line);
      }
      handleLine(buffer);
      if (!savedTurn) throw new Error("The Copilot stream ended before an answer was saved.");
    } catch (caught) {
      if (controller.signal.aborted) {
        discardOptimistic();
        setStatus(null);
        setStreaming("");
        setError("Generation stopped. No answer was saved.");
      } else {
        const transportError =
          caught instanceof Error ? caught.message : "The Copilot request failed.";
        // Transport failures and premature EOF fall back to the non-streaming action.
        const fallback = await sendCopilotMessageAction(payload);
        if (fallback.ok && fallback.data) {
          savedTurn = true;
          setError(null);
          setMessages((prev) => [
            ...prev.filter((item) => !item.id.startsWith("local-")),
            fallback.data!.userMessage,
            fallback.data!.assistantMessage,
          ]);
          setActiveId(fallback.data.conversationId);
          setLatestAnalysis(fallback.data.analysis);
          setStreaming("");
          refreshWorkspace();
        } else {
          setError(fallback.message || transportError);
          discardOptimistic();
        }
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
      setStatus(null);
      if (!savedTurn) setStreaming("");
    }
  }

  function send(text: string, taskOverride?: CopilotTask) {
    const clean = text.trim();
    if (!clean || busy) return;
    const selectedTask = taskOverride ?? task;
    const payload: CopilotRequestPayload = {
      content: clean.slice(0, COPILOT_MAX_MESSAGE_CHARS),
      mode,
      task: selectedTask,
      context,
      conversationId: activeId,
      attachmentId: selectedTask === "SCREENSHOT_ANALYSIS" ? attachmentId : null,
    };
    setQuestion("");
    void sendRequest(payload);
  }

  const agents = latestAnalysis?.agentResults ?? [];
  const conflicts = agents.flatMap((agent) => agent.conflicts);
  const missing = agents.flatMap((agent) => agent.missingData);

  return (
    <div className="space-y-4" data-testid="copilot-workspace">
      <CopilotRiskNotice compact />

      {!settings.enabled && (
        <div
          className="rounded-md border border-primary/40 bg-primary/10 p-3 text-sm"
          data-testid="copilot-opt-in"
        >
          <p className="font-medium">Enable the Copilot to begin</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Nothing is sent to an AI provider unless you enable the workspace, configure a provider,
            and explicitly consent to sharing the bounded context. Deterministic first-party
            fallback remains available.
          </p>
          <Button className="mt-2 min-h-9" onClick={() => setSettingsOpen(true)}>
            Review data sharing
          </Button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(220px,280px)_minmax(0,1fr)_minmax(260px,320px)]">
        <div className="order-2 lg:order-none">
          <CopilotContextSidebar
            context={context}
            onContextChange={setContext}
            conversations={conversations}
            activeConversationId={activeId}
            onSelectConversation={selectConversation}
            onNewConversation={newConversation}
            usage={usage}
            settings={settings}
            onOpenSettings={() => setSettingsOpen((value) => !value)}
            onQuickAction={(prompt, quickTask) => send(prompt, quickTask)}
            onUpload={(file) => void upload(file)}
            uploadInfo={uploadInfo}
            uploading={uploading}
            hasScreenshot={Boolean(attachmentId)}
            busy={busy}
          />
        </div>

        <Card
          className="order-1 flex min-h-[min(620px,75dvh)] flex-col lg:order-none"
          data-testid="copilot-chat"
        >
          <CardHeader className="gap-2 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-1.5 text-base">
                <MessageCircle className="size-4" aria-hidden="true" />
                Copilot analysis
              </CardTitle>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={mode}
                  onChange={(event) => setMode(event.target.value as CopilotMode)}
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                  aria-label="Analysis depth"
                  data-testid="copilot-mode"
                >
                  {COPILOT_MODES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
                <select
                  value={task}
                  onChange={(event) => setTask(event.target.value as CopilotTask)}
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                  aria-label="Copilot task"
                  data-testid="copilot-task"
                >
                  {COPILOT_TASKS.map((item) => (
                    <option key={item} value={item}>
                      {item.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {status && (
              <p
                className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
                role="status"
              >
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                {status}
              </p>
            )}
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-3">
            <div
              className="h-[min(440px,45dvh)] min-h-[260px] space-y-3 overflow-y-auto rounded-md border border-border bg-muted/10 p-3"
              aria-live="polite"
              data-testid="copilot-messages"
            >
              {messages.length === 0 && !busy && (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <Bot className="size-7 text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-medium">Ask a grounded Forex research question</p>
                  <p className="max-w-sm text-xs text-muted-foreground">
                    Use a quick action or ask about structure, liquidity, news, risk, your strategy,
                    or your journal. The Copilot labels evidence and uncertainty.
                  </p>
                </div>
              )}
              {messages.map((message) => (
                <CopilotMessageBubble key={message.id} message={message} />
              ))}
              {busy && (
                <CopilotMessageBubble
                  pending
                  message={{
                    ...localMessage(streaming || "Working through the evidence…", "assistant"),
                    source: settings.provider ? "ai" : "fallback",
                    mode,
                  }}
                />
              )}
            </div>

            {error && (
              <div
                className="flex flex-wrap items-center gap-2"
                role="alert"
                data-testid="copilot-error"
              >
                <p className="text-xs text-destructive">{error}</p>
                {lastRequest && !busy && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void sendRequest(lastRequest)}
                    data-testid="copilot-retry"
                  >
                    <RefreshCw className="size-3.5 mr-1" aria-hidden="true" />
                    Retry
                  </Button>
                )}
              </div>
            )}

            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send(question);
              }}
              className="flex flex-col gap-2 sm:flex-row sm:items-end"
            >
              <Textarea
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="Ask about this market, setup, strategy, or journal…"
                rows={2}
                maxLength={COPILOT_MAX_MESSAGE_CHARS}
                disabled={busy}
                className="flex-1"
                data-testid="copilot-input"
              />
              <div className="flex gap-2">
                <Button
                  type="submit"
                  disabled={busy || question.trim().length === 0}
                  data-testid="copilot-send"
                >
                  {busy ? "Working…" : "Ask"}
                </Button>
                {busy && (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => abortRef.current?.abort()}
                    data-testid="copilot-stop"
                  >
                    <Square className="size-3.5 mr-1" aria-hidden="true" />
                    Stop
                  </Button>
                )}
              </div>
            </form>
            <p className="text-xs text-muted-foreground">
              Research only. No trade execution. Deterministic risk checks remain authoritative.
            </p>
          </CardContent>
        </Card>

        <div className="order-3 space-y-3 lg:order-none" data-testid="copilot-analysis-panel">
          {settingsOpen ? (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Copilot settings</CardTitle>
              </CardHeader>
              <CardContent>
                <CopilotSettingsPanel
                  settings={settings}
                  memories={memoryItems}
                  onSaved={(next) => {
                    setSettings(next);
                    setSettingsOpen(false);
                    refreshWorkspace();
                  }}
                  onMemoryChanged={refreshWorkspace}
                />
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Latest analysis</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  {!latestAnalysis ? (
                    <p className="text-muted-foreground">
                      No analysis yet. Evidence and agent findings will appear here.
                    </p>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-1.5 text-[10px]">
                        <span className="rounded border border-border px-1.5 py-0.5">
                          {latestAnalysis.mode}
                        </span>
                        <span className="rounded border border-border px-1.5 py-0.5">
                          {latestAnalysis.task}
                        </span>
                        <span className="rounded border border-border px-1.5 py-0.5">
                          {latestAnalysis.source === "ai" ? "AI" : "Rule-based"}
                        </span>
                      </div>
                      <p className="text-muted-foreground">
                        Data status: {latestAnalysis.dataFreshness}
                      </p>
                      {agents.length > 0 && (
                        <div className="space-y-1">
                          <p className="font-medium">Agents</p>
                          {agents.map((agent) => (
                            <details key={agent.agent} className="rounded border border-border p-2">
                              <summary className="flex min-h-9 cursor-pointer items-center text-xs font-medium">
                                {agent.agent}
                              </summary>
                              <p className="mt-1 text-[11px] text-muted-foreground">
                                {agent.summary}
                              </p>
                            </details>
                          ))}
                        </div>
                      )}
                      {conflicts.length > 0 && (
                        <div>
                          <p className="font-medium">Conflicts</p>
                          <ul className="mt-1 list-inside list-disc text-[11px] text-muted-foreground">
                            {Array.from(new Set(conflicts))
                              .slice(0, 5)
                              .map((item) => (
                                <li key={item}>{item}</li>
                              ))}
                          </ul>
                        </div>
                      )}
                      {missing.length > 0 && (
                        <div>
                          <p className="font-medium">Missing data</p>
                          <ul className="mt-1 list-inside list-disc text-[11px] text-muted-foreground">
                            {Array.from(new Set(missing))
                              .slice(0, 5)
                              .map((item) => (
                                <li key={item}>{item}</li>
                              ))}
                          </ul>
                        </div>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    Evidence ({latestAnalysis?.evidence.length ?? 0})
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {!latestAnalysis || latestAnalysis.evidence.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No evidence captured yet.</p>
                  ) : (
                    latestAnalysis.evidence
                      .slice(0, 8)
                      .map((item) => <CopilotEvidenceCard key={item.id} evidence={item} />)
                  )}
                </CardContent>
              </Card>

              <div
                className={cn(
                  "flex items-start gap-1.5 rounded-md border p-2 text-[10px]",
                  settings.provider
                    ? "border-info/30 bg-info/10 text-info"
                    : "border-border bg-muted/20 text-muted-foreground",
                )}
              >
                {settings.provider ? (
                  <Bot className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <WifiOff className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {settings.provider
                    ? `Provider ${settings.provider} is configured. Sharing occurs only when consent is enabled.`
                    : "No AI provider is configured. All answers use deterministic first-party evidence."}
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
