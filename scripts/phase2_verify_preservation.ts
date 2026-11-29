/**
 * Phase 2 — Migration preservation verification (step 4: post-migration).
 * Compares live DB state against the pre-migration snapshot and checks the
 * new-column contract. Run with the NEW client + DATABASE_URL on riskguard.
 */
// Archived verification script; see phase2_seed_baseline.ts for the rationale.
// @ts-expect-error archived pg-embed path is intentionally unresolved here
import postgres from "/home/z/my-project/pg-embed/node_modules/postgres/src/index.js";
import { readFileSync } from "node:fs";

const sql = postgres(process.env.DATABASE_URL!, { onnotice: () => {} });

const before = JSON.parse(
  readFileSync("/home/z/my-project/phase1-audit-logs/phase2-preservation-before.json", "utf8"),
);

let pass = 0,
  fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    fail++;
    console.log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
  }
}

// 1. Row counts identical on every pre-existing table.
const tables = await sql`
  SELECT table_name FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;
const afterCounts: Record<string, number> = {};
for (const { table_name } of tables) {
  const r = await sql.unsafe(`SELECT COUNT(*)::int AS n FROM "${table_name}"`);
  afterCounts[table_name] = r[0].n;
}
for (const [table, n] of Object.entries(before.counts)) {
  check(`row count preserved: ${table}`, afterCounts[table] === n, `${n} → ${afterCounts[table]}`);
}
check(
  "ForexTradeDetail exists and is empty",
  afterCounts["ForexTradeDetail"] === 0,
  `rows=${afterCounts["ForexTradeDetail"]}`,
);
check(
  "new table count = old + 1",
  Object.keys(afterCounts).length === Object.keys(before.counts).length + 1,
);

// 2. Account balances identical.
const balances =
  await sql`SELECT id, "currentBalance"::text AS bal FROM "TradingAccount" ORDER BY id`;
check(
  "account balances preserved byte-identically",
  JSON.stringify(balances) === JSON.stringify(before.balances),
);

// 3. Per-account realized P/L sums identical.
const plSums = await sql`
  SELECT "tradingAccountId", SUM("profitLoss")::text AS sum_pl, COUNT(*)::int AS n
  FROM "Trade" GROUP BY "tradingAccountId" ORDER BY "tradingAccountId"`;
check(
  "per-account Σ profitLoss preserved",
  JSON.stringify(plSums) === JSON.stringify(before.plSums),
);

// 4. Every trade row's legacy fields byte-identical + market backfilled.
const tradeRows = await sql`
  SELECT id, "profitLoss"::text AS pl, "balanceAfter"::text AS walk, "stake"::text AS stake,
         "payoutPercent"::text AS payout, "expiryMinutes" AS expiry,
         "direction" AS dir, "result" AS res, "asset" AS asset, "tags"::text AS tags,
         "openedAt"::text AS opened
  FROM "Trade" ORDER BY id`;
check(
  "trade rows preserved byte-identically (11 fields × N rows)",
  JSON.stringify(tradeRows) === JSON.stringify(before.tradeRows),
  `${tradeRows.length} rows`,
);

const marketDist = await sql`
  SELECT market::text AS m, COUNT(*)::int AS n FROM "Trade" GROUP BY market`;
check(
  "every legacy trade backfilled to BINARY_OPTIONS",
  marketDist.length === 1 &&
    marketDist[0].m === "BINARY_OPTIONS" &&
    marketDist[0].n === before.tradeRows.length,
  JSON.stringify(marketDist),
);

// 5. New columns present; legacy rows carry NULLs (no reinterpretation).
const accountCols = await sql`
  SELECT "market"::text AS m, "leverage", "marginCurrency", "equity" FROM "TradingAccount"`;
check(
  "TradingAccount.market NULL on all legacy accounts",
  accountCols.every(
    (r) => r.m === null && r.leverage === null && r.marginCurrency === null && r.equity === null,
  ),
  `${accountCols.length} accounts`,
);
const profileCols = await sql`SELECT
  "forexRiskPerPositionPercent", "forexMaxTotalOpenRiskPercent", "forexMinMarginLevelPercent",
  "forexMaxLeverage", "forexRequireStopLoss", "forexMaxOpenPositions" FROM "RiskProfile"`;
check(
  "RiskProfile forex columns NULL/default(true) on legacy profiles",
  profileCols.every(
    (r) =>
      r.forexRiskPerPositionPercent === null &&
      r.forexMaxTotalOpenRiskPercent === null &&
      r.forexMinMarginLevelPercent === null &&
      r.forexMaxLeverage === null &&
      r.forexRequireStopLoss === true &&
      r.forexMaxOpenPositions === null,
  ),
  `${profileCols.length} profiles`,
);
const instrCols = await sql`SELECT "contractSize", "volumeMin", "digits" FROM "Instrument"`;
check(
  "Instrument spec columns NULL on legacy rows",
  instrCols.every((r) => r.contractSize === null && r.volumeMin === null && r.digits === null),
);

// 6. FK integrity: no orphaned trades.
const orphans = await sql`
  SELECT COUNT(*)::int AS n FROM "Trade" t LEFT JOIN "TradingAccount" a ON a.id = t."tradingAccountId" WHERE a.id IS NULL`;
check("FK integrity: no orphaned trades", orphans[0].n === 0);
const detailOrphans = await sql`
  SELECT COUNT(*)::int AS n FROM "ForexTradeDetail" d LEFT JOIN "Trade" t ON t.id = d."tradeId" WHERE t.id IS NULL`;
check("FK integrity: no orphaned forex details", detailOrphans[0].n === 0);

// 7. Migration history state (informational).
const migrations = await sql`SELECT COUNT(*)::int AS n FROM "_prisma_migrations"`.catch(() => [
  { n: -1 },
]);
console.log(
  `INFO  _prisma_migrations rows: ${migrations[0].n} (verification DB is baseline-built; production heal = audit plan M0)`,
);

console.log(`\n==== PRESERVATION RESULT: ${pass} passed, ${fail} failed ====`);
process.exitCode = fail > 0 ? 1 : 0;
await sql.end();
