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

## Layout

- `main.ts`: the entrypoint (`node /bot/main.ts`) and the chosen parameters
- `strategy.ts`: the strategy (tape, ladder, builder, exits, pacer)
- `vendor/makefun-bot.ts`: the kit's SDK shim, byte-identical
- `tools/`: research only, never run by the entry (`study.ts`, `edge.ts`, `backtest.ts`)

```sh
node tools/backtest.ts <kit dir>
```

## License

MIT
