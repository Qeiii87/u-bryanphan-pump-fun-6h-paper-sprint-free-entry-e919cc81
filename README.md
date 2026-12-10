# Pump.fun 6h Paper Sprint Scalper

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Qeiii87/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Qeiii87/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for the [Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) on [make.fun](https://make.fun). Paper money only — no real funds are traded.

## Strategy

A 0.01 SOL scalper on pump.fun bonding curves, at most 5 open positions:

- **Entry, once per coin:** buy the first time a coin's real SOL reserve reaches 1 SOL, and only when the rug filter passes — the creator has not sold, at least 2 distinct buyers, sells are at most 30% of traded SOL, and no single sell took more than half the reserve.
- **Fee-aware sizing:** the buy goes in only when the per-order size cap lets the full 0.01 SOL stake through in one order. A partial buy pays the same transaction fee for less exposure, so it is never worth it.
- **Exits:** take-profit +20%, stop-loss −15%, a trailing stop armed at +20% with a 10% trail, an immediate exit when the creator sells, and a forced exit after 8 slots.

The bot is fully deterministic: no clock, no randomness, no network. Two runs on the same replay answer every batch with identical orders.

## Layout

- `main.ts` — entrypoint; wires the strategy to the vendored SDK shim.
- `strategy.ts` — the scalper: entry filter, exits, and per-coin memory.
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` shim (unchanged).

## Grade locally

From the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process --worktree
```

## Honest practice result

On the kit's dev window the bot's practice net PnL was about **−0.26 SOL** vs hold-cash 0 — a valid entry, but it only earns a prize if it beats hold-cash in the fresh final 6-hour window. The final window is new data; the dev number is not a forecast.
