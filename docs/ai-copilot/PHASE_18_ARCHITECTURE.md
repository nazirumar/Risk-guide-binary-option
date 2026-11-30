# Phase 18 — AI Forex Copilot Architecture

**Scope:** current Phase 18 implementation in this repository. This document describes code that exists now; it does not claim unrun validation. The mandatory pre-implementation audit is in `docs/ai-copilot/PHASE_18_PRE_IMPLEMENTATION_FINDINGS.md`.

The Copilot is a **read-only research assistant**. It reads first-party RiskGuard data, labels evidence, and may narrate findings with an optional AI provider. It cannot place trades, modify plans, approve risk, or override deterministic engines.

## 1. Surface map

| Layer                | Files                                                                                                        | Role                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Protected pages      | `src/app/app/forex/ai-copilot/page.tsx`, `layout.tsx`, `error.tsx`, `loading.tsx`, `candidate/[id]/page.tsx` | Authenticated workspace and candidate-review route. `layout.tsx` adds `CopilotNavTabs` and the "no trade execution" banner.                  |
| Public aliases       | `src/app/forex/ai-copilot/page.tsx`, `candidate/[id]/page.tsx`                                               | Redirect to the protected `/app/...` URLs.                                                                                                   |
| Streaming API        | `src/app/api/ai-copilot/stream/route.ts`                                                                     | `POST`, `runtime = "nodejs"`, `dynamic = "force-dynamic"`; emits NDJSON events.                                                              |
| Navigation           | `src/components/shell/nav-items.ts`                                                                          | "AI Forex Copilot" entry with `Bot` icon.                                                                                                    |
| UI                   | `src/components/forex/ai-copilot/*`                                                                          | Workspace, context sidebar, settings panel, message bubbles, evidence cards, usage meter, risk notice, quick actions, nav tabs.              |
| Server actions       | `src/server/actions/ai-copilot.ts`                                                                           | Settings, conversations, memory, screenshot upload/read, non-streaming send. All call `requireUser()`.                                       |
| Server orchestration | `src/server/lib/ai-copilot/{run,tools,settings,usage,persistence,serialize}.ts`                              | Turn runner, tool executor, configuration, quota, persistence, safe JSON.                                                                    |
| Pure logic           | `src/lib/ai-copilot/**`                                                                                      | Contracts, constants, validation, security, planning, agents, prompts, evidence, context, assessment, cost/tokens, knowledge, tool registry. |
| Provider             | `src/lib/ai/provider.ts`                                                                                     | Existing shared `AIProvider` abstraction; optional `streamComplete` and `completeWithImage`.                                                 |
| Schema               | `prisma/schema.prisma`                                                                                       | Additive `Copilot*` models plus two `User` fields.                                                                                           |

## 2. End-to-end turn flow

1. The browser posts to `/api/ai-copilot/stream`, or calls `sendCopilotMessageAction` as the non-streaming fallback. Both authenticate with `requireUser()` and validate payloads with Zod (`copilotSendMessageSchema`, `copilotContextSchema`).
2. The route rejects disabled workspaces with HTTP 403 and applies `rateLimitCopilotMessage` (10 per 10 minutes) before streaming.
3. `runCopilotTurn()` (`src/server/lib/ai-copilot/run.ts`) re-checks `settings.enabled`, atomically reserves one daily message, loads or creates an owned conversation, and slices bounded history when `conversationHistory` is enabled.
4. A deterministic planner maps the selected task to tool names. Explicit `screenshot.analyze` (attachment + screenshot task) and `memory.list` (memory enabled) are prepended, then the list is capped by the mode budget.
5. `executeCopilotTool()` validates every argument, checks permissions, runs each tool under a wall-clock timeout, emits evidence, and audits success/failure.
6. Evidence is deduplicated; deterministic analyst modules produce bounded findings; `deriveAgentResults()` also flags conflicts such as a risk `BLOCK` against a setup label.
7. `buildContextEnvelope()` builds both the disclosed `sharedContext` and the bounded prompt text. Workflow bounds (agents, tool calls, elapsed time) are asserted before provider calls.
8. A controlled setup assessment is derived from deterministic setup output and risk decisions. Data freshness is classified as `FRESH`, `DELAYED`, `STALE`, `UNKNOWN`, or `SOME DATA IS UNAVAILABLE`.
9. Provider calls are optional and gated by `providerCallsAllowed()`. Analyst calls use deterministic results as fallback on error; the final answer uses `streamComplete` when available, otherwise `complete()` with locally chunked deltas. All answers are redacted, given an evidence-count line, and end with the disclaimer.
10. Both messages, the `AnalysisSnapshot`, usage, and audit rows are persisted **only after** the turn completes. Aborts and errors do not leave an orphan user bubble; the reserved daily quota slot is intentionally still consumed.
11. The stream emits `status`, `tool`, `evidence`, `delta`, `analysis`, `error`, and `done` events. If the stream ends without a saved turn and was not aborted, the client retries through the non-streaming action.

## 3. Deterministic planner and agents

