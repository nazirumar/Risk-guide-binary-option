# Phase 18 — AI Forex Copilot Usage and Settings

## 1. Enabling the Copilot

1. Open **AI Forex Copilot** from the main navigation or visit `/app/forex/ai-copilot`. The `/forex/ai-copilot` URL redirects to the protected page.
2. The workspace shows an opt-in banner while `enabled` is false. Select **Review data sharing** to open settings.
3. Tick **Enable AI Forex Copilot** and save. The workspace can now read first-party evidence and answer with the deterministic fallback.
4. To send any data to an AI provider, also tick **Allow provider analysis**. This toggle requires a configured provider (`GROQ_API_KEY` or `ANTHROPIC_API_KEY`) and is the UI for `dataSharingConsent`.
5. Optional toggles: chart screenshots, journal coaching, conversation history, and memory. All are saved through `updateCopilotSettingsAction()` with Zod validation.

Provider calls require all three: workspace enabled + `dataSharingConsent` + configured provider. The UI displays the resolved provider/model but never asks for or displays a key.

## 2. Settings

Stored in `User.aiCopilotSettings` and returned as `CopilotSettingsDTO`.

| Setting               | Default               | UI control                                                                       | Effect                                                                                       |
| --------------------- | --------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `enabled`             | `false`               | Enable AI Forex Copilot                                                          | Required for turns and uploads.                                                              |
| `dataSharingConsent`  | `false`               | Allow provider analysis (disabled without provider)                              | Required for provider calls.                                                                 |
| `analysisStyle`       | `BALANCED`            | No dedicated control in current panel; validated and sent in context preferences | `CONCISE` / `BALANCED` / `DETAILED`; included in `sharedContext.preferences`.                |
| `responseLength`      | `MEDIUM`              | Response detail                                                                  | `SHORT` / `MEDIUM` / `LONG`; included in context preferences.                                |
| `defaultInstrument`   | `EURUSD`              | Default instrument                                                               | Symbol used when the context does not override it.                                           |
| `defaultTimeframes`   | `D1, H4, H1, M15, M5` | Analysis timeframes (1–5)                                                        | Timeframes used for status/MTF calls and the primary timeframe.                              |
| `methodology`         | `PRICE_ACTION`        | Methodology labels                                                               | `ICT`, `SMC`, `CRT`, `PRICE_ACTION`, `TREND`, `CUSTOM`; included in context and preferences. |
| `screenshotAnalysis`  | `false`               | Chart screenshot analysis                                                        | Enables uploads; vision analysis still requires consent and a vision-capable provider.       |
| `tradingCoach`        | `false`               | Journal coaching                                                                 | Grants `journal:read` for performance aggregates.                                            |
| `conversationHistory` | `true`                | Include conversation history                                                     | Adds bounded recent turns (4 / 8 / 12 by mode) when enabled.                                 |
| `memoryEnabled`       | `false`               | Enable memory                                                                    | Allows adding/clearing memories and exposing `memory.list`.                                  |
| `provider`, `model`   | Derived               | Read-only display                                                                | Set from the server provider singleton; never edited by the user.                            |

Settings changes write audit rows with enabled, consent, memory, and coaching flags.

## 3. Modes, tasks, and quick actions

The chat header has two dropdowns:

- **Mode:** `QUICK`, `STANDARD` (default), `DEEP`. Higher modes allow more agents, tool calls, tokens, context, history, and wall-clock time.
- **Task:** `GENERAL` (default), `EXPLAIN_CONCEPT`, `MARKET_ANALYSIS`, `SETUP_REVIEW`, `CANDIDATE_INVESTIGATION`, `STRATEGY_REVIEW`, `PORTFOLIO_REVIEW`, `TRADING_REVIEW`, `PLAN_ASSISTANT`, `SCREENSHOT_ANALYSIS`.

Nine quick actions prefill a prompt and task: Analyze Current Market, Analyze Scanner Candidate, Explain Market Structure, Find Liquidity Levels, Review Trading Setup, Check News Risk, Review My Trading Performance, Explain My Strategy, and Analyze Chart Screenshot. The screenshot action is disabled until screenshots are enabled and an image is uploaded.

