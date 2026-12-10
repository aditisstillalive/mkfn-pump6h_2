// Research only (never run by the entry): where a window's deepest drawdown comes from. Wraps the
// strategy, values the account on every batch as the engine does (cash plus each position's close
// quote on its marked curve) and prints the equity peak, the trough after it, and the positions held
// at both.
//
//   node tools/ddtrace.ts <kit dir> <window name> ['<params json>']

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { load } from './backtest.ts';

const [kit, name, json] = process.argv.slice(2) as [string, string, string?];
const ctx = await load(kit);
const w = ctx.wins.find((x: { name: string }) => x.name === name)!;
const params: Params = { ...DEFAULT_PARAMS, ...(json ? JSON.parse(json) : {}) };
const inner = createStrategy(params);

const value = (state: any) => {
  let e = Number(state.cash);
  const held: string[] = [];
  for (const [mint, h] of state.positions) {
    const c = state.curves.get(mint);
    const k = c.virtual_quote_reserves * c.virtual_token_reserves;
    let out = c.virtual_quote_reserves - k / (c.virtual_token_reserves + h.token_amount);
    if (out > c.real_quote_reserves) out = c.real_quote_reserves;
    const v = (Number(out) * 0.9875) / 1e9;
    e += v * 1e9;
    held.push(`${mint.slice(0, 6)} cost ${(Number(h.cost_lamports) / 1e9).toFixed(2)} value ${v.toFixed(2)} rq ${(Number(c.real_quote_reserves) / 1e9).toFixed(1)}`);
  }
  return { e: e / 1e9, held };
};
let peak = { e: 0, slot: 0, held: [] as string[] };
let worst = { dd: 0, slot: 0, peak: peak, held: [] as string[], e: 0 };
ctx.sim.simulate(w.ds, ctx.hello, {
  onBatch(state: any, batch: any) {
    const v = value(state);
    if (v.e > peak.e) peak = { e: v.e, slot: batch.slot, held: v.held };
    const dd = (peak.e - v.e) / peak.e;
    if (dd > worst.dd) worst = { dd, slot: batch.slot, peak, held: v.held, e: v.e };
    return inner.onBatch(state, batch);
  },
});
console.log(`deepest drawdown ${worst.dd.toFixed(3)}: peak ${worst.peak.e.toFixed(3)} SOL at slot ${worst.peak.slot}, trough ${worst.e.toFixed(3)} at ${worst.slot}`);
console.log('held at the peak:', worst.peak.held);
console.log('held at the trough:', worst.held);
