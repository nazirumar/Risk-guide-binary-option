/* Phase 13 debug: find where the evaluation loop dies. */
process.env.DATABASE_URL = "postgresql://postgres@127.0.0.1:5433/riskguard_test?schema=public";
import { evaluateGroup } from "../src/lib/strategy-builder/evaluate";
import { buildAnalysisBundle } from "../src/lib/strategy-builder/catalog";
import { instantiateTemplate } from "../src/lib/strategy-builder/templates";
import type { Candle } from "../src/lib/backtesting/types";

const candles: Candle[] = [];
let t = Date.UTC(2026, 0, 5, 0, 0);
for (let i = 0; i < 900; i++) {
  const price = 1.1 + Math.sin(i / 14) * 0.006 + i * 0.00002;
  candles.push({ time: t, open: price, high: price + 0.0012, low: price - 0.0012, close: price, spread: 10 });
  t += 15 * 60_000;
}
console.log("bundle-only probe:");
for (const i of [100, 400, 700, 899]) {
  const start = Date.now();
  const b = buildAnalysisBundle(candles, i, 0.0001);
  console.log(`  bundle@${i}: ${Date.now() - start}ms swings=${b.structure.swings.length} levels=${b.liquidity.levels.length} fvgs=${b.fvgs.length} obs=${b.orderBlocks.length} sessions=${b.sessions.length}`);
}
const def = instantiateTemplate("range-reversal")!;
const root = def.entryAction.direction === "LONG" ? def.longEntry : def.shortEntry;
for (let i = 60; i < candles.length; i++) {
  const start = Date.now();
  const r = evaluateGroup(root, { candles, index: i, indicators: {}, pipSize: 0.0001 });
  const ms = Date.now() - start;
  if (ms > 500 || i % 100 === 0) console.log(`  eval@${i}: ${ms}ms pass=${r.satisfied}`);
}
console.log("LOOP COMPLETED");
