/**
 * Tiny first-party knowledge index for the Copilot. This is deliberately not
 * RAG: it is a fixed, reviewable set of RiskGuard explanations. No external
 * documents, embeddings, or vector stores are used.
 */
export interface KnowledgeSnippet {
  id: string;
  title: string;
  keywords: string[];
  body: string;
}

export const COPILOT_KNOWLEDGE: KnowledgeSnippet[] = [
  {
    id: "risk-authority",
    title: "Risk engine authority",
    keywords: ["risk", "block", "allow", "daily loss", "drawdown", "exposure"],
    body: "RiskGuard's deterministic forex risk engine is authoritative. ALLOW, ALLOW_WITH_WARNING and BLOCK come from configured rules and account state. The AI may explain a decision but may never override a hard block or turn insufficient data into approval.",
  },
  {
    id: "fresh-data",
    title: "Freshness and missing data",
    keywords: ["stale", "missing", "freshness", "quality", "provider", "data"],
    body: "Market and news data are labelled with provenance and freshness. LIVE/FRESH data can support time-sensitive analysis; DELAYED/STALE/UNKNOWN data must be disclosed. Missing values remain UNKNOWN and must not be estimated by the model.",
  },
  {
    id: "higher-timeframe",
    title: "Higher-timeframe context",
    keywords: ["htf", "ltf", "timeframe", "mtf", "bias", "context"],
    body: "Higher-timeframe context is evaluated before lower-timeframe entries. A lower-timeframe signal does not automatically override a conflicting higher-timeframe structure; disagreement should be reported explicitly.",
  },
  {
    id: "structure",
    title: "Market structure evidence",
    keywords: ["bos", "mss", "choch", "structure", "swing", "trend", "range"],
    body: "Confirmed structure events are derived from completed candles as of a fixed end index. A potential break is not a confirmed break until the analyser marks it confirmed. Provisional events and developing structure must be labelled as interpretations.",
  },
  {
    id: "liquidity",
    title: "Liquidity evidence",
    keywords: ["liquidity", "equal high", "equal low", "sweep", "fvg", "order block"],
    body: "Liquidity levels and inefficiencies are calculated from stored candles by deterministic research engines. If a level is not present in the supplied evidence, it is unavailable — the Copilot must not invent one.",
  },
  {
    id: "crt",
    title: "CRT sessions",
    keywords: ["crt", "session", "london", "new york", "asia", "killzone"],
    body: "CRT/session analysis uses configured session windows and timezone-aware stored data. Session labels are factual only when the configured profile and timestamps are present; otherwise they are unavailable.",
  },
  {
    id: "setup-review",
    title: "Setup review labels",
    keywords: ["setup", "confirmation", "invalidation", "entry", "confluence"],
    body: "A setup review reports supporting evidence, conflicts, missing confirmations and invalidation conditions. Controlled outcome labels come from deterministic scoring and risk/news engines, not free-form model guessing.",
  },
  {
    id: "news",
    title: "News risk and blackouts",
    keywords: ["news", "calendar", "blackout", "cpi", "nfp", "event"],
    body: "News risk is derived from stored economic calendar events in the user's timezone. Empty or stale calendars produce INSUFFICIENT_DATA or explicit unavailable labels, never an automatic ALLOW.",
  },
  {
    id: "journal",
    title: "Journal-based coaching",
    keywords: ["journal", "performance", "behavior", "mistake", "coach", "sample"],
    body: "Journal insights are gated by sample size and evidence level. Correlation is not causation. The coach uses only the user's own recorded trades and notes, and only when the relevant consent is enabled.",
  },
  {
    id: "planner",
    title: "Trade plan drafts",
    keywords: ["plan", "draft", "checklist", "rr", "target", "stop"],
    body: "The Copilot can draft a thesis, checklist reminders and risk language. It cannot create a validated plan, mark checklist items complete, or bypass planner lifecycle rules. Deterministic validation remains required.",
  },
  {
    id: "screenshots",
    title: "Screenshot analysis limits",
    keywords: ["screenshot", "chart", "image", "vision", "ocr"],
    body: "Chart analysis is available only when the configured provider supports vision. Visible screenshot observations are INTERPRETATION, not live market data. They must be compared with stored data before being treated as fact.",
  },
  {
    id: "privacy",
    title: "Copilot data sharing",
    keywords: ["privacy", "consent", "memory", "shared", "data"],
    body: "The Copilot shares only the bounded context shown in 'What data was shared'. Email, name, unrelated account fields and other users' data are never sent. Memory is off by default and can be cleared at any time.",
  },
];

export function searchCopilotKnowledge(query: string, limit = 4): KnowledgeSnippet[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((term) => term.length > 2);
  if (terms.length === 0) return COPILOT_KNOWLEDGE.slice(0, limit);
  return COPILOT_KNOWLEDGE.map((snippet) => {
    const haystack = `${snippet.title} ${snippet.keywords.join(" ")} ${snippet.body}`.toLowerCase();
    return {
      snippet,
      score: terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0),
    };
  })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.snippet);
}
