# Trading Rulebook

**Phase 15 — spec §12** (`TradingRulebook` + immutable `TradingRulebookVersion`)

Personal rules recorded per user: max risk %/trade, max daily loss %, max
trades/day, preferred sessions, restricted periods (UTC hour windows), minimum
RR, and the requirement toggles (setup confirmation, HTF alignment, stop loss,
journal review before new trades).

**Authoritative separation (§12)**: the rulebook is ADVISORY — hard risk
restrictions remain the Phase 3 RiskProfile engine, and the UI renders the
linked RiskProfile values next to the rulebook with an explicit banner. The
rulebook feeds the mistake AUTO-detection (§7: restricted-session and
overtrading rules) and the coaching engine's suggested actions, never the
enforcement path.

**Versioning**: every save appends an immutable `TradingRulebookVersion`
snapshot (v1, v2, …) with a note — history is auditable and never overwritten.
