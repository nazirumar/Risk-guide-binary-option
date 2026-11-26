# MT5 Journal Reconciliation

**Phase 15 — spec §17** (`mt5JournalReconciliationAction` + `importMissingMt5TradesAction`)

Read-only reconciliation over the Phase 6 MT5 tables using their NATIVE
mapping: `Mt5Deal.journalTradeId` (deal → RiskGuard trade) and
`Mt5Account.riskGuardAccountId` (MT5 account → journal account).

- **Matched**: closed OUT trade deals (BUY/SELL) with `journalTradeId` set.
- **Missing**: closed deals without a journal trade (with symbol/volume/
  profit/executedAt for review).

## Import (idempotent, §17)

`importMissingMt5TradesAction` creates journal rows ONLY for missing closed
deals of accounts mapped to a RiskGuard account (unmapped accounts are skipped
with a count):

- stable identity `externalId = "mt5:<dealTicket>"` + `source = "MT5_SYNC"`
  protected by the existing `@@unique([userId, source, externalId])` — re-runs
  skip duplicates (no double imports);
- entry leg (IN deal of the same positionId) supplies direction/entry price/
  open time; the OUT deal supplies exit price/costs/realized P&L
  (profit + commission + swap);
- after creation the deal's `journalTradeId` is set — future reconciliations
  see it as matched;
- **never modifies MT5 data** and **never touches manual journal notes or
  behavioral records** — import only creates rows that don't exist.

Manual records carry `source = "MANUAL"`; synced rows `MT5_SYNC` — clearly
distinguishable in the UI and the trade detail header.
