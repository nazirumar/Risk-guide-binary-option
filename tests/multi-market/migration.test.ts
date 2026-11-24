/**
 * Phase 2 — Migration verification tests (pure SQL assertions, no DB).
 *
 * These tests pin the additive-only contract of the Phase 2 migration:
 *   - new enums/columns/tables exist,
 *   - legacy columns are never dropped, renamed or retyped,
 *   - every legacy Trade row is protected by the DEFAULT 'BINARY_OPTIONS',
 *   - the migration lock matches the schema provider.
 *
 * The live apply + data-preservation verification runs against a real
 * Postgres in the Phase 2 verification step (see
 * docs/architecture/PHASE_2_IMPLEMENTATION_REPORT.md §6); CI can run these
 * assertions without any database.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(__dirname, "../..");
// Phase 6: the SQLite-dialect Phase 1/2 migration files could not apply on a
// standard PostgreSQL build (DATETIME / PRAGMA / DEFAULT [] syntax), so the
// whole chain was consolidated into ONE Prisma-generated PG migration
// (20261124150000_phase6_consolidated) covering phases 1-6 additively.
const migrationDir = path.join(repoRoot, "prisma/migrations/20261124150000_phase6_consolidated");
const migrationPath = path.join(migrationDir, "migration.sql");

describe("Phase 2 migration file", () => {
  const exists = existsSync(migrationPath);
  const sql = exists ? readFileSync(migrationPath, "utf8") : "";

  it("exists on disk", () => {
    expect(exists).toBe(true);
  });

  it.skipIf(!exists)("creates the Market enum with both Phase 2 markets", () => {
    expect(sql).toContain('CREATE TYPE "Market" AS ENUM');
    expect(sql).toContain("'BINARY_OPTIONS'");
    expect(sql).toContain("'FOREX'");
  });

  it.skipIf(!exists)("creates the ForexDirection enum", () => {
    expect(sql).toContain('CREATE TYPE "ForexDirection" AS ENUM');
    expect(sql).toContain("'LONG'");
    expect(sql).toContain("'SHORT'");
  });

  it.skipIf(!exists)(
    "defines Trade.market NOT NULL DEFAULT 'BINARY_OPTIONS' — every row (legacy or new) defaults to binary",
    () => {
      // Consolidated migration (Phase 6) creates the column at table birth;
      // the original backfill guarantee holds through the same DEFAULT.
      expect(sql).toMatch(/"market" "Market" NOT NULL DEFAULT 'BINARY_OPTIONS'/);
    },
  );

  it.skipIf(!exists)("creates the ForexTradeDetail side table with correct precision", () => {
    expect(sql).toContain('CREATE TABLE "ForexTradeDetail"');
    expect(sql).toContain('"volumeLots" DECIMAL(12,2)');
    expect(sql).toContain('"entryPrice" DECIMAL(18,8)');
    expect(sql).toContain('"commission" DECIMAL(18,2)');
  });

  it.skipIf(!exists)(
    "forex detail FK cascades on trade delete; instrument link is SET NULL",
    () => {
      expect(sql).toMatch(/FOREIGN KEY \("tradeId"\) REFERENCES "Trade"\("id"\) ON DELETE CASCADE/);
      expect(sql).toMatch(
        /FOREIGN KEY \("instrumentId"\) REFERENCES "Instrument"\("id"\) ON DELETE SET NULL/,
      );
    },
  );

  it.skipIf(!exists)("adds the market analytics index on Trade", () => {
    expect(sql).toContain('CREATE INDEX "Trade_market_openedAt_idx"');
  });

  it.skipIf(!exists)("is strictly ADDITIVE — nothing destructive anywhere", () => {
    const destructive = [
      /DROP\s+TABLE/i,
      /DROP\s+COLUMN/i,
      /DROP\s+TYPE/i,
      /DROP\s+INDEX/i,
      /RENAME\s+TO/i,
      /ALTER\s+COLUMN\s+\S+\s+TYPE/i,
      /DROP\s+NOT\s+NULL/i,
      /SET\s+DATA\s+TYPE/i,
      /TRUNCATE/i,
      /DELETE\s+FROM/i,
      /UPDATE\s+"/,
    ];
    for (const pattern of destructive) {
      expect(sql).not.toMatch(pattern);
    }
  });

  it.skipIf(!exists)("never touches legacy columns beyond adding new ones", () => {
    // Only ADD COLUMN statements may appear for ALTER TABLE.
    const alterStatements = sql.split("\n").filter((l) => l.includes("ALTER TABLE"));
    for (const line of alterStatements) {
      expect(line).toMatch(/ADD COLUMN|ADD CONSTRAINT/);
    }
  });

  it("migration lock matches the schema provider (postgresql)", () => {
    const lock = readFileSync(path.join(repoRoot, "prisma/migrations/migration_lock.toml"), "utf8");
    expect(lock).toContain('provider = "postgresql"');
  });
});
