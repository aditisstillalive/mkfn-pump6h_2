// Research sweep (never run by the entry): one axis at a time around a base parameter set, scored on
// the dev window's seven 6-hour windows (tools/windows.ts). A good value sits on a plateau: its
// neighbours score about as well. Prints, per value, the 6h mean, the worst 6h window, how many of
// the seven are positive, and the full-day net.
//
//   node tools/sweep.ts <kit dir> '<base overrides json>' '<axes json: {"bankAt":[1.4,1.6,1.8]}>'
// A ladder axis takes whole ladders: {"ladder":[[{...},{...}],[{...}]]}.

import { DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { evaluate, load } from './backtest.ts';

const kit = process.argv[2]!;
const base: Params = { ...DEFAULT_PARAMS, ...JSON.parse(process.argv[3] ?? '{}') };
const axes: Record<string, unknown[]> = JSON.parse(process.argv[4] ?? '{}');
const ctx = await load(kit);

const score = (params: Params) => {
  const rows = evaluate(ctx, params);
  const six = rows.filter((r) => r.name !== 'full24h' && !r.name.startsWith('boot')).map((r) => r.net);
  const boot = rows.filter((r) => r.name.startsWith('boot')).map((r) => r.net).sort((a, b) => a - b);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  return {
    mean: avg(six),
    worst: Math.min(...six),
    pos: six.filter((x) => x > 0).length,
    full: rows[0]!.net,
    /** The guardrail's figure: the deepest drawdown over every window, real and bootstrap. */
    dd: Math.max(...rows.map((r) => r.dd)),
    six,
    boot: boot.length === 0 ? '' : ` | boot mean ${avg(boot).toFixed(3)} worst ${boot[0]!.toFixed(3)} p10 ${boot[Math.floor(boot.length / 10)]!.toFixed(3)} med ${boot[Math.floor(boot.length / 2)]!.toFixed(3)} pos ${boot.filter((x) => x > 0).length}/${boot.length}`,
  };
};
const fmt = (s: ReturnType<typeof score>) =>
  `mean ${s.mean.toFixed(3).padStart(7)} worst ${s.worst.toFixed(3).padStart(7)} pos ${s.pos}/7 full ${s.full.toFixed(3).padStart(7)} dd ${s.dd.toFixed(3)}${s.boot}${s.boot ? '' : `  [${s.six.map((x) => x.toFixed(2)).join(' ')}]`}`;

console.log(`base ${fmt(score(base))}`);
for (const [axis, values] of Object.entries(axes)) {
  for (const v of values) {
    const s = score({ ...base, [axis]: v } as Params);
    console.log(`${axis}=${JSON.stringify(v)}`.slice(0, 90).padEnd(40), fmt(s));
  }
}
