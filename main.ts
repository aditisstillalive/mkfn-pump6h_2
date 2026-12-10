// Demand Ladder: entry for make.fun's Pump.fun 6h Paper Sprint (pumpfun-replay, agent-fun/replay/v2,
// ranked by net PnL on an unseen 6-hour window). Run by the grader as `node /bot/main.ts`; the
// strategy lives in strategy.ts, the wire protocol in the vendored SDK shim (vendor/makefun-bot.ts,
// byte-identical to the kit's sdk/ts/makefun-bot.ts). Paper money only, no network, no clock.

import { runBot, type Fill } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS, type Params } from './strategy.ts';

// Chosen by the worst window, p10 and max drawdown (not the mean) on the dev day's real 6-hour
// windows and on bootstrap 6-hour windows drawn from contiguous time blocks: coins launched in the
// first 12 hours, then in the last 12 (tools/bootstrap.ts, tools/sweep.ts).
const PARAMS: Params = {
  ...DEFAULT_PARAMS,
  // LADDER: an early gate (10 SOL reserve, 25+ wallets, within 800 slots), the mid-curve stake
  // split over 23 and 25 SOL (40+ wallets, within 300 slots) inside the 22-27 SOL plateau the
  // sweep found (28+ falls off), and the late stake split over 45 and 50 SOL (60+ / 65+ wallets).
  // A later gate on a coin already held pyramids into it, unless it is at its bank level or selling.
  ladder: [
    { rq: 10, buyers: 25, maxAge: 800, stake: 0.5 },
    { rq: 23, buyers: 40, maxAge: 300, stake: 0.5 },
    { rq: 25, buyers: 40, maxAge: 300, stake: 0.5 },
    { rq: 45, buyers: 60, maxAge: 600, stake: 0.75 },
    { rq: 50, buyers: 65, maxAge: 700, stake: 0.75 },
  ],
  // SIZE: every stake x2.5 (built under the 1% depth cap), shrunk by the GOVERNOR as the account
  // falls from its high-water mark and stopped, queued clips included, at a 35% fall, well inside
  // the 50% drawdown guardrail. EXPOSURE: at most 3.5 SOL of cost in one coin and 6 SOL in all.
  stakeScale: 2.5,
  ddBudget: 0.35,
  maxCoinSol: 3.5,
  maxOpenSol: 6,
  // EXITS: bank everything at 1.6x, else a 40% price trail, a 30% value stop or 200 slots.
  bankAt: 1.6,
  bankShare: 1,
  trail: 0.4,
  stop: 0.3,
  hold: 200,
};

const strategy = createStrategy(PARAMS);
const tally = { filled: 0, rejected: 0, failed: 0, closes: 0 };
const count = (fills: readonly Fill[]) => {
  for (const f of fills) {
    if (f.client_id.startsWith('_')) tally.closes++;
    else if (f.status === 'filled') tally.filled++;
    else if (f.status === 'rejected') tally.rejected++;
    else tally.failed++;
  }
};

await runBot({
  onBatch: (state, batch) => {
    count(batch.fills);
    return strategy.onBatch(state, batch);
  },
  onDone: (state, done) => {
    const net = BigInt(done.account.cash_lamports) - BigInt(state.hello.capital.lamports);
    console.error(`demand-ladder: ${done.reason}, net ${net} lamports, fills ${tally.filled}, rejected ${tally.rejected}, failed ${tally.failed}, closes ${tally.closes}, stats ${JSON.stringify(strategy.stats)}`);
  },
});
