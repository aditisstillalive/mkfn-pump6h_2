# Demand Ladder: pump.fun 6h paper sprint bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/aditisstillalive/mkfn-pump6h_2/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/aditisstillalive/mkfn-pump6h_2/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template (`agent-fun/replay/v2`,
scenario `pumpfun-forward-6h`, ranked by net PnL). It reads the replay's JSON lines on stdin and
answers with orders on stdout. No network, no keys, no clock, no randomness.

## Idea

Only about two pump.fun coins graduate organically in a 6-hour window. Most of the 35 completions in
the dev window happen in the creation slot itself (bundled launches), out of reach with a 2-slot
latency. So the bot does not bet on graduation. It rides the next leg of a run that real demand has
already proven, and banks it.

| Subsystem | What it does |
| --- | --- |
| Tape | per coin: create slot, recorded real SOL reserve, distinct buying wallets (batch events only, never our own fills) |
| Ladder | demand gates fire on the trade that first lifts the reserve to their level, if the coin is young and enough wallets have bought; a later gate pyramids into an open ride |
| Builder | turns a gate's stake into clips, one per batch, each within the 1%-of-reserve depth cap; stops when the run stalls |
| Exits | bank at a value multiple, a price trail from the best reserve, a value stop, a hold timer; near completion the replay's close pays the top |
| Pacer | small probes on coins that already show demand keep the 20-coin round-trip bar met, paced on block time |
| Governor | marks the account as the engine does and shrinks new stakes as it falls from its high-water mark; past a 35% fall no gate opens, inside the 50% drawdown guardrail |

The ladder in `main.ts`: 10 SOL reserve with 25+ wallets within 800 slots of launch, 23 and 25 SOL with 40+
within 300, then the late stake split over 45 SOL (60+ wallets) and 50 SOL (65+). Every stake x2.5 (at most 3.5 SOL in a coin, 6 in all), built
in clips under the depth cap. Exits: bank all at 1.6x, else a 40% price trail, a 30% value stop or 200 slots.

## How it was chosen

The final is one unseen 6-hour window, so the dev day's own total was never the target.

- `tools/study.ts`: 27 of the dev window's 35 completions happen in their create slot. Only about 7
  organic graduations in 24 hours, so a graduation-only rider lives or dies on one or two coins.
- `tools/edge.ts`: a fast price-path grid of gates and exits per 6-hour slice. Demand-gated entries
  with short holds were positive in every slice under most exits.
- `tools/bootstrap.ts`: synthetic 6-hour windows, each drawing a slice's worth of coins with
  replacement and launching them at seeded random slots. Settings were tuned on windows drawn from
  half of the coins and checked on windows drawn from the other half.
- `tools/sweep.ts`: one axis at a time, so a value is kept only on a plateau. A single mid gate at
  exactly 25 SOL was a fragile peak (20 or 30 SOL lost it), which is why the late stake is spread over
  two levels. Creator-bag and sell-share filters looked good in isolation and lost in the full replay, so they were dropped.
- `tools/ddtrace.ts`: the deepest drawdowns were real losing streaks, not mark spikes, hence the governor.

## Results

Net PnL in SOL from 10 SOL of paper capital. Dev is the kit's `grade-local --driver docker`. The other
rows are the kit's local engine port on the dev day's four 6-hour slices, three slices offset by 3
hours, and 40 bootstrap 6-hour windows.

| Pass | Dev 24h (docker) | 6h slices | Offset 6h slices | Bootstrap 6h: mean / p10 / positive |
| --- | --- | --- | --- | --- |
| 1: two gates, x1 | +3.60 | +1.37 +0.94 +1.15 +0.33 | +0.47 +2.70 -1.37 | +0.60 / -0.40 / 28 of 40 |
| 2: three gates, x3, governor | +12.64 | +3.58 +0.33 +7.03 +0.74 | +1.32 +10.56 -2.45 | +2.44 / -1.48 / 33 of 40 |
| 3: late stake over 45 and 50 SOL | +16.22 | +5.21 +0.79 +5.09 +4.78 | +2.10 +9.64 -1.54 | +4.40 / +0.86 / 36 of 40 |
| 4: review fixes, mid stake over 23 and 25 SOL, x2.5, caps | +17.57 | +4.43 +2.28 +3.76 +5.44 | +1.92 +6.34 +0.07 | +3.85 / - / 36 of 40 |

