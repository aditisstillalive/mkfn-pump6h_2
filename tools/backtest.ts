// Research backtest (never run by the entry): replays strategy.ts with the kit's local engine port
// (baselines/pilot/momentum/tools/sim.ts) on the dev window, its four 6-hour slices and three
// 6-hour slices offset by 3 hours, so a parameter set is judged on windows shaped like the final.
//
//   node tools/backtest.ts <kit dir> ['{"bankAt":1.8}'] [--trips=<window>]

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { bootstrapWindows, type Part } from './bootstrap.ts';
import { windows } from './windows.ts';

const SLUG = 'u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81';

/** The real windows (full day, four slices, three offset slices), then BOOT=<n> bootstrap windows. */
export async function load(kit: string) {
  const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
  const ds = sim.loadDataset(kit);
  const hello = sim.makeHello(sim.phaseSeed(SLUG, 'dev', ds.sha256));
  const boot = Number(process.env.BOOT ?? 0);
  return { sim, wins: [...windows(ds, true), ...bootstrapWindows(ds, boot, 305, Number(process.env.BOOT_SEED ?? 1), (process.env.BOOT_PART ?? 'all') as Part)], hello };
}

export interface Row {
  name: string;
  net: number;
  exTop3: number;
  coins: number;
  dd: number;
  stats: ReturnType<typeof createStrategy>['stats'];
  trips: any[];
}

export function evaluate(ctx: Awaited<ReturnType<typeof load>>, params: Params): Row[] {
  return ctx.wins.map((w) => {
    const s = createStrategy(params);
    const r = ctx.sim.simulate(w.ds, ctx.hello, s);
    const top = [...r.perMint.values()].map((v: bigint) => Number(v) / 1e9).sort((a, b) => b - a);
    const net = Number(r.netPnl) / 1e9;
    return { name: w.name, net, exTop3: net - top.slice(0, 3).reduce((a, b) => a + Math.max(0, b), 0), coins: new Set(r.trips.map((t: any) => t.mint)).size, dd: r.maxDrawdown, stats: s.stats, trips: r.trips };
  });
}

if (import.meta.main) {
  const kit = process.argv[2];
  if (kit === undefined) {
    console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips=<window>]');
    process.exit(2);
  }
  const overrides: Partial<Params> = process.argv[3]?.startsWith('{') ? JSON.parse(process.argv[3]) : {};
  const ctx = await load(kit);
  const rows = evaluate(ctx, { ...DEFAULT_PARAMS, ...overrides });
  const tripsFor = process.argv.find((a) => a.startsWith('--trips'))?.split('=')[1];
  for (const r of rows) {
    console.log(
      `${r.name.padEnd(8)} net ${r.net.toFixed(4).padStart(8)}  ex-top3 ${r.exTop3.toFixed(4).padStart(8)}  coins ${String(r.coins).padStart(3)}  dd ${r.dd.toFixed(3)}  gates ${r.stats.gates.join('/')} pyr ${r.stats.pyramids} probes ${r.stats.probes} banks ${r.stats.banks} exits ${JSON.stringify(r.stats.exits)}`,
    );
    if (tripsFor === r.name) for (const t of r.trips) console.log('   ', t.mint.slice(0, 8), t.open, t.close - t.open, (Number(t.pnl) / 1e9).toFixed(4));
  }
  const six = rows.filter((r) => r.name !== 'full24h' && !r.name.startsWith('boot'));
  const boot = rows.filter((r) => r.name.startsWith('boot')).map((r) => r.net).sort((a, b) => a - b);
  if (boot.length > 0) console.log(`bootstrap: mean ${(boot.reduce((a, b) => a + b, 0) / boot.length).toFixed(4)}  p10 ${boot[Math.floor(boot.length / 10)]!.toFixed(4)}  median ${boot[Math.floor(boot.length / 2)]!.toFixed(4)}  positive ${boot.filter((x) => x > 0).length}/${boot.length}`);
  console.log(`6h windows: worst ${Math.min(...six.map((r) => r.net)).toFixed(4)}  mean ${(six.reduce((a, r) => a + r.net, 0) / six.length).toFixed(4)}  positive ${six.filter((r) => r.net > 0).length}/${six.length}  min coins ${Math.min(...six.map((r) => r.coins))}`);
}
