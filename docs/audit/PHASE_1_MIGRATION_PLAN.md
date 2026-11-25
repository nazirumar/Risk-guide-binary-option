# Phase 1 — Migration Plan (design; nothing executed)

**Commit audited:** `18a5889` · **Date:** 2026-11-24 · This document consolidates the migration strategy from `PHASE_1_DATABASE_AUDIT.md` §5-7 into an execution-ready plan with explicit sequencing, gates, rollback, and verification. **Phase 1 performed zero database operations.** "Phase 2" below means _future work_, deliberately not started.

---

## 1. Pre-conditions that must be true before any schema work (gate G0)

| Gate | Check                                                                                                                                 | Why                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| G0.1 | Backup/restore of the production Postgres proven once (pg_dump → restore into scratch → integration suite green against scratch)      | You do not heal migrations without a tested restore                                                |
| G0.2 | CI has a database (postgres service) so schema-affecting PRs are actually tested                                                      | Currently the test step fails environmentally; a migration without CI-DB would be unverified by CI |
| G0.3 | `db push --accept-data-loss` removed from all documented workflows (package.json script kept for sandbox only, README/AGENTS updated) | Ends the unsafe-routine-tool era                                                                   |
| G0.4 | Feature-freeze on schema during the heal window                                                                                       | No parallel drift while reconciling                                                                |

## 2. Migration sequence (each step: purpose → content → compat proof → verification → rollback)

### M0 — Heal the migration baseline (forward-only, first, alone)

- **Purpose:** make `prisma migrate deploy` truthful. Today: lock says `sqlite`, schema says `postgresql`, 3 migrations describe 14 tables while the schema has 40 models (DB audit §1).
- **Content:** (1) `pg_dump` full backup; (2) record row-count snapshot per table; (3) generate reconciliation SQL via `prisma migrate diff --from-migrations --to-schema-datamodel --shadow-database-url …` and store as a single `migration.sql` named e.g. `2026MMDD_baseline_reconcile_postgres`; (4) change `migration_lock.toml` → `postgresql`; (5) `prisma migrate resolve --applied` the baseline against prod (or apply it on a fresh env); (6) re-run diff — must be empty; (7) delete/retire the two stale sqlite-era migrations only if the target DB is rebuilt from scratch — otherwise mark history as-is and keep the reconciliation migration additive.
- **Compat proof:** metadata-level only; live tables unchanged (diff empty after apply).
- **Verification:** empty re-diff; row counts parity; `prisma migrate status` shows only applied migrations; app boots and passes the DB integration suite against a scratch restore.
- **Rollback:** NONE (forward-only). Protected by the pre-backup; the only reversible failure mode is "apply aborted", which leaves the DB untouched.

### M1 — `add_market_discriminator`

- `CREATE TYPE "Market" AS ENUM ('BINARY','FOREX'); ALTER TABLE "Trade" ADD COLUMN "market" "Market" NOT NULL DEFAULT 'BINARY'; CREATE INDEX "Trade_market_openedAt_idx" ON "Trade"("market", "openedAt");`
- **Compat:** existing rows become BINARY via default; binary write paths untouched; every forex column lives elsewhere.
- **Verify:** `WHERE market <> 'BINARY'` → 0 rows; row-count parity; `SUM(profitLoss)` per account unchanged.
- **Rollback:** `DROP INDEX …; ALTER TABLE "Trade" DROP COLUMN "market"; DROP TYPE "Market";` (no legacy data inside).

### M2 — `create_forex_trade_detail`

- `ForexTradeDetail` table per DB audit §5 (unique FK → Trade, cascade; side, volumeLots, entry/exit, SL/TP, pip snapshot, commission, swap, rMultiple, closeReason, exitAt, instrumentId nullable FK).
- **Compat:** pure CREATE TABLE; Trade row shape unchanged; binary trades simply never get a detail row.
- **Verify:** count(Trade) unchanged; count(ForexTradeDetail)=0; FK orphan check 0.
- **Rollback:** `DROP TABLE "ForexTradeDetail";`.

### M3 — `extend_instrument_spec`

- Nullable columns: contractSize, volumeMin/Max/Step, commissionPerLot, swapLong/Short, digits (+ optional seeding backfill for the 10 watchlist pairs + XAUUSD as config data, executed via seed script — not schema).
- **Compat:** nullable adds only; existing consumer code reads existing fields.
- **Verify:** existing Instrument rows still resolve for market dashboard (snapshot test); new columns NULL-allowed.
- **Rollback:** drop columns.

