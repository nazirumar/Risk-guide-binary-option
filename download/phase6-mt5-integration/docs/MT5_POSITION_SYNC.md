# MT5 Position Sync

**Phase 6 · §7/§13 — live positions, hedging/netting, reconciliation safety**

---

## 1. What is imported per position

| Field                                 | MT5 source                                                                               | Notes                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Position ticket / position identifier | `ticket` / `identifier`                                                                  | **original broker identifiers preserved** for reconciliation |
| Symbol (raw + normalized)             | `symbol`                                                                                 | normalized through the connection's map rules                |
| Direction                             | `POSITION_TYPE_BUY/SELL` → LONG/SHORT                                                    |
| Volume                                | `volume` (lots, DECIMAL(12,2))                                                           |
| Entry price / current price           | `price_open` / `price_current`                                                           |
| Stop-loss / take-profit               | `sl` / `tp` — **null when the broker has none** (missing-SL warnings in the risk engine) |
| Open timestamp                        | `time` → UTC (broker wall time preserved at deal level)                                  |
| Profit / swap                         | floating values, DECIMAL(18,2)                                                           |
| Magic / comment                       | preserved for reconciliation                                                             |
| Commission                            | MT5 exposes it at deal level — null at position level                                    |

## 2. Handled correctly

- **BUY and SELL** positions (`type` normalization).
- **Multiple positions on one symbol** — the mirror is keyed by `(account, ticket)`, never by symbol.
- **Hedging accounts** — two opposite positions on one symbol coexist (tested).
- **Netting accounts** — one position per symbol whose volume changes over time; a snapshot with a different volume than the stored import is an **UPDATE with an explicit volume-drift report** (reconciliation decision, not silent overwrite).
- **Partial position changes** — same drift mechanism.
- **No SL / no TP** — null fields flow into the Phase 4 missing-stop-loss warnings.
- **Positions opened outside RiskGuard** — everything is imported; no journal linkage is assumed.

## 3. Reconciliation (§13 — the safety rules)

`reconcilePositions` (pure, unit-tested) compares the broker snapshot with the stored mirror:

1. **Never delete on absence.** A position missing from a snapshot is marked **STALE** (`seenAbsentCount` increments per consecutive absence). The row stays.
2. **Closure requires evidence.** A position becomes **INACTIVE** only when an `OUT`/`INOUT`/`OUT_BY` deal exists for its `positionId` (reliable closure evidence). Absence alone never closes a position.
3. **Reappearance restores OPEN.** A STALE/INACTIVE row present again in a snapshot returns to OPEN.
4. **Volume drift** is reported (`{stored, snapshot}`), applied as an UPDATE, and never treated as an error.
5. **Journal trades are untouched.** `Trade` rows (user-created journal) are never modified, merged, or deleted by position sync — broker facts and journal metadata are separate domains (§8/§12).

## 4. Orders

Working (pending) orders are a read-only mirror keyed by `(account, ticket)`. Orders that disappeared from the snapshot are removed from the mirror (orders are broker-ephemeral); no journaling is attached to them.
