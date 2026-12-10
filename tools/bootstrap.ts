// Research only (never run by the entry): coin-level bootstrap windows. The final is one unseen
// 6-hour window whose coins are a fresh draw from the same kind of launches, so each synthetic window
// draws as many coins as a dev 6-hour slice holds, with replacement, from the whole dev window, and
// launches each at a seeded random slot inside a 6-hour span, its own trades keeping their spacing.
// Seeded (splitmix64), so every run rebuilds the same windows.

const SIX_HOURS = 54_000; // slots, at about 0.4 s a slot
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const M64 = 0xffffffffffffffffn;
const mix = (x: bigint) => {
  let z = x & M64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
};
function rng(seed: number) {
  // The seed goes through the mixer first: consecutive seeds must not give shifted copies of one stream.
  let s = mix(mix(BigInt(seed) + 0x632be59bd9b4e019n));
  return () => {
    s = (s + 0x9e3779b97f4a7c15n) & M64;
    return Number(mix(s) >> 11n) / 2 ** 53;
  };
}

/** Each coin's events, with slots relative to its CreateEvent. */
function coinsOf(ds: any) {
  const coins = new Map<string, { created: number; events: any[] }>();
  for (const b of ds.batches)
    for (const e of b.events) {
      if (e.event === 'CreateEvent') coins.set(e.mint, { created: b.slot, events: [] });
      const c = coins.get(e.mint);
      if (c !== undefined) c.events.push(e);
    }
  return [...coins.values()];
}

export type Part = 'all' | 'even' | 'odd' | 'h1' | 'h2';

/**
 * part 'h1' / 'h2' draws only from the coins launched in the first / second 12 hours of the dev
 * day: contiguous time blocks, so a setting tuned on one is checked on a later (or earlier) market
 * it never saw. 'even' / 'odd' interleave the coins in launch order; 'all' draws from every coin.
 */
export function bootstrapWindows(ds: any, count: number, coinsPerWindow = 305, seed = 1, part: Part = 'all'): { name: string; ds: any }[] {
  const all = coinsOf(ds);
  const mid = (ds.batches[0].slot + ds.endSlot) / 2;
  const coins = all.filter((c, i) => {
    if (part === 'all') return true;
    if (part === 'h1' || part === 'h2') return (c.created < mid) === (part === 'h1');
    return i % 2 === (part === 'even' ? 0 : 1);
  });
  const base = ds.batches[0].slot as number;
  const t0 = ds.batches[0].events[0].block_time as number;
  const out: { name: string; ds: any }[] = [];
  for (let w = 0; w < count; w++) {
    const rand = rng(seed * 100_003 + w);
    const events: any[] = [];
    for (let k = 0; k < coinsPerWindow; k++) {
      const c = coins[Math.floor(rand() * coins.length)]!;
      const launch = base + Math.floor(rand() * SIX_HOURS);
      const shift = launch - c.created;
      // a fresh, valid-looking mint per draw: the draw index written over the first four characters
      let n = k;
      let tag = '';
      for (let i = 0; i < 4; i++) {
        tag += B58[n % 58];
        n = Math.floor(n / 58);
      }
      const mint = tag + c.events[0].mint.slice(4);
      for (const e of c.events) {
        const slot = e.slot + shift;
        if (slot >= base + SIX_HOURS) break;
        events.push({ ...e, mint, slot, block_time: t0 + Math.round((slot - base) * 0.4) });
      }
    }
    // stable: a coin's events keep their recorded order inside a slot
    events.sort((a, b) => a.slot - b.slot || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
    const batches: { slot: number; events: any[] }[] = [];
    for (const e of events) {
      const tail = batches[batches.length - 1];
      if (tail !== undefined && tail.slot === e.slot) tail.events.push(e);
      else batches.push({ slot: e.slot, events: [e] });
    }
    out.push({ name: `boot${w + 1}`, ds: { ...ds, batches, events, endSlot: base + SIX_HOURS - 1 } });
  }
  return out;
}