### M4 — `extend_risk_profile_forex`

- Nullable forex columns + `forexRequireStopLoss Boolean DEFAULT true` on RiskProfile (per DB audit §5). Rules engine ignores them until forex ships, so zero behavior change.
- **Rollback:** drop columns.

### M5 — `extend_account_leverage` + optional `FxRate`

- `TradingAccount.leverage Int?`, `marginCurrency String?`; `FxRate` cache table `(base, quote) unique, rate Decimal, fetchedAt`.
- **Rollback:** drop column/table.

### M6 — `fix_subscription_fk_cascade`

- Replace `Subscription_userId_fkey` RESTRICT with `ON DELETE CASCADE` to match every other FK and eliminate the documented teardown-failure cluster (AGENTS.md:30; historical 172 test failures).
- **Compat:** only affects User deletion; 1:1 relation makes cascade unambiguous. **Verify:** delete a scratch user in staging → subscription row follows. **Rollback:** recreate FK as RESTRICT.

### M7 (optional, last, gated) — precision tightening

- money → NUMERIC(18,2), percent → NUMERIC(7,4). **Gate:** data audit queries prove every value fits (e.g. `SELECT COUNT(*) FROM "Trade" WHERE "payoutPercent" <> ROUND("payoutPercent", 4)` → 0 for all percent columns; scale check on all money columns). Abort if any row would lose precision.
- **Rollback:** widen back (no data loss if the gate passed).

## 3. Dependency graph

```
G0 (backup + CI-DB + retire db push)
 └─ M0 baseline reconcile (forward-only)
     ├─ M1 market discriminator ─ M2 forex detail (needs M1 conceptually, not technically)
     ├─ M3 instrument spec ────── M5 account leverage + FxRate
     ├─ M4 risk profile forex
     ├─ M6 subscription FK (independent)
     └─ M7 precision (independent, last)
```

M1-M6 are mutually independent (all additive) but ship in the listed order for reviewable PRs; M7 runs only after a full data audit.

## 4. Backup strategy (operational, standing)

1. **Pre-migration:** `pg_dump --format=custom --file=<ts>_<migration>.dump` + row-count snapshot file; both stored off-host.
2. **Standing:** nightly `pg_dump` cron (does not exist today — README mentions pg_dump in prose only; add a script in Phase 2).
3. **Restore drill:** once before M0 (G0.1) and after M0.
4. **Retention:** minimum 7 daily + 4 weekly dumps before any destructive-capable operation (M7 is the only one with ALTER TYPE).

## 5. Data-integrity checks (post each migration; SQL snippets)

1. **Row-count parity** for every pre-existing table (snapshot diff = 0).
2. **Balance reconciliation:** per account `SUM("Trade"."profitLoss") + Σ signed transactions + startingBalance == currentBalance` (the app's own invariant, accounts.ts recompute) — unchanged before/after.
3. **Orphan sweep** for each FK touched: Trade→TradingAccount, Trade→User, ForexTradeDetail→Trade, Instrument→(none), Subscription→User → all 0.
4. **Discriminator sanity (M1):** `COUNT(*) FROM "Trade" WHERE "market" IS NULL` → 0; `WHERE market <> 'BINARY'` → 0.
5. **Enum round-trip:** insert/select a probe row into any new enum column in staging.
6. **App-level:** DB integration test suite against a restored dump in scratch (green).

## 6. Execution protocol per migration (Phase 2 SOP)

1. Generate migration locally from schema (no hand-written SQL except M0/M6/M7 which carry reviewed SQL).
2. Verify `prisma migrate diff --from-migrations --to-schema-datamodel` clean afterwards.
3. CI green with postgres service (G0.2).
4. Backup + snapshot on prod.
5. `prisma migrate deploy` (start command already does this in Docker).
6. Post-verification SQL (§5) + smoke: dashboard loads, trade create/close works, balance correct.
7. Update `docs/audit/` follow-on + PROGRESS tracker; only then proceed to the next migration.

## 7. Explicit non-goals for this plan

- No data migration of existing rows into new tables (binary rows stay exactly where they are).
- No column renames/drops/merges; no consolidation of `TradeDirection`.
- No provider switch, no migration tooling replacement (Prisma Migrate stays).
- No multi-tenancy/sharding changes.
