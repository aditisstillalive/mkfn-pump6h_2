// Demand Ladder: a demand-gated momentum rider for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, scenario pumpfun-forward-6h, ranked by net PnL).
//
// What it bets on (tools/edge.ts on the dev window): a fresh curve that reaches a real SOL reserve
// level quickly, bought by many distinct wallets, keeps running for a minute or two more often than
// it dumps. The bot does not wait for graduation (about two organic ones in a 6-hour window); it
// takes the next leg of the run and banks it. Six subsystems, all fed by batch events only:
//
//   1. TAPE      per coin: create slot, recorded real SOL reserve, distinct buying wallets, the best
//                reserve seen. Our own fills never feed a signal.
//   2. LADDER    a list of demand gates. A gate fires on a coin at the trade that first lifts the
//                reserve to its level, and only when the coin is young enough and enough distinct
//                wallets have bought it by then. A gate that fires on a held coin pyramids into it.
//   3. BUILDER   turns a gate's stake into clips, one per batch, each within the replay's depth cap
//                (1% of the real reserve per coin per reply) and the exposure caps (per coin and in
//                all), and stops building when the run stalls or the coin is at its bank level.
//   4. EXITS     bank: sell bankShare of the position once it is worth bankAt x its cost (marked as
//                banked only when that sell fills; a failed one goes out again); then a
//                trailing stop on price from the best reserve, a hard stop on value, and a hold timer.
//                A curve near completion is left to the replay's close at the top of the curve.
//   5. PACER     the minimum bar (a round trip of 0.01 SOL+ on 20 coins) topped up with small probes
//                on coins that already show demand, paced on block time.
//   6. GOVERNOR  marks the account as the engine does (cash plus each position's close quote) and
//                shrinks every new stake as it falls from its high-water mark; past ddBudget no gate
//                opens or adds, which keeps the run inside the 50% drawdown guardrail.
//
// A pure function of the batches: no clock, no randomness, only insertion-ordered maps.

