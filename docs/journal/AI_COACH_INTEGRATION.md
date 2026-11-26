# AI Coach Integration

**Phase 15 — spec §14** (`narrateWithAi()` + existing `AIProvider`)

- **Provider**: reuses the project's `AIProvider` abstraction
  (`getAIProvider()` — Groq when `GROQ_API_KEY` is configured, otherwise null).
- **Verified data only**: the prompt is a JSON payload of the deterministic
  summary + insight titles/evidence levels + behavior highlights — the model
  never sees raw private notes unless the user consented by using the feature,
  and it can only describe the provided statistics (system prompt forbids
  inventing trades/numbers/events, contradicts, forecasts, or risk decisions).
- **Facts vs suggestions**: output framing is "facts (from your journal)" then
  "suggestions (heuristic)" — and the stored narrative row records
  `aiUsed`, `provider`, and a disclaimer that suggestions are not facts and
  not forecasts (§14.3/§14.10).
- **Deterministic fallback (§14.7)**: no provider configured or a provider
  error → the deterministic narrative (fact lines + suggested actions) is
  served and clearly labeled; tested both paths.
- **No authority**: AI output is never used for risk decisions and cannot
  override risk restrictions (§14.8/§14.9) — it is narration over read-only
  verified statistics.
