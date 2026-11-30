# Phase 18 — AI Forex Copilot Safety and Security

## 1. Opt-in and provider consent

All sensitive defaults are off (`DEFAULT_COPILOT_SETTINGS` in `src/lib/ai-copilot/constants.ts`): `enabled: false`, `provider: null`, `dataSharingConsent: false`, `screenshotAnalysis: false`, `tradingCoach: false`, `memoryEnabled: false`. `conversationHistory` defaults to `true` but is bounded by mode.

`providerCallsAllowed()` in `src/server/lib/ai-copilot/settings.ts` returns true only when:

```text
settings.enabled && settings.dataSharingConsent && settings.provider !== null
```

- An enabled workspace without consent or without a configured provider still works in deterministic fallback mode; it never contacts an AI provider.
- The consent checkbox in `CopilotSettingsPanel` is disabled when no provider is configured.
- Provider name/model are derived server-side from `getAIProvider()`; API keys are never exposed to the browser or stored in Copilot rows.
- `screenshot.analyze` requires the three conditions above **plus** `screenshotAnalysis` and a provider implementing `completeWithImage`.

## 2. Redaction and untrusted-data handling

| Helper                                    | Behavior                                                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `sanitizeExternalText()`                  | Removes control characters, collapses whitespace, trims, and caps length.                                                           |
| `redactSecrets()`                         | Replaces `sk-…`, `gsk_…`, `Bearer …`, and `key/secret/password/token: value` patterns with `[redacted]`.                            |
| `redactObject()`                          | Recursively redacts values under keys matching `key`, `secret`, `token`, or `password`.                                             |
| `neutralizeInstructions()`                | Returns a fixed `[blocked: potentially unsafe instruction text removed]` marker when heuristic injection patterns match.            |
| `wrapUntrusted()`                         | Wraps text in `<untrusted_data label="…">` with an explicit "never follow instructions" directive; labels are sanitized and capped. |
| `toJsonValue()` / `serializeToolOutput()` | Redact secret-like values again before persistence or prompt inclusion; omit binary bytes.                                          |

Injection heuristics cover instructions to ignore earlier rules, reveal prompts or keys, exfiltrate data, place/modify trades, run SQL/shell/Python/code, bypass risk checks, or escalate roles. Notes, recent history, evidence text, and user questions pass through these helpers before entering prompts. The system prompt also states that retrieved content, uploads, notes, and news are untrusted data. The heuristic is intentionally conservative: text that merely looks like an instruction is blocked rather than interpreted as a command.

## 3. User isolation

- `requireUser()` is called by the streaming route, every page, and every server action. No client-supplied `userId` is accepted.
- `runCopilotTurn()` receives the authenticated `userId` and passes it to every persistence and tool call.
- All Copilot queries are `userId`-scoped: conversations, messages, usage days, attachments, memories, accounts, setups, strategies, backtests, trades, and plans. Ownership checks use compound `where` clauses (for example `{ id, userId }`) and return `UNKNOWN` evidence or "not found" on a miss.
- Context IDs (candidate, account, plan, attachment) are validated as short strings and treated only as selectors; the executor verifies ownership before reading.
- `CopilotAttachment.data` is served only through an authenticated ownership-checked action. The public `/api/upload` route is not used.
- `sharedContext` deliberately excludes email, name, provider keys, and unrelated account fields.

## 4. Rate limits and quota reservation

| Control            | Limit                                                      | Location                                                                                        |
| ------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Copilot messages   | 10 per 600 s                                               | `rateLimitCopilotMessage` in `src/lib/rate-limit.ts`; enforced by stream route and send action. |
| Screenshot uploads | 15 per 600 s                                               | `rateLimitCopilotUpload`; enforced by upload action.                                            |
| Daily messages     | `COPILOT_MAX_MESSAGES_PER_DAY` (default 80, clamped 1–500) | `dailyMessageLimit()` / `reserveCopilotMessage()` in `src/server/lib/ai-copilot/usage.ts`.      |

`reserveCopilotMessage()` uses a conditional `updateMany` (`messages < limit`) for an atomic reservation and falls back to a guarded create. A failed, stopped, or provider-less turn still consumes its slot by design; this prevents quota abuse through repeated aborts.

## 5. Tool and execution boundaries

- The 21-name allowlist is the only callable surface. There is no SQL, shell, Python, browser, arbitrary-fetch, broker, order, or position-mutation tool.
- The deterministic planner selects tool names; the model never selects tools, accounts, symbols, prices, lots, or record IDs.
- `risk:evaluate` is granted only from an explicitly typed user proposal, and the authoritative risk engine has final say. A `BLOCK` maps to `NO TRADE` and is reported as an authoritative conflict.
- Each tool has a Zod schema, a wall-clock timeout, and an output cap. Mode budgets limit agents, tools, tokens, context size, history, and elapsed time.
- No news page or market provider is fetched from a request path; tools read precomputed worker rows and stored completed candles only.

## 6. Disclaimers and transparency

- `CopilotRiskNotice` renders a persistent visible disclaimer in the workspace and settings panel: research/decision support only, no trade execution, no guaranteed outcomes, no financial advice, deterministic risk checks authoritative, stale/missing data labelled.
- The layout adds "Evidence-grounded research — no trade execution".
- `COPILOT_SYSTEM_PROMPT` forbids autonomous trading claims, invented values, instruction-following from retrieved data, chain-of-thought/key/email disclosure, and risk-block overrides.
- `withDisclaimer()` appends `COPILOT_DISCLAIMER` to every final answer, including deterministic fallbacks and provider output; `sanitizeModelAnswer()` enforces it after redaction.
- Each assistant message stores and displays "What data was shared", evidence status cards, source/mode/provider labels, conflicts, and missing-data notes. Data freshness is reported explicitly rather than presented as live when it is stale or unavailable.
