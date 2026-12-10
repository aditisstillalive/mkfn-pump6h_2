// Research only (never run by the entry): graduation odds on the kit's dev window.
// For each real-SOL-reserve threshold, which coins cross it, how old they are and how many distinct
// buyers they have at that moment, and how many of them go on to complete the curve.
//
//   node tools/study.ts <kit dir>

const kit = process.argv[2]!;
const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
const ds = sim.loadDataset(kit);

interface Coin {
  created: number;
  buyers: Set<string>;
  rq: number;
  peak: number;
  complete: number;
  cross: Map<number, { slot: number; age: number; buyers: number; vq: number }>;
  lastSlot: number;
}
const coins = new Map<string, Coin>();
const T = [10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80];
for (const b of ds.batches) {
  for (const e of b.events) {
    if (e.event === 'CreateEvent') {
      coins.set(e.mint, { created: b.slot, buyers: new Set(), rq: 0, peak: 0, complete: -1, cross: new Map(), lastSlot: b.slot });
      continue;
    }
    const c = coins.get(e.mint);
    if (c === undefined) continue;
    if (e.event === 'CompleteEvent') {
      c.complete = b.slot;
      continue;
    }
    if (e.is_buy) c.buyers.add(e.user);
    c.rq = Number(e.real_sol_reserves) / 1e9;
    c.lastSlot = b.slot;
    if (c.rq > c.peak) c.peak = c.rq;
    for (const t of T) if (c.rq >= t && !c.cross.has(t)) c.cross.set(t, { slot: b.slot, age: b.slot - c.created, buyers: c.buyers.size, vq: Number(e.virtual_sol_reserves) / 1e9 });
  }
}
const all = [...coins.values()];
console.log(`coins ${all.length}, completed ${all.filter((c) => c.complete >= 0).length}`);
const q = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))]! : NaN);
for (const t of T) {
  const crossed = all.filter((c) => c.cross.has(t));
  const grad = crossed.filter((c) => c.complete >= 0);
  const ages = (cs: Coin[]) => cs.map((c) => c.cross.get(t)!.age);
  const buyers = (cs: Coin[]) => cs.map((c) => c.cross.get(t)!.buyers);
  // price multiple to completion, ignoring fees: (115/vq)^2, vq = 30 + rq at the crossing
  const mult = grad.map((c) => (115 / c.cross.get(t)!.vq) ** 2);
  console.log(
    `rq>=${String(t).padStart(2)}: ${String(crossed.length).padStart(4)} cross, ${String(grad.length).padStart(2)} complete (${((100 * grad.length) / Math.max(1, crossed.length)).toFixed(0)}%)` +
      `  age med grad ${q(ages(grad), 0.5)} / non ${q(ages(crossed.filter((c) => c.complete < 0)), 0.5)}` +
      `  buyers med grad ${q(buyers(grad), 0.5)} / non ${q(buyers(crossed.filter((c) => c.complete < 0)), 0.5)}  x-to-top ${q(mult, 0.5)?.toFixed(2)}`,
  );
}
// the graduates, one per line
console.log('\ngraduates: age at 30/50/70, buyers at 30, slots to complete after 30');
for (const [m, c] of coins) {
  if (c.complete < 0) continue;
  const a = (t: number) => c.cross.get(t)?.age ?? '-';
  console.log(`${m.slice(0, 8)} created ${c.created} ages ${a(30)}/${a(50)}/${a(70)} buyers30 ${c.cross.get(30)?.buyers} done+${c.complete - (c.cross.get(30)?.slot ?? c.created)} total ${c.complete - c.created}`);
}
