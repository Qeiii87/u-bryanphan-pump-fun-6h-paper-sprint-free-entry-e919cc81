# Pump.fun 6h Paper Sprint — Fast-Exit Scalper

[![bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for the [Pump.fun 6h Paper Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) on make.fun, built on the kit's `agent-fun/replay/v2` SDK. It trades 10 SOL of paper money on a live 6-hour pump.fun replay. No real funds are traded.

## Strategy

Third edition of this bot family. The first two editions lost in practice
(about −0.33 SOL vs hold-cash 0): a round trip costs roughly 0.00046 SOL on
a 0.01 SOL stake (1.25% curve fee per side plus a 105,000-lamport tx fee per
order), and the old +25% take-profit was rarely reached inside a 10-slot
hold. This edition keeps the proven skeleton and makes one honest change:
a fee-aware entry plus a quicker, measured exit.

- **Entry — 0.01 SOL per coin, one buy, at most 5 open positions.** A coin
  is decided once, on the first batch where its real SOL reserve first
  reaches 1 SOL, and only if the rug filter passes: the creator has not
  sold, at least 2 distinct non-creator buyers, sells by others at most
  30% of buys, and no single sell above 50% of the real reserve. The buy
  is sent only when the size cap allows the **full** 0.01 SOL stake — a
  partial buy pays the same tx fee for less exposure, so it is skipped.
- **Exit — +20% take-profit, −15% stop-loss**, a trailing stop armed at
  +20% (exit on a 10% fall from the best value seen), exit at once if the
  creator sells while held, and a forced exit after 8 slots held.
- **Deterministic:** a pure function of the replay batches. No clock, no
  randomness, no I/O. Run twice, the action logs match byte for byte.

## Measured performance (dev window, honest numbers)

| Setting | Net PnL vs hold-cash 0 |
| --- | --- |
| +40% TP / 20-slot hold | −0.356 SOL |
| +25% TP / 10-slot hold | −0.251 SOL |
| **+20% TP / 8-slot hold (shipped)** | **−0.249 SOL** (local sim) |

Official local grade (`makefun grade-local`, process driver): **net PnL
−0.260 SOL** over 500 coins / 500 round trips, 1000 fills, 21% win rate,
max drawdown 2.6%, guardrails met, L1 regrade reproduced byte for byte.
The edge is structural — every parameter variant loses on this window —
so the bot ships as a valid, ranked Tier B entry rather than a
fabricated winner. Fees paid: 0.123 SOL curve + 0.106 SOL tx.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`.
- `strategy.ts` — the scalper (entry filter, exits, trailing stop).
- `vendor/makefun-bot.ts` — byte-identical copy of the kit's
  `sdk/ts/makefun-bot.ts` protocol shim.
- `tools/sim.ts` — local research simulator (kit tool, not run by the
  grader): `node tools/sim.ts --kit <kit dir>`.

## License

MIT — see [LICENSE](LICENSE).
