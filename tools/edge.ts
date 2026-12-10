// Research only (never run by the entry): a fast price-path study of entry gates and exits.
// Price on a pump.fun curve goes as (virtual SOL)^2, and virtual SOL = 30 + real SOL reserve, so a
// trade's multiple between two reserves is ((30 + b) / (30 + a))^2. Each candidate rule enters a coin
// once, at the reserve 2 slots after its decision (the replay's latency), and exits on take-profit,
// stop, trail or time; completion pays the top of the curve. Fees: 1.25% each way plus 0.0001 SOL a
// transaction, on a fixed stake. Reported per 6-hour slice of the dev window, in SOL.
//
//   node tools/edge.ts <kit dir> [stakeSol]

const kit = process.argv[2]!;
const stake = Number(process.argv[3] ?? 0.2);
const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
const ds = sim.loadDataset(kit);

interface Tick { slot: number; rq: number; buyers: number; sells: number; buy: boolean; sol: number }
interface Path { created: number; ticks: Tick[]; complete: number }
const paths = new Map<string, Path>();
const seen = new Map<string, Set<string>>();
for (const b of ds.batches) {
  for (const e of b.events) {
    if (e.event === 'CreateEvent') {
      paths.set(e.mint, { created: b.slot, ticks: [], complete: -1 });
      seen.set(e.mint, new Set());
      continue;
    }
    const p = paths.get(e.mint);
    if (p === undefined) continue;
    if (e.event === 'CompleteEvent') {
      p.complete = b.slot;
      continue;
    }
    const s = seen.get(e.mint)!;
    if (e.is_buy) s.add(e.user);
    const last = p.ticks[p.ticks.length - 1];
    p.ticks.push({ slot: b.slot, rq: Number(e.real_sol_reserves) / 1e9, buyers: s.size, sells: (last?.sells ?? 0) + (e.is_buy ? 0 : 1), buy: e.is_buy, sol: Number(e.sol_amount) / 1e9 });
  }
}
const first = ds.batches[0].slot as number;
const span = Math.ceil((ds.endSlot - first + 1) / 4);
const sliceOf = (slot: number) => Math.min(3, Math.floor((slot - first) / span));

const mult = (a: number, b: number) => ((30 + b) / (30 + a)) ** 2;
/** Reserve in force at a slot: the last tick at or before it. */
const rqAt = (t: Tick[], from: number, slot: number) => {
  let i = from;
  while (i + 1 < t.length && t[i + 1]!.slot <= slot) i++;
  return i;
};

interface Rule { rq: number; buyers: number; minAge: number; maxAge: number; tp: number; sl: number; trail: number; hold: number }
function run(r: Rule) {
  const pnl = [0, 0, 0, 0];
  const n = [0, 0, 0, 0];
  const end = sliceOf;
  for (const p of paths.values()) {
    const t = p.ticks;
    const i0 = t.findIndex((k) => k.rq >= r.rq);
    if (i0 < 0) continue;
    const k0 = t[i0]!;
    const age = k0.slot - p.created;
    if (age < r.minAge || age > r.maxAge || k0.buyers < r.buyers) continue;
    if (p.complete >= 0 && p.complete <= k0.slot + 2) continue;
    const sl = end(p.created);
    const sliceEnd = first + (sl + 1) * span - 1;
    const ie = rqAt(t, i0, k0.slot + 2);
    const entry = t[ie]!.rq;
    let peak = entry;
    let exit = -1;
    let i = ie;
    let x = 1;
    for (; i + 1 < t.length; i++) {
      const k = t[i + 1]!;
      if (k.slot > sliceEnd) break;
      if (k.rq > peak) peak = k.rq;
      const m = mult(entry, k.rq);
      const hit = m >= r.tp || m <= 1 - r.sl || mult(peak, k.rq) <= 1 - r.trail || k.slot - t[ie]!.slot > r.hold;
      if (hit) {
        const fi = rqAt(t, i + 1, k.slot + 2);
        exit = t[fi]!.rq;
        break;
      }
    }
    if (exit < 0) {
      // ran out of ticks: completion pays the top (about 85 SOL), else the reserve at the slice end
      exit = p.complete >= 0 && p.complete <= sliceEnd ? 85 : t[Math.min(i, t.length - 1)]!.rq;
    }
    x = mult(entry, exit);
    pnl[sl] += stake * (x * 0.9875 / 1.0125 - 1) - 0.0002;
    n[sl]++;
  }
  return { pnl, n };
}

// The grid: every combination of the listed values; argv[4] (JSON) overrides any axis.
const grid: Record<keyof Rule, number[]> = {
  rq: [3, 5, 8, 12, 16, 20, 25, 30, 40],
  buyers: [5, 10, 15, 20, 30],
  minAge: [3],
  maxAge: [30, 100, 300, 1000],
  tp: [1.3, 1.6, 2, 3, 99],
  sl: [0.25, 0.4, 0.6],
  trail: [0.3, 0.5, 0.99],
  hold: [150, 600, 3000],
  ...(process.argv[4] ? JSON.parse(process.argv[4]) : {}),
};
const rows: { r: Rule; pnl: number[]; n: number[]; tot: number; worst: number }[] = [];
const combos = (keys: (keyof Rule)[]): Rule[] =>
  keys.length === 0 ? [{} as Rule] : combos(keys.slice(1)).flatMap((r) => grid[keys[0]!].map((v) => ({ ...r, [keys[0]!]: v })));
for (const r of combos(Object.keys(grid) as (keyof Rule)[])) {
  const { pnl, n } = run(r);
  rows.push({ r, pnl, n, tot: pnl.reduce((a, b) => a + b, 0), worst: Math.min(...pnl) });
}
// Robustness view: a rule's neighbourhood matters more than its own peak, so also rank by the
// mean of the worst slice over rules that share its gate (rq, buyers, maxAge).
const gateKey = (r: Rule) => `${r.rq}/${r.buyers}/${r.maxAge}/${r.minAge}`;
const byGate = new Map<string, number[]>();
for (const x of rows) byGate.set(gateKey(x.r), [...(byGate.get(gateKey(x.r)) ?? []), x.tot]);
console.log('--- gates by median total over their exits ---');
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
for (const [k, v] of [...byGate].sort((a, b) => med(b[1]) - med(a[1])).slice(0, 12)) console.log(k, 'median', med(v).toFixed(3), 'pos', v.filter((x) => x > 0).length, '/', v.length);
const show = (x: (typeof rows)[number]) =>
  `${JSON.stringify(x.r)} tot ${x.tot.toFixed(3)} worst ${x.worst.toFixed(3)} slices ${x.pnl.map((v) => v.toFixed(2)).join(' ')} n ${x.n.join('/')}`;
console.log('--- best by worst slice (robust) ---');
for (const x of [...rows].sort((a, b) => b.worst - a.worst).slice(0, 25)) console.log(show(x));
console.log('--- best by total ---');
for (const x of [...rows].sort((a, b) => b.tot - a.tot).slice(0, 15)) console.log(show(x));
