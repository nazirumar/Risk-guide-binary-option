# Price Divergence

**Phase 16 — spec §14** (`compareQuotes` in routing.ts + divergence UI check)

Instrument-aware tolerance (configurable): max bid/ask & mid divergence in
pips (default ≈ 2-3× the instrument's typical spread — XAUUSD gets a wider
band than EURUSD, tested) and max timestamp skew (default 10s). Comparisons
report bid/ask/mid/spread divergence in PIPS + skew in ms, and flag ONLY
beyond tolerance with named providers + reasons.

**Legitimate difference is normal** (§14): liquidity, broker spreads, quote
timing — within-tolerance divergence is NOT flagged (tested). When samples
are not synchronized (skew beyond tolerance) the result says so instead of
pretending to compare. Where only one provider currently supplies quotes,
the check honestly reports "not comparable — needs ≥2 synchronized sources"
(worker feeds when enabled). Flagged divergence prevents unsafe automatic
fallback (§14).
