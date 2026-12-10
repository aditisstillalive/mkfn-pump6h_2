// Research only (never run by the entry): what the tape shows at a gate crossing, against what
// the coin does next. For every first crossing of a reserve level by a coin past the minimum age,
// it records candidate features and the outcome: the price multiple 150 slots after the fill
// (entry 2 slots after the crossing) and the worst multiple on the way. Then, per feature, the
// mean outcome of the crossings below and above its median.
//
//   node tools/features.ts <kit dir> <level SOL> [minBuyers] [maxAge]

const kit = process.argv[2]!;
const level = Number(process.argv[3] ?? 25);
const minBuyers = Number(process.argv[4] ?? 0);
const maxAge = Number(process.argv[5] ?? 1e9);
const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
const ds = sim.loadDataset(kit);

interface Trade { slot: number; rq: number; user: string; buy: boolean; sol: number }
interface Coin { created: number; creator: string; trades: Trade[]; complete: number }
const coins = new Map<string, Coin>();
for (const b of ds.batches)
  for (const e of b.events) {
    if (e.event === 'CreateEvent') coins.set(e.mint, { created: b.slot, creator: e.creator ?? e.user, trades: [], complete: -1 });
    else if (e.event === 'CompleteEvent') {
      const c = coins.get(e.mint);
      if (c) c.complete = b.slot;
    } else coins.get(e.mint)?.trades.push({ slot: b.slot, rq: Number(e.real_sol_reserves) / 1e9, user: e.user, buy: e.is_buy, sol: Number(e.sol_amount) / 1e9 });
  }

const mult = (a: number, b: number) => ((30 + b) / (30 + a)) ** 2;
const at = (t: Trade[], slot: number) => {
  let r = 0;
  for (const k of t) {
    if (k.slot > slot) break;
    r = k.rq;
  }
  return r;
};
const rows: { f: Record<string, number>; out: number; low: number }[] = [];
for (const c of coins.values()) {
  const i = c.trades.findIndex((k) => k.rq >= level);
  if (i < 0) continue;
  const k = c.trades[i]!;
  const age = k.slot - c.created;
  if (age < 3 || age > maxAge) continue;
  if (c.complete >= 0 && c.complete <= k.slot + 2) continue;
  const pre = c.trades.slice(0, i + 1);
  const buyers = new Set(pre.filter((x) => x.buy).map((x) => x.user));
  if (buyers.size < minBuyers) continue;
  // net SOL bought per wallet: the biggest holder's share of the reserve
  const net = new Map<string, number>();
  for (const x of pre) net.set(x.user, (net.get(x.user) ?? 0) + (x.buy ? x.sol : -x.sol));
  const top = Math.max(...net.values());
  const dev = net.get(c.creator) ?? 0;
  const last20 = pre.slice(-20);
  const sells = pre.filter((x) => !x.buy);
  const half = c.trades.findIndex((x) => x.rq >= level / 2);
  const entry = at(c.trades, k.slot + 2);
  const end = c.complete >= 0 && c.complete <= k.slot + 152 ? 85 : at(c.trades, k.slot + 152);
  let low = 1;
  for (const x of c.trades) if (x.slot > k.slot + 2 && x.slot <= k.slot + 152) low = Math.min(low, mult(entry, x.rq));
  rows.push({
    f: {
      age,
      buyers: buyers.size,
      trades: pre.length,
      sellShare: sells.length / pre.length,
      sellSol: sells.reduce((a, x) => a + x.sol, 0) / level,
      topShare: top / level,
      devShare: dev / level,
      buyShare20: last20.filter((x) => x.buy).length / last20.length,
      climbSlots: k.slot - (c.trades[half]?.slot ?? k.slot),
      avgBuy: pre.filter((x) => x.buy).reduce((a, x) => a + x.sol, 0) / Math.max(1, pre.filter((x) => x.buy).length),
    },
    out: mult(entry, end),
    low,
  });
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
console.log(`level ${level} SOL, ${rows.length} crossings, mean multiple at +150 slots ${mean(rows.map((r) => r.out)).toFixed(3)}, mean worst ${mean(rows.map((r) => r.low)).toFixed(3)}`);
for (const name of Object.keys(rows[0]?.f ?? {})) {
  const vals = rows.map((r) => r.f[name]!).sort((a, b) => a - b);
  for (const q of [0.25, 0.5, 0.75]) {
    const cut = vals[Math.floor(q * (vals.length - 1))]!;
    const lo = rows.filter((r) => r.f[name]! <= cut);
    const hi = rows.filter((r) => r.f[name]! > cut);
    console.log(
      `${name.padEnd(11)} q${q} cut ${cut.toFixed(3).padStart(8)}: <= n ${String(lo.length).padStart(3)} out ${mean(lo.map((r) => r.out)).toFixed(3)} low ${mean(lo.map((r) => r.low)).toFixed(3)} | > n ${String(hi.length).padStart(3)} out ${mean(hi.map((r) => r.out)).toFixed(3)} low ${mean(hi.map((r) => r.low)).toFixed(3)}`,
    );
  }
}