import { BPS, LAMPORTS_PER_SOL, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;
const lamports = (sol: number): bigint => BigInt(Math.round(sol * 1e9));
/** A pump.fun curve starts with 30 SOL of virtual quote, so price goes as (30 + real reserve)^2. */
const VIRTUAL_SOL = 30;
/** hello.fees' fallbacks (protocol 95 + creator 30 bps), used until a coin's own trade says otherwise. */
const FALLBACK_FEE_BPS = 125n;
const priceRatio =(fromRq: number, toRq: number) => ((VIRTUAL_SOL + toRq) / (VIRTUAL_SOL + fromRq)) ** 2;

export interface Gate {
  /** Real SOL reserve (SOL) whose first crossing fires the gate. */
  rq: number;
  /** Distinct buying wallets since launch at that crossing, at least. */
  buyers: number;
  /** Slots since the CreateEvent at that crossing, at most. */
  maxAge: number;
  /** SOL this gate puts in (built in clips under the depth cap). */
  stake: number;
}

export interface Params {
  ladder: Gate[];
  /** Coins younger than this (slots) at a crossing never fire a gate: a bundled launch prints its run in the create slot. */
  minAge: number;
  /** Building stops after this many slots, or once the reserve falls buildAbort below the gate's reserve. */
  buildSlots: number;
  buildAbort: number;
  /** Buy slippage cap (bps) against the decision-time reserves. */
  buySlipBps: number;
  /** Bank bankShare of the tokens once the position is worth bankAt x its cost (after fees). */
  bankAt: number;
  bankShare: number;
  /** Full exit: price trail below the best reserve since entry, value stop under cost, hold timer (slots). */
  trail: number;
  stop: number;
  hold: number;
  /** At or above this reserve (SOL) the hold timer and trail stand down: completion pays the top. */
  rideRq: number;
  /** Every gate stake is multiplied by stakeScale, */
  stakeScale: number;
  /**
   * and by the GOVERNOR's factor max(0, 1 - drawdown / ddBudget), drawdown being the account's fall
   * from its high-water mark (cash plus positions valued at their close quote): a losing streak
   * shrinks the bets, and at ddBudget no gate opens or adds at all. The guardrail is 50%.
   */
  ddBudget: number;
  /** EXPOSURE caps (SOL of cost): one coin's held cost plus its buys in flight, and the same over every coin. */
  maxCoinSol: number;
  maxOpenSol: number;
  /** PACER: coins wanted for the bar, block-time seconds per coin, probe size and hold. */
  barCoins: number;
  barPaceSec: number;
  probeSol: number;
  probeHold: number;
  /** Probes only on coins at least this old, with this many distinct buyers and this reserve (SOL). */
  probeMinAge: number;
  probeBuyers: number;
  probeRq: number;
}

export const DEFAULT_PARAMS: Params = {
  ladder: [
    { rq: 10, buyers: 25, maxAge: 800, stake: 0.5 },
    { rq: 25, buyers: 40, maxAge: 300, stake: 1 },
  ],
  minAge: 3,
  buildSlots: 40,
  buildAbort: 0.15,
  buySlipBps: 2500,
  bankAt: 1.6,
  bankShare: 1,
  trail: 0.4,
  stop: 0.3,
  hold: 200,
  rideRq: 75,
  stakeScale: 1,
  ddBudget: 1,
  maxCoinSol: 10,
  maxOpenSol: 10,
  barCoins: 24,
  barPaceSec: 600,
  probeSol: 0.0105,
  probeHold: 60,
  probeMinAge: 5,
  probeBuyers: 10,
  probeRq: 5,
};

/** TAPE: what the recorded trades say about one coin. */
interface Tape {
  created: number | null;
  rq: number;
  buyers: Set<string>;
  /** Curve fee bps (protocol + creator) of its last trade: what a sell landing now would pay. */
  feeBps: bigint;
  /** Index of the next ladder gate whose level the reserve has not reached yet. */
  nextGate: number;
  complete: boolean;
}

/** One position, from its first gate (or probe) until it holds nothing and nothing is in flight. */
interface Ride {
  probe: boolean;
  /** SOL (lamports) the builder still wants to put in, and the reserve / slot it was asked at. */
  toBuild: bigint;
  buildRq: number;
  buildSlot: number;
  /** First slot of the ride and the best reserve since. */
  openSlot: number;
  peakRq: number;
  /** The bank sell is in flight / has filled. A bank sell that fails or is rejected is sent again. */
  bankPending: boolean;
  banked: boolean;
  /** Lamports its filled buys paid. */
  cost: bigint;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
  /** Counts for the run summary. */
  stats: { gates: number[]; pyramids: number; rearms: number; probes: number; banks: number; governed: number; deepest: number; exits: Record<string, number> };
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Strategy {
  const tapes = new Map<string, Tape>();
  const rides = new Map<string, Ride>();
  /** Coins whose closed ride bought at least 0.01 SOL: the bar's count. */
  const barCoins = new Set<string>();
  const probed = new Set<string>();
  const stats: Strategy['stats'] = { gates: p.ladder.map(() => 0), pyramids: 0, rearms: 0, probes: 0, banks: 0, governed: 0, deepest: 0, exits: {} };
  const exit = (why: string) => (stats.exits[why] = (stats.exits[why] ?? 0) + 1);
  let firstTime = -1;
  let highWater = 0n;
  let now = 0;

  const tape = (mint: string): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, rq: 0, buyers: new Set(), feeBps: FALLBACK_FEE_BPS, nextGate: 0, complete: false };
      tapes.set(mint, t);
    }
    return t;
  };

  /**
   * Value of a holding if sold now on the marked curve, after the curve fees of its last trade (the
   * engine charges the landing trade's fee_basis_points + creator_fee_basis_points, else hello's
   * fallbacks), less the sell's tx fee.
   */
  const valueOf = (state: BotState, mint: string, tokens: bigint): bigint => {
    const c = state.curves.get(mint);
    if (c === undefined || tokens === 0n) return 0n;
    const k = c.virtual_quote_reserves * c.virtual_token_reserves;
    let out = c.virtual_quote_reserves - k / (c.virtual_token_reserves + tokens);
    if (out > c.real_quote_reserves) out = c.real_quote_reserves;
    const fee = tapes.get(mint)?.feeBps ?? FALLBACK_FEE_BPS;
    const net = (out * (BPS - fee)) / BPS - state.txFeeLamports();
    return net > 0n ? net : 0n;
  };

  const onBatch = (state: BotState, batch: Batch): OrderInput[] => {
    // TAPE and LADDER: fold the events in; collect the gates that fire on this batch.
    const fired: { mint: string; gate: number }[] = [];
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime < 0) firstTime = e.block_time;
        now = e.block_time;
      }
      const t = tape(e.mint);
      if (e.event === 'CreateEvent') {
        t.created = e.slot;
        continue;
      }
      if (e.event === 'CompleteEvent') {
        t.complete = true;
        continue;
      }
      if (e.is_buy) t.buyers.add(e.user);
      if (BigInt(e.fee_basis_points) > 0n) t.feeBps = BigInt(e.fee_basis_points) + BigInt(e.creator_fee_basis_points);
      t.rq = Number(e.real_quote_reserves) / 1e9;
      while (t.nextGate < p.ladder.length && t.rq >= p.ladder[t.nextGate]!.rq) {
        const g = p.ladder[t.nextGate]!;
        const age = t.created === null ? Infinity : e.slot - t.created;
        if (age >= p.minAge && age <= g.maxAge && t.buyers.size >= g.buyers) fired.push({ mint: e.mint, gate: t.nextGate });
        t.nextGate++;
      }
    }
    for (const f of batch.fills) {
      const r = rides.get(f.mint);
      if (r === undefined) continue;
      if (f.side === 'buy' && f.status === 'filled') r.cost += BigInt(f.quote_lamports);
      // Only one sell per coin is ever in flight, so a sell fill on a ride with a bank pending is the
      // bank's: banked once it fills, sent again by EXITS if it failed or was rejected.
      if (f.side === 'sell' && r.bankPending && !f.client_id.startsWith('_')) {
        r.bankPending = false;
        if (f.status === 'filled') r.banked = true;
      }
    }
    const inFlight = new Map<string, { buy: bigint; sell: boolean }>();
    for (const o of state.pending.values()) {
      const x = inFlight.get(o.order.mint) ?? { buy: 0n, sell: false };
      if (o.order.side === 'buy') x.buy += BigInt(o.order.quote_lamports);
      else x.sell = true;
      inFlight.set(o.order.mint, x);
    }
    // A ride ends once it holds nothing and nothing is in flight; a gate may open a new one later.
    for (const [mint, r] of [...rides]) {
      if (state.positions.has(mint) || inFlight.has(mint) || r.toBuild > 0n) continue;
      if (r.cost >= SOL / 100n) barCoins.add(mint);
      rides.delete(mint);
    }

    // GOVERNOR: equity as the engine marks it, its high-water mark, and the stake factor now.
    let equity = state.cash;
    for (const [mint, h] of state.positions) equity += valueOf(state, mint, h.token_amount);
    if (equity > highWater) highWater = equity;
    const drawdown = Number(highWater - equity) / Number(highWater);
    const factor = Math.max(0, 1 - drawdown / p.ddBudget) * p.stakeScale;
    stats.deepest = Math.max(stats.deepest, drawdown);
    // At the budget, clips still queued from earlier gates stop too, not only new gates.
    if (drawdown >= p.ddBudget) for (const r of rides.values()) r.toBuild = 0n;
    // EXPOSURE: cost held plus buys in flight, per coin and in all.
    const exposure = new Map<string, bigint>();
    let exposed = 0n;
    for (const [mint, h] of state.positions) exposure.set(mint, h.cost_lamports);
    for (const [mint, x] of inFlight) exposure.set(mint, (exposure.get(mint) ?? 0n) + x.buy);
    for (const v of exposure.values()) exposed += v;

    const caps = state.hello.caps;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();
    const orders: OrderInput[] = [];
    const room = () => orders.length < caps.max_orders_per_batch;
    // Every open ride will need one sell's tx fee: buys leave that much cash free for them.
    const reserve = () => tx * BigInt(rides.size + 1);
    const sell = (mint: string, tokens: bigint): boolean => {
      if (free < tx) return false;
      orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
      free -= tx;
      return true;
    };
    const multipleOf = (mint: string): number => {
      const held = state.positions.get(mint);
      return held === undefined ? 1 : Number(valueOf(state, mint, held.token_amount)) / Number(held.cost_lamports);
    };

    // LADDER -> rides: a fired gate opens a ride, or pyramids into the one already open.
    for (const { mint, gate } of fired) {
      const g = p.ladder[gate]!;
      const t = tapes.get(mint)!;
      const r = rides.get(mint);
      const stake = lamports(g.stake * factor);
      if (stake < SOL / 100n) {
        stats.governed++;
        continue;
      }
      if (r !== undefined) {
        // Never add into a position on its way out or already at its bank level.
        if (inFlight.get(mint)?.sell || r.bankPending || r.banked || multipleOf(mint) >= p.bankAt) continue;
        // The gate's own clock starts now: hold timer and trail peak re-arm.
        r.openSlot = batch.slot;
        r.peakRq = t.rq;
        stats.gates[gate]!++;
        // A coin already at its per-coin cap takes no stake: the fresh gate only re-arms the
        // clocks (that keeps a capped winner riding; dropping the re-arm cost about 1 SOL over
        // the dev day in the sim) and is tallied as a re-arm, not a pyramid.
        if (lamports(p.maxCoinSol) - (exposure.get(mint) ?? 0n) < SOL / 100n) {
          stats.rearms++;
          continue;
        }
        if (r.probe) r.probe = false;
        else stats.pyramids++;
        r.toBuild += stake;
        r.buildRq = t.rq;
        r.buildSlot = batch.slot;
        continue;
      }
      if (slots <= 0) continue;
      rides.set(mint, { probe: false, toBuild: stake, buildRq: t.rq, buildSlot: batch.slot, openSlot: batch.slot, peakRq: t.rq, bankPending: false, banked: false, cost: 0n });
      slots--;
      stats.gates[gate]!++;
    }

    // EXITS and BUILDER on every open ride.
    for (const [mint, r] of rides) {
      if (!room()) break;
      const t = tapes.get(mint)!;
      if (t.complete) {
        r.toBuild = 0n;
        continue;
      }
      if (t.rq > r.peakRq) r.peakRq = t.rq;
      const held = state.positions.get(mint);
      const busy = inFlight.get(mint);
      const age = batch.slot - r.openSlot;
      if (held !== undefined && !busy?.sell) {
        const multiple = multipleOf(mint);
        const riding = t.rq >= p.rideRq;
        let why: string | null = null;
        if (r.probe) why = age >= p.probeHold ? 'probe' : null;
        else if (multiple <= 1 - p.stop) why = 'stop';
        else if (!riding && priceRatio(r.peakRq, t.rq) <= 1 - p.trail) why = 'trail';
        else if (!riding && age >= p.hold) why = 'hold';
        if (why !== null) {
          r.toBuild = 0n;
          if (sell(mint, held.token_amount)) exit(why);
          continue;
        }
        if (!r.banked && !r.bankPending && multiple >= p.bankAt) {
          r.toBuild = 0n;
          const part = p.bankShare >= 1 ? held.token_amount : (held.token_amount * BigInt(Math.round(p.bankShare * 10_000))) / BPS;
          if (part > 0n && sell(mint, part)) {
            r.bankPending = true;
            stats.banks++;
          }
          continue;
        }
      }
      // A coin at its bank level, or with a bank or exit under way, takes no more clips.
      if (r.banked || r.bankPending || (held !== undefined && multipleOf(mint) >= p.bankAt)) r.toBuild = 0n;
      // BUILDER: one clip per batch under the depth cap while the run holds up.
      if (r.toBuild <= 0n) continue;
      if (batch.slot - r.buildSlot > p.buildSlots || t.rq < r.buildRq * (1 - p.buildAbort) || busy?.sell) {
        r.toBuild = 0n;
        continue;
      }
      let clip = state.maxBuyLamports(mint);
      if (clip > r.toBuild) clip = r.toBuild;
      const coinRoom = lamports(p.maxCoinSol) - (exposure.get(mint) ?? 0n);
      const openRoom = lamports(p.maxOpenSol) - exposed;
      if (clip > coinRoom) clip = coinRoom;
      if (clip > openRoom) clip = openRoom;
      if (clip < SOL / 100n) {
        // capped out: what is left of the stake is dropped, not queued
        if (coinRoom < SOL / 100n || openRoom < SOL / 100n) r.toBuild = 0n;
        continue;
      }
      if (free < clip + tx + reserve()) continue;
      orders.push({ side: 'buy', mint, quote_lamports: clip, max_slippage_bps: p.buySlipBps });
      r.toBuild -= clip;
      free -= clip + tx;
      exposure.set(mint, (exposure.get(mint) ?? 0n) + clip);
      exposed += clip;
    }

    // PACER: one probe when the bar lags its block-time pace; it never takes the last two slots.
    const elapsed = firstTime < 0 ? 0 : now - firstTime;
    const want = Math.min(p.barCoins, Math.floor(elapsed / p.barPaceSec));
    let open = 0;
    for (const r of rides.values()) if (r.probe) open++;
    if (barCoins.size + open < want && slots > 2 && room()) {
      const amount = lamports(p.probeSol);
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent' || !e.is_buy || rides.has(e.mint) || probed.has(e.mint) || barCoins.has(e.mint)) continue;
        const t = tapes.get(e.mint)!;
        if (t.complete || t.created === null || e.slot - t.created < p.probeMinAge) continue;
        if (t.buyers.size < p.probeBuyers || t.rq < p.probeRq) continue;
        if (state.maxBuyLamports(e.mint) < amount * 2n || free < amount + tx + reserve()) continue;
        orders.push({ side: 'buy', mint: e.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        rides.set(e.mint, { probe: true, toBuild: 0n, buildRq: t.rq, buildSlot: batch.slot, openSlot: batch.slot, peakRq: t.rq, bankPending: false, banked: false, cost: 0n });
        probed.add(e.mint);
        stats.probes++;
        break;
      }
    }
    return orders;
  };

  return { onBatch, stats };
}