## 4. Context selection

The left sidebar exposes instrument, timeframes, scanner candidate ID, account ID for risk overview, setup notes, and methodology labels. Notes may contain an explicit hypothetical such as `LONG EURUSD entry 1.0842 SL 1.0820 0.10 lots`; this is the only way prices/lots reach the risk evaluator.

The underlying validated `CopilotContextSelection` also supports `timeframe`, `session`, `strategyId`, `planId`, `positionId`, `backtestRunId`, and `replaySessionId`. The workspace route reads `?conversation=…`, `?instrument=…`, and `?candidate=…`; the candidate-review route at `/app/forex/ai-copilot/candidate/[id]` preselects the owned candidate and its symbol. Every ID is ownership-checked on the server.

## 5. Screenshot upload flow

1. Enable the Copilot and chart screenshot analysis, then choose **Upload chart**.
2. Only PNG/JPEG/WebP up to 2 MB are accepted. The browser base64-encodes the file; the server validates declared size, MIME type, and decoded byte length, applies a 15-per-10-minute burst limit, and stores the bytes privately.
3. Select `SCREENSHOT_ANALYSIS` (or the screenshot quick action) and ask a question. Vision analysis requires consent and a vision-capable provider; otherwise the answer explicitly reports that no screenshot analysis was produced.
4. The uploaded image is bound to one request and cleared after sending. Assistant evidence labels vision output as `INTERPRETATION`, not live market data.

## 6. Memory

- Enable **Enable memory**, then add short facts (3–240 characters) in settings. Up to 25 unique facts per user; **Clear** removes all of them.
- Memory is never written automatically from a conversation. When enabled, `memory.list` shares the saved items; when disabled, no memory items are sent.
- Add/clear actions are audited and require the owning user.

## 7. Usage and cost display

The sidebar meter shows daily messages remaining/limit, estimated tokens used today, estimated USD cost today, and the resolved provider/model (or "deterministic fallback").

- Daily quota is UTC-based, default 80 messages, overridable with `COPILOT_MAX_MESSAGES_PER_DAY` (clamped 1–500).
- Tokens are approximated as `ceil(characters / 4)` because the shared provider interface does not return counts. Screenshot calls add a bounded 1,500-token vision allowance.
- Cost uses fixed disclosed rates per million tokens (Groq 0.59 input / 0.79 output; Anthropic 3 / 15; unknown provider 0) computed with `decimal.js`. It is an estimate for display only, never a billing source.
- A stopped or failed turn still consumes one daily slot.

## 8. Conversations, retry, and stop

- New conversations can be created; existing ones can be selected, renamed, archived, restored, or deleted. The list shows 50 newest non-archived threads; a thread detail loads up to 100 messages.
- Assistant messages persist the answer, evidence, agent findings, tool executions, controlled assessment, data freshness, and the exact shared context.
- **Stop** aborts the request via `AbortController`, reaching provider calls. The optimistic user bubble is discarded and no partial answer is saved.
- **Retry** reuses a frozen snapshot of the original request, so later context changes cannot alter the retried turn.
- If the NDJSON stream fails before an answer is saved (and was not aborted), the client retries automatically through the non-streaming server action.

## 9. What data is shared

Every assistant message includes a **What data was shared** disclosure generated by `buildContextEnvelope()`:

- Mode and explicitly supplied context (instrument, timeframes, session, selected IDs, methodology, and neutralized notes).
- Bounded preferences (`analysisStyle`, `responseLength`, methodology).
- Deduplicated evidence items with source, freshness, timestamps, and values.
- Tool activity summary (name, success, duration).
- Bounded recent conversation history when enabled.

Prompt text is capped per mode (6,000 / 14,000 / 24,000 characters), trimming history first; the stored `sharedContext` disclosure object remains complete even if prompt text must be cut. Email, name, provider keys, and other users' data are excluded. The screenshot image itself is sent only to the vision provider for an explicit screenshot task. Deterministic fallback answers never contact a provider.
