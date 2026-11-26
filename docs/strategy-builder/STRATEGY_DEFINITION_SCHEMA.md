# Strategy Definition Schema

**Phase 13 — spec §17/§18 — the JSON contract (`schemaVersion: 1`)**

```jsonc
{
  "schemaVersion": 1,
  "meta": {
    "name": "MSS + FVG Continuation",          // 1..80 chars
    "description": "...",                       // ≤ 2000
    "category": "SMC",                          // label only (§3), 12 presets
    "marketType": "Forex",
    "supportedInstruments": ["EURUSD"],
    "entryTimeframe": "M5",                     // M1..W1
    "htfTimeframe": "H1",                       // or null
    "ltfTimeframe": null                        // reserved
  },
  "longEntry":  { "id": "…", "op": "AND", "conditions": [Condition], "groups": [RuleGroup] },
  "shortEntry": { "id": "…", "op": "AND", "conditions": [Condition], "groups": [RuleGroup] },
  "entryAction": {
    "direction": "LONG",
    "entryPrice": { "source": "CLOSE", "params": {} },   // CLOSE|PREV_HIGH|PREV_LOW|FVG_MIDPOINT|
                                                          // FVG_BOUNDARY|OB_BOUNDARY|LIQUIDITY_LEVEL|
                                                          // STRUCTURE_LEVEL|ATR_OFFSET|FIXED
    "stopLoss":   { "source": "ATR_MULT", "params": { "mult": 1.5 } },  // |FIXED_PIPS|ATR_MULT|
                                                          // STRUCTURE_LEVEL|FVG_BOUNDARY|SWING_LEVEL (nullable)
    "target":     { "source": "RR_MULTIPLE", "params": { "rr": 2.5 } }, // |FIXED_PIPS|ATR_MULT|STRUCTURE_LEVEL (nullable)
    "minRR": 1.5,
    "maxEntryDelayBars": 3
  },
  "exit": {
    "oppositeSignalExit": false,
    "maxBarsInTrade": null,                     // bars, or null
    "sessionCloseExit": null,                   // session name, or null
    "partialTargets": [{ "rMultiple": 1, "percent": 50 }]   // ≤ 3, sum ≤ 100
  },
  "filters": {
    "sessions": ["London", "New York"],
    "newsBlackoutMinutes": 30,
    "minAtrPoints": null, "maxAtrPoints": null, "maxSpreadPoints": 25
  },
  "risk": { "riskPercentPerTrade": 0.5, "maxRR": 10 }
}
```

`Condition = { id, type, timeframe: "ENTRY"|"HTF"|"LTF", params }` — `type`
MUST exist in the closed catalog; params are validated per-catalog-spec
(numbers/int/bool/enum with bounds). Complexity bounds: depth ≤ 3, ≤ 15
conditions per group, ≤ 5 subgroups per group, ≤ 40 conditions total.

## Validation pipeline (§10/§18)

1. **Deep integrity** (import/save): strict field allow-lists at every level;
   rejects unknown fields, `__proto__`/`constructor`-style keys, strings that
   look executable, over-long strings, over-complex trees.
2. **Definition validation** (`validateDefinition`): unknown conditions, invalid
   parameters, empty/missing entry conditions, RR conflicts
   (`minRR > target RR`), partial sums > 100%, ATR-band conflicts, duplicate
   condition ids, depth violations, indicator warm-up info →
   `VALID | VALID_WITH_WARNINGS | INVALID`.
3. **Dataset validation** (server): warm-up bars available? HTF aggregation
   yields ≥ 60 candles? → may escalate to `INSUFFICIENT_DATA`.

Every issue carries `code / severity / rulePath / message / suggestion`.

## Persistence (§17)

JSON **immutable version snapshots** (explicitly chosen over heavy
normalization): `BuilderStrategyVersion.definition` stores the COMPLETE doc;
`BuilderStrategy.currentVersion` points at the latest. Backtests reference
`custom:<strategyId>:v<version>` — an old run can never change when the
strategy is edited (§11).
