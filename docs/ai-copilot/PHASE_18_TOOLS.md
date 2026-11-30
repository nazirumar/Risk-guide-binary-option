# Phase 18 — AI Forex Copilot Tools

The model does **not** call tools. `src/server/lib/ai-copilot/run.ts` builds a deterministic tool list from the selected Copilot task, and `src/server/lib/ai-copilot/tools.ts` constructs arguments from server-side settings and the validated, user-selected context. The model names neither a tool nor an arbitrary ID.

## 1. Allowlist (21 names)

Defined by `copilotToolArgsSchemas` in `src/lib/ai-copilot/validation.ts` and `COPILOT_TOOL_DEFINITIONS` in `src/lib/ai-copilot/tools/registry.ts`. The two key sets are asserted equal by the registry test.

| Tool name             | Permission       | Timeout | Output cap | Source / behavior                                                                                                       |
| --------------------- | ---------------- | ------: | ---------: | ----------------------------------------------------------------------------------------------------------------------- |
| `market.status`       | `market:read`    |     8 s |      6,000 | Stored completed-candle status and freshness by timeframe.                                                              |
| `market.candles`      | `market:read`    |     8 s |      4,000 | Bounded window of stored completed candles.                                                                             |
| `market.conditions`   | `market:read`    |     8 s |      6,000 | Worker-computed market-condition rows.                                                                                  |
| `research.structure`  | `research:read`  |     8 s |      6,000 | Deterministic structure analysis as of the last completed candle.                                                       |
| `research.liquidity`  | `research:read`  |     8 s |      6,000 | Deterministic liquidity, order blocks, and FVGs.                                                                        |
| `research.mtf`        | `research:read`  |     8 s |      6,000 | Stored multi-timeframe summary without future-data leakage.                                                             |
| `scanner.dashboard`   | `scanner:read`   |     8 s |      6,000 | Owned scanner overview.                                                                                                 |
| `scanner.candidate`   | `scanner:read`   |     8 s |      6,000 | One owned candidate with stored evidence and lifecycle.                                                                 |
| `news.risk`           | `news:read`      |     8 s |      6,000 | Stored calendar news-risk evaluation.                                                                                   |
| `news.articles`       | `news:read`      |     8 s |      6,000 | Bounded list of stored classified articles (72-hour window).                                                            |
| `risk.overview`       | `risk:read`      |     8 s |      6,000 | Authoritative forex risk overview for an owned account.                                                                 |
| `risk.evaluate`       | `risk:evaluate`  |    12 s |      6,000 | Authoritative risk engine on a typed hypothetical; writes an evaluation audit row. Only tool with `mutatesState: true`. |
| `setup.latest`        | `risk:read`      |     8 s |      6,000 | Owned deterministic setup evaluations and scores.                                                                       |
| `strategy.list`       | `strategy:read`  |     8 s |      6,000 | Owned active strategies from journal, forex, and builder tables.                                                        |
| `strategy.backtests`  | `strategy:read`  |     8 s |      6,000 | Owned completed backtest metadata/result snapshots.                                                                     |
| `journal.performance` | `journal:read`   |    12 s |      6,000 | Bounded aggregates from the user's recorded forex trades.                                                               |
| `planner.dashboard`   | `planner:read`   |     8 s |      6,000 | Owned trade-plan overview and checklist state.                                                                          |
| `planner.plan`        | `planner:read`   |     8 s |      6,000 | One owned plan with calc snapshot and history.                                                                          |
| `knowledge.search`    | `knowledge:read` |     2 s |      3,000 | Fixed first-party methodology/safety index.                                                                             |
| `memory.list`         | `knowledge:read` |     2 s |      6,000 | Explicitly saved user memory items.                                                                                     |
| `screenshot.analyze`  | `research:read`  |    20 s |      4,000 | Vision-only interpretation of an owned uploaded chart.                                                                  |

There are deliberately no SQL, shell, Python, browser, arbitrary-fetch, broker, order, position, or unchecked mutation tools. A request outside this map is rejected before argument parsing or execution.

## 2. Permission gates

`copilotPermissions()` in `tools.ts` grants:

- Base: `market:read`, `research:read`, `scanner:read`, `news:read`, `risk:read`, `strategy:read`, `planner:read`, `knowledge:read`.
- `journal:read` **only** when `tradingCoach` is enabled.
- `risk:evaluate` **only** when an account ID, instrument, and a successfully parsed typed setup proposal are present in the user's notes.

`executeCopilotTool()` calls `getToolDefinition()` first, then `toolRequiresPermission()` against the tool's single required permission, then Zod argument parsing. A missing permission fails closed with `ToolResult.ok = false`.

## 3. Model isolation and user-owned IDs

