/**
 * Phase 2 — Migration preservation verification (steps 1+2).
 *
 * Seeds a realistic binary-options dataset into the LOCAL verification DB
 * (`riskguard`) using the PRE-Phase-2 Prisma client, then snapshots row
 * counts + balance checksums to JSON. The migration SQL is applied AFTER this
 * script runs (step 3), and step 4 re-measures and diffs.
 *
 * Run with DATABASE_URL=postgresql://postgres@127.0.0.1:5433/riskguard
 * and the OLD schema client generated (prisma generate --schema /tmp/pre-phase2.prisma).
 */
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import { writeFileSync } from "node:fs";
// Archived verification script: this absolute path only exists on the original
// Linux authoring machine. It is never imported by the running application.
// @ts-expect-error archived pg-embed path is intentionally unresolved here
import postgres from "/home/z/my-project/pg-embed/node_modules/postgres/src/index.js";

const prisma = new PrismaClient();
const sql = postgres(process.env.DATABASE_URL!, { onnotice: () => {} });

async function main() {
  // Wipe for idempotency.
  await prisma.user.deleteMany({});

  const pass = await argon2.hash("test-pass");
  const u1 = await prisma.user.create({
    data: {
      email: "preserve-1@test.local",
      name: "Preserve One",
      passwordHash: pass,
      emailVerified: new Date("2026-01-01"),
      isOnboarded: true,
      timezone: "UTC",
      baseCurrency: "USD",
    },
  });
  const u2 = await prisma.user.create({
    data: {
      email: "preserve-2@test.local",
      name: "Preserve Two",
      passwordHash: pass,
      emailVerified: new Date("2026-01-01"),
      isOnboarded: true,
      timezone: "UTC",
      baseCurrency: "USD",
    },
  });

  const acc1 = await prisma.tradingAccount.create({
    data: {
      userId: u1.id,
      name: "Deriv Demo",
      broker: "Deriv",
      currency: "USD",
      type: "DEMO",
      startingBalance: "1000",
      currentBalance: "1123.25",
      highWaterMark: "1150",
    },
  });
  const acc2 = await prisma.tradingAccount.create({
    data: {
      userId: u1.id,
      name: "Deriv Real",
      broker: "Deriv",
      currency: "USD",
      type: "REAL",
      startingBalance: "5000",
      currentBalance: "4932.10",
    },
  });
  const accB = await prisma.tradingAccount.create({
    data: {
      userId: u2.id,
      name: "Pocket Option",
      broker: "PO",
      currency: "EUR",
      type: "REAL",
      startingBalance: "800",
      currentBalance: "845.00",
    },
  });

  // Transactions on acc1.
  await prisma.transaction.createMany({
    data: [
      {
        tradingAccountId: acc1.id,
        type: "DEPOSIT",
        amount: "500",
        note: "top-up",
        occurredAt: new Date("2026-02-01T09:00:00Z"),
      },
      {
        tradingAccountId: acc1.id,
        type: "WITHDRAWAL",
        amount: "200",
        occurredAt: new Date("2026-02-05T09:00:00Z"),
      },
      {
        tradingAccountId: acc1.id,
        type: "BONUS",
        amount: "25",
        occurredAt: new Date("2026-02-06T09:00:00Z"),
      },
      {
        tradingAccountId: acc1.id,
        type: "ADJUSTMENT",
        amount: "-12.5",
        note: "swap fix",
        occurredAt: new Date("2026-02-07T09:00:00Z"),
      },
    ],
  });

  // Trades on acc1: 5 closed (3W/1L/1T) + 1 OPEN, with balanceAfter walk values.
  const trades: {
    asset: string;
    direction: "CALL" | "PUT";
    stake: string;
    payoutPercent: string;
    expiryMinutes: number;
    result: "WIN" | "LOSS" | "TIE" | "OPEN";
    profitLoss: string;
    openedAt: Date;
    closedAt: Date | null;
    balanceAfter: string | null;
    tags: string[];
  }[] = [
    {
      asset: "EUR/USD (OTC)",
      direction: "CALL",
      stake: "50",
      payoutPercent: "0.85",
      expiryMinutes: 5,
      result: "WIN",
      profitLoss: "42.50",
      openedAt: new Date("2026-02-01T10:00:00Z"),
      closedAt: new Date("2026-02-01T10:05:00Z"),
      balanceAfter: "1042.50",
      tags: ["breakout"],
    },
    {
      asset: "GBP/JPY",
      direction: "PUT",
      stake: "75",
      payoutPercent: "0.80",
      expiryMinutes: 15,
      result: "LOSS",
      profitLoss: "-75",
      openedAt: new Date("2026-02-01T11:00:00Z"),
      closedAt: new Date("2026-02-01T11:15:00Z"),
      balanceAfter: "967.50",
      tags: [],
    },
    {
      asset: "USD/CHF",
      direction: "CALL",
      stake: "30",
      payoutPercent: "0.87",
      expiryMinutes: 5,
      result: "WIN",
      profitLoss: "26.10",
      openedAt: new Date("2026-02-02T10:00:00Z"),
      closedAt: new Date("2026-02-02T10:05:00Z"),
      balanceAfter: "993.60",
      tags: ["trend"],
    },
    {
      asset: "EUR/USD (OTC)",
      direction: "PUT",
      stake: "100",
      payoutPercent: "0.85",
      expiryMinutes: 5,
      result: "TIE",
      profitLoss: "0",
      openedAt: new Date("2026-02-03T10:00:00Z"),
      closedAt: new Date("2026-02-03T10:05:00Z"),
      balanceAfter: "993.60",
      tags: [],
    },
    {
      asset: "XAU/USD",
      direction: "CALL",
      stake: "60",
      payoutPercent: "0.82",
      expiryMinutes: 30,
      result: "WIN",
      profitLoss: "49.20",
      openedAt: new Date("2026-02-04T14:00:00Z"),
      closedAt: new Date("2026-02-04T14:30:00Z"),
      balanceAfter: "1042.80",
      tags: ["gold", "news"],
    },
    {
      asset: "GBP/USD",
      direction: "CALL",
      stake: "80.45",
      payoutPercent: "0.86",
      expiryMinutes: 10,
      result: "OPEN",
      profitLoss: "0",
      openedAt: new Date("2026-02-10T10:00:00Z"),
      closedAt: null,
      balanceAfter: null,
      tags: [],
    },
  ];
  for (const t of trades) {
    await prisma.trade.create({ data: { ...t, tradingAccountId: acc1.id, userId: u1.id } });
  }
  // A trade with statement-import provenance + a strategy.
  const strategy = await prisma.strategy.create({
    data: { userId: u1.id, name: "London Breakout", isActive: true },
  });
  await prisma.trade.create({
    data: {
      tradingAccountId: acc2.id,
      userId: u1.id,
      strategyId: strategy.id,
      asset: "EUR/USD",
      direction: "PUT",
      stake: "67.90",
      payoutPercent: "0.84",
      expiryMinutes: 5,
      result: "LOSS",
      profitLoss: "-67.90",
      openedAt: new Date("2026-02-08T09:00:00Z"),
      closedAt: new Date("2026-02-08T09:05:00Z"),
      balanceAfter: "4932.10",
      source: "CSV",
      externalId: "row-42",
      tags: ["imported"],
    },
  });

  await prisma.riskProfile.create({
    data: {
      userId: u1.id,
      tradingAccountId: acc1.id,
      riskPerTradePercent: "2",
      maxDailyLossPercent: "6",
      maxTradesPerDay: 10,
      maxConsecutiveLosses: 3,
      cooldownMinutes: 15,
      maxOpenTrades: 3,
      weeklyLossLimitPercent: "10",
    },
  });
  await prisma.stakingPlan.create({
    data: {
      userId: u1.id,
      name: "Flat 2%",
      method: "FIXED_PERCENT",
      config: { method: "FIXED_PERCENT", percent: 0.02 },
      isDefault: true,
    },
  });
  await prisma.tradingSession.create({
    data: {
      userId: u1.id,
      tradingAccountId: acc1.id,
      startedAt: new Date("2026-02-01T09:30:00Z"),
      endedAt: new Date("2026-02-01T11:30:00Z"),
      startBalance: "1000",
      endBalance: "967.50",
      mood: "FOCUSED",
    },
  });
  await prisma.goal.create({
    data: {
      userId: u1.id,
      type: "DAILY",
      targetAmount: "50",
      startDate: new Date("2026-02-02"),
      endDate: new Date("2026-02-02T23:59:59Z"),
    },
  });
  await prisma.lockout.create({
    data: {
      userId: u1.id,
      reason: "DAILY_LOSS",
      startedAt: new Date("2026-02-01T12:00:00Z"),
      expiresAt: new Date("2026-02-01T13:00:00Z"),
    },
  });
  await prisma.notification.create({
    data: {
      userId: u1.id,
      type: "RISK_WARNING",
      title: "Daily loss at 80%",
      body: "You are near the daily loss limit.",
    },
  });
  await prisma.auditLog.create({
    data: { userId: u1.id, action: "TRADE_OPENED", entity: "Trade", entityId: "seed-1", meta: {} },
  });
  await prisma.balanceCheck.create({
    data: {
      userId: u1.id,
      tradingAccountId: acc1.id,
      appBalance: "1123.25",
      brokerBalance: "1123.25",
      difference: "0",
      resolution: "MATCHED",
      checkedAt: new Date("2026-02-09T10:00:00Z"),
    },
  });
  await prisma.withdrawalRule.create({
    data: {
      userId: u1.id,
      tradingAccountId: acc2.id,
      type: "PERCENT_OF_PROFIT",
      value: "50",
      frequency: "WEEKLY",
      baseline: "STARTING_BALANCE",
    },
  });
  await prisma.tiltEvent.create({
    data: {
      userId: u1.id,
      score: "65",
      level: "CAUTION",
      signals: [{ signal: "rapidRetrade", weight: 20, detail: "re-entered within 1 min" }],
      createdAt: new Date("2026-02-02T10:10:00Z"),
    },
  });

  // ── Snapshot ──────────────────────────────────────────────────────────────
  const tables = await sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name`;
  const counts: Record<string, number> = {};
  for (const { table_name } of tables) {
    const r = await sql.unsafe(`SELECT COUNT(*)::int AS n FROM "${table_name}"`);
    counts[table_name] = r[0].n;
  }
  const balances = await sql`
    SELECT id, "currentBalance"::text AS bal FROM "TradingAccount" ORDER BY id`;
  const plSums = await sql`
    SELECT "tradingAccountId", SUM("profitLoss")::text AS sum_pl, COUNT(*)::int AS n
    FROM "Trade" GROUP BY "tradingAccountId" ORDER BY "tradingAccountId"`;
  const tradeRows = await sql`
    SELECT id, "profitLoss"::text AS pl, "balanceAfter"::text AS walk, "stake"::text AS stake,
           "payoutPercent"::text AS payout, "expiryMinutes" AS expiry,
           "direction" AS dir, "result" AS res, "asset" AS asset, "tags"::text AS tags,
           "openedAt"::text AS opened
    FROM "Trade" ORDER BY id`;
  const fx = await sql`SELECT COUNT(*)::int AS n FROM "ForexTradeDetail"`.catch(() => [{ n: -1 }]);

  const snapshot = {
    snapshotAt: new Date().toISOString(),
    db: "riskguard (local verification)",
    counts,
    balances,
    plSums,
    tradeRows,
    forexTradeDetailRows: fx[0].n,
  };
  writeFileSync(
    "/home/z/my-project/phase1-audit-logs/phase2-preservation-before.json",
    JSON.stringify(snapshot, null, 2),
  );
  console.log(
    "seeded + snapshot written. tables:",
    Object.keys(counts).length,
    "trades:",
    counts["Trade"],
    "accounts:",
    counts["TradingAccount"],
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await sql.end();
  });
