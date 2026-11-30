# Phase 18 — AI Forex Copilot Testing

## 1. What was run

The Phase 18 unit suite was run successfully with:

```bash
bunx vitest run tests/ai-copilot
```

**Result: 12 test files / 39 tests passing.** These are pure unit tests for `src/lib/ai-copilot/**`; they do not import Prisma, call a provider, open sockets, or touch a database.

| Test file                                   |  Tests | Coverage                                                                                                                                                |
| ------------------------------------------- | -----: | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/ai-copilot/agents.test.ts`           |      3 | Analyst tool allowlists, synthesis reconciliation of facts/missing data, authoritative risk `BLOCK` conflict.                                           |
| `tests/ai-copilot/assessment.test.ts`       |      4 | Controlled setup labels, `BLOCK` → `NO TRADE`, mandatory disclaimer, evidence-only fallback with no invented bias.                                      |
| `tests/ai-copilot/context.test.ts`          |      2 | Explicit-field disclosure and secret redaction; `QUICK` prompt truncation without hiding disclosure payload.                                            |
| `tests/ai-copilot/evidence.test.ts`         |      5 | Stable evidence IDs/status, sort + dedupe, four-status summary, prompt formatting, stale/missing timestamp handling.                                    |
| `tests/ai-copilot/knowledge.test.ts`        |      2 | Bounded fixed index retrieval and deterministic empty/unrelated query behavior.                                                                         |
| `tests/ai-copilot/orchestration.test.ts`    |      4 | Per-mode agent selection, tool budget caps, agent/tool/time bound assertions, task planner with typed-risk gating.                                      |
| `tests/ai-copilot/prompts.test.ts`          |      2 | Research-only system boundaries, untrusted wrapping of context/analyst/user text, role/setup prompt construction.                                       |
| `tests/ai-copilot/registry.test.ts`         |      3 | Exact schema/tool-name allowlist agreement, per-tool Zod schemas and permission gate, safe serialization/truncation.                                    |
| `tests/ai-copilot/security.test.ts`         |      5 | Control-character stripping and caps, injection detection, secret redaction in strings/objects, instruction neutralization/wrapping, permission checks. |
| `tests/ai-copilot/setup-proposal.test.ts`   |      3 | Explicit and shorthand typed proposals; `null` when a required value is missing.                                                                        |
| `tests/ai-copilot/usage-primitives.test.ts` |      2 | Conservative token estimation and fixed-rate `Decimal` cost estimates with zero for unknown providers.                                                  |
| `tests/ai-copilot/validation.test.ts`       |      4 | Bounded message/context acceptance, rejection of empty/unknown/invalid inputs, per-tool argument schemas, settings/image/controlled fallbacks.          |
| **Total**                                   | **39** | **12 files**                                                                                                                                            |

## 2. Explicit limitations

- **No database integration tests were run.** The repository's integration suites wipe all tables in their `beforeEach` using the live Neon database configured in `.env`; running them would destroy user data. This is an intentional safety decision.
- **No E2E/browser tests were run**, including for the streamed workspace, uploads, or candidate route.
- **No live provider calls were validated.** No real Groq/Anthropic API key was used; the tested code paths are pure and mocked/non-network by construction.
- **No persistence or ownership behavior was exercised against a real database.** The Prisma models, `requireUser()` scoping, quota reservation, audit rows, and attachment storage are implemented but are covered here only by code review, not by executed tests.
- No claim is made here about lint, typecheck, build, or the full repository test suite. Only the command and result stated above are asserted as run for Phase 18 unit coverage.