- Tool names come from `planCopilotTools(task, context)` plus two server-controlled insertions: `screenshot.analyze` for a screenshot task with an attachment, and `memory.list` when memory is enabled.
- Arguments are assembled in `toolArguments()` from validated context and settings. The model supplies no `userId`, `accountId`, symbol, price, lot size, or record ID.
- Every ID is a selector that is ownership-checked on the server:
  - Accounts: `resolveAccountId()` queries `TradingAccount` with `id` **and** `userId`, or falls back to the user's oldest owned account.
  - Scanner candidates: `getScannerCandidate(userId, id)`.
  - Plans: `tradePlan.findFirst({ where: { id, userId } })`.
  - Setups, strategies, backtests, trades, memories, and attachments: `userId`-scoped Prisma queries.
  - A non-owned or missing ID yields `UNKNOWN` evidence, not another user's data.

## 4. Validation, timeouts, and limits

- Every tool has a Zod schema: symbol regex (3–24 chars), timeframes from `FOREX_TIMEFRAMES`, IDs capped at 64 characters, decimal-string prices/lots, `limit` 1–50, `days` 7–365, and knowledge query 2–120 characters.
- Each execution is wrapped in `withTimeout(definition.timeoutMs, ...)`; tool output is sliced to `maxOutputChars`.
- Mode budgets cap tool calls at 3 / 10 / 18 (`QUICK` / `STANDARD` / `DEEP`), and `assertWorkflowBounds()` checks elapsed time and agent/tool counts.
- `serializeToolOutput()` and `toJsonValue()` render `Decimal` as a string, `Date` as ISO, `BigInt` as a string, non-finite numbers as `null`, and binary values as `[binary omitted]`. Secret-like keys and values are redacted before output enters a prompt.

## 5. Evidence and audit logging

- Results carry `AIEvidence` with stable IDs, `FACT` / `INTERPRETATION` / `HYPOTHESIS` / `UNKNOWN` status, source, instrument, timeframe, timestamp, provider, freshness, value, and optional source link. Missing data is explicit `UNKNOWN` evidence via `unknownEvidence()`; nothing is estimated.
- `createEvidence()` neutralizes instruction-like text in explanations and values; `dedupeEvidence()` sorts facts before unknowns and removes duplicate IDs.
- Every tool attempt is audited (best-effort on failed paths): `COPILOT_TOOL_EXECUTED` or `COPILOT_TOOL_FAILED`, entity `CopilotTool`, `entityId` = tool name, meta with `ok`, `durationMs`, `evidenceCount`, and redacted error. Completed turns write `COPILOT_MESSAGE_COMPLETED` with task, mode, source, provider, evidence count, and tool count.
- Tool executions are also persisted in the assistant message's `AnalysisSnapshot.toolExecutions` and shown in the "What data was shared" disclosure.

## 6. Deterministic risk authority

`risk.overview` and `risk.evaluate` call the existing authoritative forex risk engine; they do not recompute risk in AI code. Only `parseSetupProposal()` can turn **user-typed** notes such as `LONG EURUSD entry 1.0842 SL 1.0820 0.10 lots` into prices/lots for `risk.evaluate`. A hard `BLOCK` is final: `applyRiskBlock()` maps it to `NO TRADE`, and agent conflict reporting explicitly states that the block is authoritative. The planner never emits `risk.evaluate` from model prose.

## 7. Screenshot handling

1. `uploadCopilotScreenshotAction()` requires `requireUser()`, `settings.enabled`, and `settings.screenshotAnalysis`; it applies `rateLimitCopilotUpload` (15 per 10 minutes).
2. Zod restricts to PNG/JPEG/WebP, `size` ≤ 2 MB, and base64 length ≤ 3,000,000. Decoded byte length must match the declared size (plus a small tolerance).
3. Bytes are stored in owner-scoped `CopilotAttachment.data`; `getCopilotAttachmentAction()` returns base64 only to the owner. The public, unbounded `/api/upload` route is not reused.
4. The `screenshot.analyze` tool requires `screenshotAnalysis`, `providerCallsAllowed()`, an owned attachment, and a provider with `completeWithImage`. It prompts for visible evidence only, uses 15 s / 600 output tokens, redacts and caps the output, and emits `INTERPRETATION` evidence with `freshness: "UNKNOWN"`.
5. The UI binds an uploaded image to one `SCREENSHOT_ANALYSIS` request and clears it immediately after send; it is never silently reused.

## 8. Error handling

Unknown tool names, permission failures, and invalid arguments produce a failed result with a redacted error message and `UNKNOWN` evidence. Exceptions and timeouts are caught, converted to failed results, and audited. Audit-write failures on failed tool paths are swallowed so the user still receives a deterministic answer. Provider failures inside the turn degrade to the evidence-only fallback rather than fabricating data.
