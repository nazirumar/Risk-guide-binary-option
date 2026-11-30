# Phase 18 — Pre-Implementation Findings

**Status:** Mandatory Stage 1 gate complete.  
**Repository:** `https://github.com/nazirumar/Risk-guide-binary-option.git`  
**Baseline commit:** `8968e5d` (`fix: polish user-facing copy and layout`)  
**Date:** 2026-11-30

---

## 1. Initial repository state

The working tree was clean and `main` was in sync with `origin/main` before this phase began. The Phase 17 Forex Market Scanner cleanup had just been pushed in `8968e5d`.

Baseline checks run before writing implementation code:

| Check                                                                                           | Result                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run lint`                                                                                  | Exit 0 — 0 errors, 5 pre-existing warnings                                                                                                                        |
| `bun run typecheck`                                                                             | Exit 0                                                                                                                                                            |
| Unit/regression tests (sanity, scanner, multi-market, binary regression, forex-risk regression) | 8 files / 99 tests passed                                                                                                                                         |
| `bun run build`                                                                                 | First attempt hit a Windows Prisma engine DLL `EPERM` rename lock; stale `.tmp` engine files were cleared and the rerun exited 0 with all existing routes emitted |

Full Vitest integration suites were deliberately **not** run. Their `beforeEach` wipes all tables in the `.env` Neon database, which would destroy user data. This is an intentional safety decision, not a skipped quality gate.

---

## 2. Documents reviewed

The Phase 1 Architecture Blueprint and all available Phase 2–17 implementation reports were reviewed, including:

- `docs/audit/PHASE_1_ARCHITECTURE_BLUEPRINT.md`
- `docs/architecture/PHASE_2_IMPLEMENTATION_REPORT.md`
- `docs/forex/PHASE_3_IMPLEMENTATION_REPORT.md`
- `docs/risk/PHASE_4_IMPLEMENTATION_REPORT.md`
- `docs/analytics/PHASE_5_IMPLEMENTATION_REPORT.md`
- `docs/integrations/PHASE_6_IMPLEMENTATION_REPORT.md`
- `docs/planner/PHASE_7_IMPLEMENTATION_REPORT.md`
- `docs/intelligence/PHASE_8_IMPLEMENTATION_REPORT.md`
- `docs/intelligence/PHASE_9_IMPLEMENTATION_REPORT.md`
- `docs/monitoring/PHASE_10_IMPLEMENTATION_REPORT.md`
- `docs/backtesting/PHASE_11_IMPLEMENTATION_REPORT.md`
- `docs/research/PHASE_12_IMPLEMENTATION_REPORT.md`
- `docs/strategy-builder/PHASE_13_IMPLEMENTATION_REPORT.md`
- `docs/robustness/PHASE_14_IMPLEMENTATION_REPORT.md`
- `docs/journal/PHASE_15_IMPLEMENTATION_REPORT.md`
- `docs/market-data/PHASE_16_IMPLEMENTATION_REPORT.md`
- `docs/scanner/PHASE_17_SPEC.md`
- `docs/scanner/PHASE_17_IMPLEMENTATION_REPORT.md`

`PROGRESS.md`, `PROJECT_RULES.md`, `AGENTS.md`, and `docs/PHASE_30_SPEC.md` were also reviewed. The tracker is inconsistent in places; code and active configuration were treated as authoritative.

---

## 3. Applicable architecture rules

These rules remain binding for Phase 18:

1. **Research assistant only.** No trade execution, order placement, broker writes, or risk-engine bypass.
2. **Deterministic engines are authoritative.** The forex risk engine, news-risk engine, planner risk validation, and scanner scoring must not be overridden by AI prose.
3. **User scoping.** Every query uses `userId` from `requireUser()`; no client-supplied user IDs.
4. **Server-side validation.** Zod on all external input.
5. **Money integrity.** Prisma `Decimal` / `decimal.js`; never floats for money.
6. **Honest data.** No fabricated prices, news, liquidity levels, statistics, or freshness. Stale/insufficient data must be labelled.
7. **No future data leakage.** Research/replay/scanner analyzers use `endIndex` clipping and completed candles.
8. **Secrets server-only.** Provider keys never reach the browser.
9. **Additive schema only.** Use `bun run db:push`; never reset the database.
10. **Binary Options + Forex preservation.** Existing features, APIs, and data must keep working.
11. **Next.js 16 conventions.** `src/proxy.ts`, async `cookies()` / `headers()` / `params` / `searchParams`, and `typescript.ignoreBuildErrors: true` means `bun run typecheck` must always be run manually.
12. **Quality gate order.** `lint` → `typecheck` → `test` → `build`.

---

## 4. Prerequisite verification

| Prerequisite                        | Status             | Actual reusable entry points                                                                                                                                                                |
| ----------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Multi-market architecture           | Exists             | `src/lib/markets/registry.ts`: `MARKET_REGISTRY`, `marketKeySchema`, `resolveAccountMarket`, `accountAcceptsMarket`                                                                         |
| Forex calculation engine            | Exists             | `src/lib/forex/**`; `src/server/lib/forex-calculators.ts`: `runForexCalculator`, `resolveCalculatorContext`                                                                                 |
| Forex risk engine                   | Exists             | `src/server/lib/risk/forex-engine.ts`: `evaluateForexTradeRisk`, `getForexRiskOverview`; pure `src/lib/forex-risk/**`                                                                       |
| Trade journal and analytics         | Exists             | `src/lib/journal/analytics.ts`: `summarizePerformance`, `breakdown`, `rDistribution`; `src/lib/journal/behavior.ts`, `coaching.ts`, `plan-vs-actual.ts`, `quality.ts`                       |
| MT5 integration                     | Exists (read-only) | `src/server/lib/mt5/readonly-guard.ts`, `queries.ts`, `freshness.ts`, `risk-from-mt5.ts`; `getMt5Overview`, `evaluateMt5AccountRisk`                                                        |
| Trade planner                       | Exists             | `src/lib/forex-planner/**`; `src/server/lib/forex-planner.ts`: `validateTradePlan`, `computePlanCalcSnapshot`; pure `calculatePlannerBundle`, `checklistCompletion`                         |
| Economic calendar / news risk       | Exists             | `src/lib/calendar/news-risk.ts`: `evaluateNewsRisk`; `src/server/lib/calendar/service.ts`: `evaluateNewsRiskForInstrument`, `getNewsRiskSettings`                                           |
| Setup intelligence and scoring      | Exists             | `src/lib/setup-intel/scoring.ts`: `computeSetupScore`; `src/server/lib/setup-intel/evaluate.ts`: `runSetupEvaluation`                                                                       |
| Live monitoring and alerts          | Exists             | `src/lib/monitoring/**`; `src/server/lib/monitoring/cycle.ts`: `runMonitoringCycleForUser`. AI tools must read only; running cycles writes alerts.                                          |
| Backtesting engine                  | Exists             | `src/lib/backtesting/**`: `runSimulation`, `computeAnalytics`; `src/server/lib/backtesting/runner.ts`: `listRuns`, `listDatasets`                                                           |
| Market research and replay          | Exists             | `src/lib/research/structure.ts`, `liquidity.ts`, `order-blocks.ts`, `fvg.ts`, `sessions.ts`, `dealing-range.ts`; `src/server/lib/research/replay.ts`                                        |
| Strategy builder                    | Exists             | `src/lib/strategy-builder/**`: `validateDefinition`, `generateExplanation`, `compileStrategy`, `evaluateGroup`; owned actions in `src/server/actions/strategy-builder.ts`                   |
| Strategy portfolio and robustness   | Exists             | `src/lib/portfolio/**`, `src/lib/robustness/**`: `computeAllocation`, `combinePortfolio`, `buildWalkForwardPlan`, `classifyOverfit`, `runMonteCarlo`, `computeCorrelations`                 |
| Advanced trading journal            | Exists             | `src/server/actions/journal15.ts`; pure `analyzeBehavior`, `generateCoachingInsights`, `detectMistakes`, `classifyExecutionQuality`                                                         |
| Market data provider infrastructure | Exists             | `src/lib/market-data/service.ts`: `MarketDataService.getCandles`, `getDataQuality`, `getInstrumentSpecification`, `getProviderStatus`; `quality.ts`: `classifyFreshness`, `isUsableForRisk` |
| Forex scanner and watchlists        | Exists             | `src/server/lib/scanner/read.ts`: `getScannerDashboard`, `getScannerWatchlists`, `getScannerCandidate`, `getScannerAnalytics`; pure scoring/evidence in `src/lib/scanner/**`                |

**Conclusion:** no prerequisite domain infrastructure is missing. The missing layer is the AI-safe, typed, permission-scoped glue that exposes these capabilities to a Copilot.

---

## 5. Existing AI infrastructure

### Reuse directly

- `src/lib/ai/provider.ts`
  - `AIProvider`, `AICompletionOptions`, `AIImageInput`, `RateLimitError`
  - `GroqClient`, `RealAnthropicClient`
  - `getAIProvider()`, `setAIProvider()`, `resetAIProvider()`
  - Groq is default when `GROQ_API_KEY` is present; Anthropic is fallback; otherwise `null`.
  - `completeWithImage()` exists for Groq vision when `GROQ_VISION_MODEL` is configured.
- `src/lib/ai/coach.ts`
  - Prompt safety, banned-language checks, bounded context, fallback replies, disclaimers, disclosure payload.
- `src/lib/ai/review.ts`
  - Structured weekly review output and deterministic fallback pattern.
- `src/server/actions/coach.ts`
  - Conversation ownership, quota, burst rate limit, bounded history, audit logging, privacy disclosure.
- `CoachConversation` / `CoachMessage` Prisma models
  - Existing persistent, user-scoped conversation shape with `sharedContext` and `source`.
- `AgentRun` / `AuditLog`
  - Existing observability surfaces for AI-adjacent runs and user actions.
- `src/components/coach/CoachPanel.tsx`
  - Chat UX pattern: optimistic user bubble, assistant source label, disclosure, inline error, disclaimer.
- `react-markdown` is already installed for Markdown rendering.

### Genuinely absent

- Copilot route, page, nav item, actions, and API endpoints.
- Typed tool registry and tool-call orchestration.
- Multi-agent analytical workflows and synthesis.
- Evidence/citation model for AI answers.
- AI streaming endpoint and stop-generation support.
- Token/cost usage tracking.
- Dedicated AI conversations, snapshots, preferences, context references, and tool-execution records.
- RAG / embeddings / vector search. A lightweight first-party keyword knowledge retrieval layer is sufficient if useful; no vector database is justified.
- Authenticated, size-limited Copilot screenshot upload. `src/app/api/upload/route.ts` is public and unbounded and must not be reused.

---

## 6. Reuse-versus-build decisions

| Need                     | Decision                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Model access             | Extend `src/lib/ai/provider.ts` with optional streaming capability; do not add a second provider stack.                            |
| Secrets                  | Continue env-only server-side keys. Expose only capability/health booleans.                                                        |
| Conversation persistence | Add dedicated additive `AIConversation` / `AIMessage` models rather than overloading coach-named tables.                           |
| Prompt safety            | Reuse coach safety primitives and add Copilot-specific injection defenses for external/tool data.                                  |
| Tools                    | Build a new pure tool registry plus server-side user-scoped executor. No SQL, shell, Python, unrestricted fetch, or network tools. |
| Market/research data     | Wrap existing deterministic services. Never ask the model to calculate prices, risk, or statistics.                                |
| Risk                     | Call authoritative risk engines; treat `BLOCK` as final. AI may explain but never override.                                        |
| Scanner investigation    | Read existing candidates/evidence; never modify deterministic scores.                                                              |
| Screenshots              | Use existing vision provider when configured; otherwise return an explicit unsupported/missing-capability result.                  |
| RAG                      | Use bounded first-party knowledge snippets and user-selected context; no embeddings or vector store.                               |
| Streaming                | Add optional provider streaming and a Node route-handler stream; keep non-streaming fallback for serverless deployments.           |
| UI                       | Follow scanner/nested-route and CoachPanel patterns; use existing shadcn/ui primitives.                                            |

---

## 7. Stage plan

1. **Stage 1 — Audit and architecture:** this report.
2. **Stage 2 — Provider abstraction:** capability detection, optional streaming, cost/usage primitives.
3. **Stage 3 — Tool registry:** typed allowlisted schemas, permission levels, executor, audit.
4. **Stage 4 — Single-agent workflow:** grounded direct answers with evidence.
5. **Stage 5 — Multi-agent orchestration:** bounded selective agents plus synthesis and disagreement reporting.
6. **Stage 6 — Live market analysis:** freshness-gated multi-timeframe context, structure, liquidity, news.
7. **Stage 7 — Structured setup analysis:** controlled assessment labels; deterministic score and risk status preserved.
8. **Stage 8 — Scanner candidate investigation:** candidate snapshot and read-only evidence.
9. **Stage 9 — Screenshot analysis:** authenticated upload, vision/OCR, explicit uncertainty, optional live comparison.
10. **Stage 10 — Planner integration:** DRAFT thesis/checklist/RR guidance only; deterministic validation remains required.
11. **Stage 11 — Strategy review and journal coach:** actual backtest/robustness/journal data only.
12. **Stage 12 — Conversations, context, memory, settings:** persistence, rename/archive/delete, user-controlled context.
13. **Stage 13 — Frontend workspace:** protected route, sidebar context, chat, evidence cards, quick actions, candidate detail, settings, usage meter.
14. **Stage 14 — Security, limits, audit:** prompt injection defenses, rate limits, resource caps, audit rows.
15. **Stage 15 — Tests, docs, regression:** unit/quality/security tests, documentation, full quality gates.

---

## 8. Known blockers and adaptations

- **Database:** integration tests will not be run because they wipe the live Neon database. Additive schema changes will be pushed with `bun run db:push` and verified through typecheck/build plus targeted unit tests. If the remote database is unreachable, schema deployment will be recorded as blocked rather than claimed complete.
- **Build:** the first baseline build failed due to a Windows Prisma engine DLL lock, not application code. Stale temp files were removed and the build rerun.
- **Browser:** the in-app browser was unavailable in the previous session; visual verification may remain limited to static/HTML checks.
- **Live AI keys:** tests must use mocked providers; no real API key is required or exposed.
- **RAG:** no vector infrastructure exists and none will be added. Retrieval will be explicit, bounded, first-party, and user-controlled.

---

## 9. Gate outcome

Prerequisites are sufficient. Phase 18 may proceed by extending the existing provider, coach, risk, scanner, research, and market-data infrastructure through a new AI-safe orchestration layer. No destructive migration, database reset, trade execution, or risk-engine bypass is required.
