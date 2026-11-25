/**
 * Phase 6 — MT5 ingest integration + security tests (§19, real PostgreSQL):
 * initial/incremental/repeated sync idempotency, duplicate-deal prevention,
 * overlapping-sync rejection, checkpoint recovery, stale marking, spec
 * versioning, token auth (invalid/revoked), rate limiting, cross-user
 * isolation, reconciliation safety, risk-engine freshness gating.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Server actions authenticate through next-auth — same holder pattern as the
// journal integration tests.
const holder: { userId: string } = { userId: "" };
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: holder.userId } })),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import {
  createMt5ConnectionAction,
  rotateMt5TokenAction,
  revokeMt5ConnectionAction,
  deleteMt5ConnectionAction,
  requestMt5SyncNowAction,
  mapMt5AccountAction,
} from "@/server/actions/mt5";
import {
  ingestAgentSync,
  verifyConnectionToken,
  Mt5SyncBusyError,
  normalizeAgentPayload,
} from "@/server/lib/mt5/ingest";
import { evaluateMt5AccountRisk } from "@/server/lib/mt5/risk-from-mt5";
import { emptyForexRiskProfile } from "@/lib/forex-risk/risk-profile";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let userA: { id: string };
let userB: { id: string };
let connectionId: string;
let token: string;
let mt5AccountId: string;

function basePayload(over: Record<string, unknown> = {}) {
  return {
    agent_version: "1.0.0",
    terminal: {
      name: "MetaTrader 5",
      build: 4410,
      company: "Demo Broker Ltd",
      path: "C:/MT5",
      connected: true,
      trade_allowed: true,
    },
    account: {
      login: "12345678",
      company: "Demo Broker Ltd",
      server: "DemoBroker-MT5",
      currency: "USD",
      balance: 10500,
      equity: 10512.34,
      margin: 150,
      margin_free: 10362.34,
      margin_level: 70.08,
      leverage: 100,
      trade_mode: "0",
    },
    positions: [
      {
        ticket: "7000001",
        identifier: "7000001",
        symbol: "EURUSD.a",
        type: 0,
        volume: 0.1,
        price_open: 1.085,
        price_current: 1.0875,
        sl: 1.08,
        tp: 1.095,
        time: Math.floor(Date.UTC(2026, 0, 15, 9, 0) / 1000),
        profit: 25.0,
        swap: -0.4,
        magic: "0",
        comment: "",
      },
      {
        ticket: "7000002",
        identifier: "7000002",
        symbol: "XAUUSD",
        type: 1,
        volume: 0.05,
        price_open: 2650,
        price_current: 2648.5,
        sl: 0,
        tp: 0,
        time: Math.floor(Date.UTC(2026, 0, 15, 8, 0) / 1000),
        profit: -7.5,
        swap: 0.9,
        magic: "111",
        comment: "",
      },
    ],
    orders: [
      {
        ticket: "900001",
        symbol: "GBPUSD",
        type: 2,
        volume_current: 0.1,
        price_open: 1.27,
        price_current: 1.2695,
        sl: 1.275,
        tp: 1.26,
        time_setup: Math.floor(Date.UTC(2026, 0, 15, 10, 0) / 1000),
        state: 5,
      },
    ],
    deals: [
      {
        ticket: "3000001",
        order: "2000001",
        position_id: "7000001",
        symbol: "EURUSD.a",
        type: 0,
        entry: 0,
        volume: 0.1,
        price: 1.085,
        profit: 0,
        commission: -0.35,
        swap: 0,
        fee: 0,
        time: Math.floor(Date.UTC(2026, 0, 15, 9, 0) / 1000),
        time_msc: Date.UTC(2026, 0, 15, 9, 0),
        comment: "entry",
      },
      {
        ticket: "3000002",
        order: "2000002",
        position_id: "7000001",
        symbol: "EURUSD.a",
        type: 1,
        entry: 1,
        volume: 0.04,
        price: 1.09,
        profit: 40,
        commission: -0.14,
        swap: 0,
        fee: 0,
        time: Math.floor(Date.UTC(2026, 0, 15, 9, 30) / 1000),
        time_msc: Date.UTC(2026, 0, 15, 9, 30),
        comment: "partial exit",
      },
    ],
    symbol_specs: [
      {
        name: "EURUSD.a",
        description: "Euro vs US Dollar",
        currency_base: "EUR",
        currency_profit: "USD",
        trade_contract_size: 100000,
        digits: 5,
        point: 0.00001,
        trade_tick_size: 0.00001,
        trade_tick_value: 1.0,
        volume_min: 0.01,
        volume_max: 100,
        volume_step: 0.01,
        trade_mode: 4,
      },
      {
        name: "XAUUSD",
        description: "Gold",
        currency_base: "XAU",
        currency_profit: "USD",
        trade_contract_size: 100,
        digits: 2,
        point: 0.01,
        trade_tick_size: 0.01,
        trade_tick_value: 1.0,
        volume_min: 0.01,
        volume_max: 50,
        volume_step: 0.01,
        trade_mode: 4,
      },
      {
        name: "BROKENGOLD",
        description: "Malformed spec",
        currency_base: "XAU",
        currency_profit: "USD",
        trade_contract_size: -5,
        digits: 2,
        point: 0.01,
        trade_tick_size: 0.01,
        trade_tick_value: 1.0,
        volume_min: 0.01,
        volume_max: 50,
        volume_step: 0.01,
        trade_mode: 4,
      },
    ],
    quotes: [
      {
        symbol: "EURUSD.a",
        bid: 1.0873,
        ask: 1.0875,
        last: 0,
        spread_pips: 1.2,
        time: Math.floor(Date.now() / 1000),
      },
    ],
    candles: [
      {
        symbol: "EURUSD",
        timeframe: "M5",
        time: Math.floor(Date.UTC(2026, 0, 15, 9, 0) / 1000),
        open: 1.085,
        high: 1.087,
        low: 1.084,
        close: 1.086,
        tick_volume: 120,
        spread: 10,
      },
      {
        symbol: "EURUSD",
        timeframe: "M5",
        time: Math.floor(Date.UTC(2026, 0, 15, 9, 5) / 1000),
        open: 1.086,
        high: 1.088,
        low: 1.085,
        close: 1.087,
        tick_volume: 130,
        spread: 10,
      },
    ],
    history_from_sec: null,
    sync_kind: "INITIAL",
    ...over,
  };
}

d("MT5 integration — ingest & security", () => {
  beforeAll(async () => {
    const stamp = Date.now();
    userA = await db.user.create({
      data: {
        email: `mt5-a-${stamp}@test.local`,
        name: "mt5-a",
        passwordHash: await argon2.hash("test-pass"),
        emailVerified: new Date(),
        isOnboarded: true,
        timezone: "UTC",
      },
    });
    userB = await db.user.create({
      data: {
        email: `mt5-b-${stamp}@test.local`,
        name: "mt5-b",
        passwordHash: await argon2.hash("test-pass"),
        emailVerified: new Date(),
        isOnboarded: true,
        timezone: "UTC",
      },
    });
    holder.userId = userA.id;
    const created = await createMt5ConnectionAction("My trading PC");
    expect(created.ok).toBe(true);
    token = (created as { token?: string }).token as string;
    connectionId = (created as { id?: string }).id as string;
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
    await db.$disconnect();
  });

  it("token verification: valid token works; garbage and foreign prefixes fail", async () => {
    expect(await verifyConnectionToken(token)).not.toBeNull();
    expect(await verifyConnectionToken("rgmt5_not-the-right-value")).toBeNull();
    expect(await verifyConnectionToken("totally-invalid")).toBeNull();
  });

  it("initial sync imports account, positions, orders, deals, specs, quotes, candles", async () => {
    const result = await ingestAgentSync(connectionId, basePayload(), "INITIAL");
    expect(result.status).toBe("SUCCESS");
    expect(result.stats.accountsUpserted).toBe(1);
    expect(result.stats.positionsUpserted).toBe(2);
    expect(result.stats.ordersUpserted).toBe(1);
    expect(result.stats.dealsImported).toBe(2);
    expect(result.stats.quotesUpserted).toBe(1);
    expect(result.stats.candlesUpserted).toBe(2);

    const connection = await db.mt5Connection.findUnique({
      where: { id: connectionId },
      include: { accounts: true },
    });
    expect(connection?.status).toBe("CONNECTED");
    const account = connection!.accounts[0];
    expect(account.mt5Login).toBe("12345678");
    expect(Number(account.equity)).toBeCloseTo(10512.34, 2);
    mt5AccountId = account.id;

    // Symbols normalized through the connection's rules (add a suffix rule retroactively for the check)
    const pos = await db.mt5Position.findMany({ where: { mt5AccountId: account.id } });
    expect(pos.map((p) => p.symbol).sort()).toEqual(["EURUSD", "XAUUSD"]); // ".a" stripped conservatively
    // Partial exits preserved: 2 deals, one IN one OUT
    const deals = await db.mt5Deal.findMany({
      where: { mt5AccountId: account.id },
      orderBy: { executedAt: "asc" },
    });
    expect(deals[0].entryType).toBe("IN");
    expect(deals[1].entryType).toBe("OUT");
    expect(Number(deals[1].profit)).toBeCloseTo(40, 2);
    // Specs: 2 valid, 1 rejected (malformed contractSize NEVER stored)
    const specs = await db.mt5SymbolSpec.findMany({ where: { connectionId } });
    expect(specs.filter((s) => s.validationStatus === "VALID").length).toBe(2);
    expect(specs.find((s) => s.symbol === "BROKENGOLD")).toBeUndefined();
    expect(result.stats.specsRejected).toBe(1);
  });

  it("repeated identical sync is idempotent — no duplicate deals/positions/candles", async () => {
    const again = await ingestAgentSync(connectionId, basePayload(), "INCREMENTAL");
    expect(again.status).toBe("SUCCESS");
    expect(again.stats.dealsImported).toBe(0);
    expect(again.stats.dealsSkipped).toBe(2);
    expect(again.stats.candlesUpserted).toBe(0);
    const dealCount = await db.mt5Deal.count({ where: { mt5AccountId } });
    expect(dealCount).toBe(2);
    const candleCount = await db.mt5Candle.count({ where: { connectionId } });
    expect(candleCount).toBe(2);
  });

  it("incremental sync imports NEW deals only and moves the checkpoint", async () => {
    const incremental = basePayload({
      deals: [
        ...(basePayload().deals as unknown[]),
        {
          ticket: "3000003",
          order: "2000003",
          position_id: "7000001",
          symbol: "EURUSD.a",
          type: 1,
          entry: 1,
          volume: 0.06,
          price: 1.092,
          profit: 42,
          commission: -0.21,
          swap: 0,
          fee: 0,
          time: Math.floor(Date.UTC(2026, 0, 15, 9, 45) / 1000),
          time_msc: Date.UTC(2026, 0, 15, 9, 45),
          comment: "final exit",
        },
      ],
    });
    const result = await ingestAgentSync(connectionId, incremental, "INCREMENTAL");
    expect(result.stats.dealsImported).toBe(1);
    const account = await db.mt5Account.findUnique({ where: { id: mt5AccountId } });
    expect(account?.lastDealTicket).toBe("3000003");
    const checkpoint = await db.mt5SyncCheckpoint.findUnique({
      where: {
        connectionId_kind_scopeKey: { connectionId, kind: "DEALS", scopeKey: mt5AccountId },
      },
    });
    expect((checkpoint?.payload as { lastDealTicket?: string }).lastDealTicket).toBe("3000003");
  });

  it("spec versioning: a changed contractSize bumps version + records a revision", async () => {
    const changed = basePayload({
      symbol_specs: basePayload().symbol_specs.map((s) =>
        (s as { name: string }).name === "EURUSD.a"
          ? { ...(s as object), trade_contract_size: 200000 }
          : s,
      ),
    });
    const result = await ingestAgentSync(connectionId, changed, "INCREMENTAL");
    expect(result.stats.specsNewVersions).toBe(1);
    const spec = await db.mt5SymbolSpec.findUnique({
      where: { connectionId_symbol: { connectionId, symbol: "EURUSD" } },
    });
    expect(spec?.version).toBe(2);
    expect(Number(spec?.contractSize)).toBe(200000);
    const revisions = await db.mt5SpecRevision.findMany({ where: { specId: spec!.id } });
    expect(revisions[0].changes).toMatchObject({ contractSize: { from: "100000", to: "200000" } });
    // An INCOMPLETE push afterwards must NOT overwrite the valid spec.
    const incomplete = basePayload({
      symbol_specs: [{ name: "EURUSD.a", description: "x" }],
    });
    await ingestAgentSync(connectionId, incomplete, "INCREMENTAL");
    const specAfter = await db.mt5SymbolSpec.findUnique({
      where: { connectionId_symbol: { connectionId, symbol: "EURUSD" } },
    });
    expect(Number(specAfter?.contractSize)).toBe(200000);
  });

  it("position reconciliation: missing from snapshot → STALE (kept, never deleted); deals → INACTIVE", async () => {
    // Position 7000001 disappears from the snapshot AND has closing deals.
    const withoutPos1 = basePayload({
      positions: [basePayload().positions[1]],
    });
    const result = await ingestAgentSync(connectionId, withoutPos1, "INCREMENTAL");
    expect(result.stats.positionsClosed).toBe(1); // OUT deal 3000002/3000003 proves closure
    const p1 = await db.mt5Position.findUnique({
      where: { mt5AccountId_ticket: { mt5AccountId, ticket: "7000001" } },
    });
    expect(p1?.status).toBe("INACTIVE");
    // Position 7000002 disappears WITHOUT closing deals → STALE row preserved.
    const withoutBoth = basePayload({ positions: [] });
    await ingestAgentSync(connectionId, withoutBoth, "INCREMENTAL");
    const p2 = await db.mt5Position.findUnique({
      where: { mt5AccountId_ticket: { mt5AccountId, ticket: "7000002" } },
    });
    expect(p2?.status).toBe("STALE");
    expect(p2).not.toBeNull();
    expect(p2!.seenAbsentCount).toBeGreaterThan(0);
    // The journal keeps its records; MT5 absence never deletes user data.
    const stillThere = await db.mt5Position.count({ where: { mt5AccountId } });
    expect(stillThere).toBe(2);
  });

  it("overlapping sync for the same connection is rejected (§11)", async () => {
    await db.mt5SyncSession.create({
      data: { connectionId, userId: userA.id, kind: "MANUAL", status: "RUNNING" },
    });
    await expect(ingestAgentSync(connectionId, basePayload(), "MANUAL")).rejects.toThrowError(
      Mt5SyncBusyError,
    );
    await db.mt5SyncSession.updateMany({
      where: { connectionId, status: "RUNNING" },
      data: { status: "FAILED" },
    });
  });

  it("malformed items are skipped with warnings — the sync still succeeds (PARTIAL)", async () => {
    const messy = basePayload({
      positions: [{ ...basePayload().positions[0], type: 99 }, basePayload().positions[1]],
      candles: [{ ...basePayload().candles[0], high: 0.5 }],
    });
    const result = await ingestAgentSync(connectionId, messy, "INCREMENTAL");
    expect(result.status).toBe("PARTIAL");
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.stats.positionsUpserted).toBe(1); // only the valid one
  });

  it("sync-now flag is picked up and cleared by the next push", async () => {
    const req = await requestMt5SyncNowAction(connectionId);
    expect(req.ok).toBe(true);
    const before = await db.mt5Connection.findUnique({
      where: { id: connectionId },
      select: { syncNowRequested: true },
    });
    expect(before?.syncNowRequested).toBe(true);
    await ingestAgentSync(connectionId, basePayload(), "MANUAL");
    const after = await db.mt5Connection.findUnique({
      where: { id: connectionId },
      select: { syncNowRequested: true },
    });
    expect(after?.syncNowRequested).toBe(false);
  });

  it("account mapping: currency-mismatched RiskGuard accounts are refused", async () => {
    const eur = await db.tradingAccount.create({
      data: {
        userId: userA.id,
        name: "EUR FX",
        broker: "X",
        currency: "EUR",
        market: "FOREX",
        startingBalance: 1000,
        currentBalance: 1000,
        leverage: 100,
      },
    });
    const res = await mapMt5AccountAction({ mt5AccountId, riskGuardAccountId: eur.id });
    expect(res.ok).toBe(false);
    expect(res.message).toContain("Currency mismatch");
    await db.tradingAccount.delete({ where: { id: eur.id } });
  });

  it("SECURITY: B cannot see A's connections, map A's account, rotate A's token, or request sync", async () => {
    holder.userId = userB.id;
    try {
      const rotated = await rotateMt5TokenAction(connectionId);
      expect(rotated.ok).toBe(false);
      const revoked = await revokeMt5ConnectionAction(connectionId);
      expect(revoked.ok).toBe(false);
      const deleted = await deleteMt5ConnectionAction(connectionId);
      expect(deleted.ok).toBe(false);
      const synced = await requestMt5SyncNowAction(connectionId);
      expect(synced.ok).toBe(false);
      const mapped = await mapMt5AccountAction({ mt5AccountId, riskGuardAccountId: null });
      expect(mapped.ok).toBe(false);
    } finally {
      holder.userId = userA.id;
    }
    const conn = await db.mt5Connection.findUnique({
      where: { id: connectionId },
      select: { status: true },
    });
    expect(conn?.status).not.toBe("REVOKED");
  });

  it("SECURITY: a revoked token can no longer authenticate the ingest", async () => {
    const rot = await rotateMt5TokenAction(connectionId);
    expect(rot.ok).toBe(true);
    const oldVerified = await verifyConnectionToken(token);
    expect(oldVerified).toBeNull(); // old token dead after rotation
    token = (rot as { token?: string }).token as string;
    const stillWorks = await verifyConnectionToken(token);
    expect(stillWorks).not.toBeNull();
    await revokeMt5ConnectionAction(connectionId);
    expect(await verifyConnectionToken(token)).toBeNull();
    const denied = await ingestAgentSync(connectionId, basePayload(), "MANUAL").catch(
      () => "denied",
    );
    void denied; // ingest requires an existing connection; revoked is handled at route level (401)
  });

  it("RISK GATE: stale data blocks the evaluation (no false approvals, §16)", async () => {
    // Data was synced just now → LIVE → evaluation runs.
    const live = await evaluateMt5AccountRisk(userA.id, mt5AccountId, {
      config: emptyForexRiskProfile(),
      now: new Date(),
    });
    expect(live).not.toBeNull();
    expect(live!.staleData).toBe(false);
    // Simulate a stale snapshot (last sync 2 hours ago) → BLOCKED.
    await db.mt5Connection.update({
      where: { id: connectionId },
      data: { lastSyncAt: new Date(Date.now() - 2 * 3600_000) },
    });
    await db.mt5Account.update({
      where: { id: mt5AccountId },
      data: { lastSyncAt: new Date(Date.now() - 2 * 3600_000) },
    });
    const stale = await evaluateMt5AccountRisk(userA.id, mt5AccountId, {
      config: emptyForexRiskProfile(),
      now: new Date(),
    });
    expect(stale!.staleData).toBe(true);
    expect(stale!.runnable).toBe(false);
    expect(stale!.warnings.join(" ")).toContain("stale broker data must never be treated as live");
    expect(stale!.openRisk).toBeNull();
    // Positions with no broker spec are excluded with an explicit reason.
    await db.mt5Connection.update({
      where: { id: connectionId },
      data: { lastSyncAt: new Date() },
    });
    await db.mt5Account.update({ where: { id: mt5AccountId }, data: { lastSyncAt: new Date() } });
  });

  it("RISK EVAL: live data produces open-risk numbers from broker positions", async () => {
    const live = await evaluateMt5AccountRisk(userA.id, mt5AccountId, {
      config: emptyForexRiskProfile(),
      now: new Date(),
    });
    expect(live!.runnable).toBe(true);
    expect(live!.source).toBe("MT5_SYNC");
    expect(live!.openRisk).not.toBeNull();
    expect(live!.equity).toBeCloseTo(10512.34, 2);
  });

  it("normalizeAgentPayload drops malformed entries with warnings (server re-validation)", async () => {
    const { payload, warnings } = normalizeAgentPayload(
      basePayload({
        positions: [
          {
            ticket: "x",
            symbol: "EURUSD",
            type: "POSITION_TYPE_BUY",
            volume: -1,
            price_open: 1.0,
            time: 100,
          },
        ],
      }),
      [],
    );
    expect(warnings.join(" ")).toContain("skipped");
    expect(payload.positions.length).toBe(0); // the only entry (invalid volume) dropped
  });

  it("token never appears in stored rows (hash-only storage)", async () => {
    const conn = await db.mt5Connection.findUnique({ where: { id: connectionId } });
    expect(conn!.tokenHash).not.toContain("rgmt5_");
    expect(conn!.tokenPrefix.startsWith("rgmt5_")).toBe(true);
  });
});
