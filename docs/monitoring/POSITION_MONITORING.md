# Position Monitoring

**Phase 10 — spec §4B**

## What is monitored (every OPEN `Mt5Position`)

Ticket, symbol, direction (Phase 6 stores the ForexDirection LONG/SHORT enum —
mapped to BUY/SELL for display), volume, entry price, current price, stop-loss,
take-profit, floating P&L (profit + swap + commission), open time, last sync
time, distance to SL/TP.

## Change detection (diff against the previous snapshot's frozen positions)

| Event               | Condition                                                | dedupeKey shape                     |
| ------------------- | -------------------------------------------------------- | ----------------------------------- |
| Position opened     | ticket absent from the previous snapshot                 | `POSITION_OPENED:acct:ticket`       |
| Position closed     | ticket absent from the current sync                      | `POSITION_CLOSED:acct:ticket`       |
| Partial close       | volume decreased                                         | `PARTIAL_CLOSE:acct:ticket:volume`  |
| Volume increased    | volume increased (adds exposure — explicitly called out) | `VOLUME_CHANGED:acct:ticket:volume` |
| Stop-loss changed   | SL value differs (added/removed/modified)                | `SL_CHANGED:acct:ticket:sl`         |
| Take-profit changed | TP value differs                                         | `TP_CHANGED:acct:ticket:tp`         |
| Near take-profit    | ≥ 90 % of the entry→TP distance travelled                | `TP_NEAR:acct:ticket:tp`            |

Change events are informational (rule `POSITION_CHANGE`) and auto-resolve in
the next cycle once the event no longer repeats.

## Risk detections

| Detection              | Rule / category                   | Notes                                                                                                                                                               |
| ---------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing stop-loss      | `MISSING_SL` / POSITION_RISK      | The risk is explicitly **NOT assumed to be zero** — the alert text states the downside is bounded only by margin and gap risk.                                      |
| Price approaching stop | `STOP_PROXIMITY` / POSITION_RISK  | Fires at `proximityPercent` of the entry→SL distance consumed (default 20 %). SL on the wrong side / zero distance → never fires (invalid geometry, not zero risk). |
| Floating loss          | `FLOATING_LOSS` / POSITION_RISK   | \|profit\| ≥ `limitPercent` of account equity; `criticalPercent` escalates to CRITICAL.                                                                             |
| Stale position data    | `CONNECTION_STALE` / DATA_QUALITY | Proximity and P&L readings may be outdated — reported, never treated as live.                                                                                       |

## No actions

Nothing in this phase places, modifies or closes orders. The monitor only
observes and reports; position management stays in MT5.