- `planCopilotTools()` in `src/lib/ai-copilot/tool-planner.ts` selects tool names from the task (`GENERAL`, `EXPLAIN_CONCEPT`, `MARKET_ANALYSIS`, `SETUP_REVIEW`, `CANDIDATE_INVESTIGATION`, `STRATEGY_REVIEW`, `PORTFOLIO_REVIEW`, `TRADING_REVIEW`, `PLAN_ASSISTANT`, `SCREENSHOT_ANALYSIS`) plus the supplied context. The model never chooses a tool name.
- `risk.evaluate` is planned only for `SETUP_REVIEW` when an account, instrument, and an explicitly typed setup proposal in the user's notes are all present.
- `selectAgents()` in `orchestration.ts` picks a bounded subset of `CONTEXT`, `STRUCTURE`, `LIQUIDITY`, `SETUP`, `RISK`, `NEWS`, `STRATEGY`, `SYNTHESIS`. `SYNTHESIS` is retained when the candidate set is truncated.
- `deriveAgentResults()` in `agents.ts` is deterministic: each analyst sees only its allowlisted tool outputs; synthesis sees deduplicated `FACT`/`UNKNOWN` evidence. No agent invokes tools or writes state.
- Prompts in `prompts.ts` assign duties and wrap context, analyst outputs, and user text as untrusted data. Setup reviews must use controlled assessment labels from `assessment.ts`; a risk `BLOCK` maps to `NO TRADE`.
- The fixed keyword knowledge index in `knowledge.ts` is first-party only — no embeddings, vector store, or external retrieval.

## 4. Mode budgets

Defined in `COPILOT_MODE_LIMITS` (`src/lib/ai-copilot/constants.ts`):

| Mode       | Max agents | Max tool calls | Max output tokens | Wall-clock timeout | Max context chars | Max history messages | Provider analyst calls |
| ---------- | ---------: | -------------: | ----------------: | -----------------: | ----------------: | -------------------: | ---------------------: |
| `QUICK`    |          1 |              3 |               700 |               20 s |             6,000 |                    4 |                      0 |
| `STANDARD` |          5 |             10 |             1,400 |               35 s |            14,000 |                    8 |                      2 |
| `DEEP`     |          8 |             18 |             2,400 |               60 s |            24,000 |                   12 |                      4 |

All provider calls in one turn share a single deadline. Analyst calls use `maxTokens: min(500, mode max)` and temperature `0.2`; the final call uses the mode's `maxTokens`. `assertWorkflowBounds()` rejects overruns before answer generation.

## 5. Provider abstraction and streaming

- `getAIProvider()` resolves a cached singleton: Groq when `GROQ_API_KEY` exists, Anthropic when only `ANTHROPIC_API_KEY` exists, otherwise `null`. Keys stay server-side; only provider name/model capability is exposed to the UI.
- The interface exposes `complete()`, optional `streamComplete()`, and optional vision `completeWithImage()`. Groq and Anthropic implementations consume SSE deltas with timeout and `AbortSignal` support.
- The route writes newline-delimited JSON with no-cache headers. Chat deltas are redacted before emission. When `streamComplete` is absent, the completed text is emitted in 240-character chunks.
- Screenshot analysis additionally requires `GROQ_VISION_MODEL` (or another provider implementation of `completeWithImage`); without it the tool returns explicit `UNKNOWN` evidence.

## 6. Persistence

| Model / field            | Purpose                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `User.aiCopilotEnabled`  | Opt-in workspace flag; default `false`.                                                                                               |
| `User.aiCopilotSettings` | JSON copy of validated preferences.                                                                                                   |
| `CopilotConversation`    | Owned, archivable thread with `lastContext` JSON and cascade-deleted messages.                                                        |
| `CopilotMessage`         | Owned user/assistant content, source, task/mode, provider/model, `sharedContext`, `analysis`, attachment link, and token/cost fields. |
| `CopilotUsageDay`        | Unique `(userId, day)` UTC quota/token/cost row.                                                                                      |
| `CopilotAttachment`      | Owner-scoped private image bytes; never on a public route.                                                                            |
| `CopilotMemory`          | Unique `(userId, fact)`, max 25 explicitly added items.                                                                               |
| `AuditLog`               | Copilot settings, conversation, memory, upload, tool, and completed-message events.                                                   |

There is no separate `CopilotToolExecution` table: tool executions are stored in `CopilotMessage.analysis.toolExecutions`. `AgentRun` is **not** written by this implementation. The pre-implementation proposed `AIConversation`/`AIMessage` names were not used; the actual models are `CopilotConversation`/`CopilotMessage`. All reads and writes are scoped by `userId` from `requireUser()`.

## 7. Fallback and failure behavior

| Condition                                                                              | Behavior                                                                                                                      |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `settings.enabled === false`                                                           | Runner and stream reject; UI shows an opt-in banner.                                                                          |
| Enabled but no configured provider, no consent, or provider failure/timeout/empty text | Deterministic evidence-only answer, labelled `fallback`, with unchanged evidence and the disclaimer.                          |
| Individual analyst call failure                                                        | Deterministic analyst summary is substituted; the final provider answer still proceeds.                                       |
| Unknown tool, missing permission, invalid arguments, per-tool timeout                  | `ToolResult.ok = false`, redacted error, `UNKNOWN` evidence, failed-tool audit row.                                           |
| Stream transport failure before save                                                   | Client falls back to `sendCopilotMessageAction`.                                                                              |
| Stop / abort                                                                           | `AbortSignal` reaches provider calls; optimistic bubble is discarded and no messages are saved. Daily quota remains consumed. |

## 8. Research-only guarantee

The tool allowlist contains no SQL, shell, Python, browser, arbitrary-fetch, broker, order, or position-mutation tool. Only `risk.evaluate` is marked `mutatesState`, because the authoritative risk evaluator writes a risk-evaluation audit row; it evaluates a hypothetical proposal and never executes a trade. Deterministic risk, setup, scanner, and research outputs remain authoritative; AI prose may explain but cannot approve, reject, or alter them.