Pass 4 on dev: max drawdown 0.18, 79 coins with a round trip, 90% interval +6.20 to +30.19 SOL,
+9.53 without its 3 best coins and +14.35 at twice the fees. Both executions reproduce byte for byte.

Pass 4 was chosen by worst window, p10 and drawdown on held-out contiguous time blocks. Each config
was scored on 30 bootstrap 6-hour windows from coins launched in the first 12 hours (h1) and 30
from the last 12 (h2). Bootstrap columns are mean / worst / p10; drawdown is the max over every window.

| Config (all with the review fixes) | Real 6h mean / worst | h1 boot | h2 boot | Max DD |
| --- | --- | --- | --- | --- |
| mid 25 SOL x1 stake, x3 (pass 3) | 3.73 / -1.52 | 4.42 / -1.58 / +0.64 | 3.59 / -2.59 / -1.43 | 0.32 |
| mid split 20 + 28, x3 | 1.48 / -1.05 | 0.43 / -2.37 / -1.74 | 2.76 / -3.13 / -1.20 | 0.34 |
| mid split 20 + 28, one maxAge 600 | 0.28 / -1.50 | -0.09 / -2.75 / -2.41 | 1.90 / -3.21 / -1.41 | 0.34 |
| mid single 22 / 24 / 26 / 28, x3 | 3.37 / 4.43 / 2.66 / 1.92 mean | p10 +0.36 / +0.56 / -0.84 / -2.42 | p10 -2.29 / -1.05 / -1.42 / -2.27 | 0.36-0.40 |
| mid split 23 + 25, x3 | 3.86 / -0.38 | 5.30 / -0.02 / +0.42 | 3.60 / -2.59 / -1.72 | 0.32 |
| mid split 23 + 25, x2 | 2.92 / -0.44 | 3.78 / +0.02 / +0.24 | 2.73 / -2.10 / -1.23 | 0.26 |
| mid split 23 + 25, x2.5 (chosen, plus caps 3.5 / 6 SOL) | 3.46 / +0.07 | 5.31 / +0.12 / +1.50 | 3.63 / -2.66 / -0.85 | 0.30 |

The mid gate sits on a plateau from 22 to 27 SOL that falls off from 28, so its stake is split over
23 and 25. A single maxAge for every gate lost most of the edge: the 300-slot youth limit on the mid
gate is part of the signal.

On the kit's 20 stress copies (block surrogates that stitch each coin from other coins' trade
blocks, so a run does not carry on within one coin) pass 4 loses: median -2.96, p10 -3.49, best
+1.64 SOL, 19 of 20 below zero. Max drawdown per copy stays from 0.31 to 0.38, under the 0.5 bar on
every copy, because the governor stops new stakes and queued clips at 0.35.

## Layout

- `main.ts`: the entrypoint (`node /bot/main.ts`) and the chosen parameters
- `strategy.ts`: the strategy (tape, ladder, builder, exits, pacer)
- `vendor/makefun-bot.ts`: the kit's SDK shim, byte-identical
- `tools/`: research only, never run by the entry (`study.ts`, `edge.ts`, `features.ts`, `backtest.ts`,
  `windows.ts`, `bootstrap.ts`, `sweep.ts`, `ddtrace.ts`). They import the kit's own engine port, so
  they take the unpacked kit's directory.

```sh
node tools/backtest.ts <kit dir> '<params json>'          # real windows
BOOT=30 BOOT_PART=h1 node tools/sweep.ts <kit dir> '<base json>' '{"bankAt":[1.45,1.6,1.8]}'
```

## License

MIT
