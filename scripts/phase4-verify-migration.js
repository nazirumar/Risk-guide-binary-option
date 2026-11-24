/* eslint-disable @typescript-eslint/no-require-imports */
/* Standalone Phase 4 verification script (CommonJS by design). */
/* Phase 4 migration verification: preservation counts + new tables/columns. */
const { PrismaClient } = require("@prisma/client");
const p = new PrismaClient();

async function main() {
  const counts = await p.$queryRawUnsafe(
    `SELECT (SELECT COUNT(*) FROM "Trade") AS trades, (SELECT COUNT(*) FROM "User") AS users,
            (SELECT COUNT(*) FROM "TradingAccount") AS accounts,
            (SELECT COUNT(*) FROM "ForexRiskProfile") AS fx_profiles,
            (SELECT COUNT(*) FROM "ForexRiskEvent") AS fx_events,
            (SELECT COUNT(*) FROM "AccountEquitySnapshot") AS snapshots`,
  );
  console.log(
    "preservation counts:",
    JSON.stringify(counts[0], (k, v) => (typeof v === "bigint" ? Number(v) : v)),
  );

  const cols = await p.$queryRawUnsafe(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_name IN ('ForexRiskProfile','ForexRiskEvent','AccountEquitySnapshot')
     ORDER BY table_name, ordinal_position`,
  );
  console.log("new columns:", cols.length);
  const idx = await p.$queryRawUnsafe(
    `SELECT indexname FROM pg_indexes WHERE tablename IN ('ForexRiskProfile','ForexRiskEvent','AccountEquitySnapshot')`,
  );
  console.log("indexes on new tables:", idx.map((r) => r.indexname).join(", "));
  const applied = await p.$queryRawUnsafe(
    `SELECT migration_name, finished_at IS NOT NULL AS done FROM _prisma_migrations ORDER BY migration_name`,
  );
  console.log("migrations:", applied.map((r) => `${r.migration_name}:${r.done}`).join(" | "));
}

main().finally(() => p.$disconnect());
