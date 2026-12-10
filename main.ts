// Pump.fun 6h Paper Sprint — fast-exit scalper (third edition).
//
// Entry: 0.01 SOL per coin, decided once when a fresh curve's real SOL
// first reaches 1 SOL and the rug filter passes (creator has not sold,
// at least 2 distinct buyers, no heavy selling). Exit: +20% take-profit,
// -15% stop-loss, trailing stop armed at +20%, dev-sell exit, forced exit
// after 8 slots. At most 5 open positions; deterministic; no I/O.
//
// Run by the grader as `node /bot/main.ts` with this directory mounted at
// /bot and cwd `/`: every path below is resolved through import.meta.url,
// never a relative path. The strategy lives in strategy.ts, the protocol
// in the vendored SDK shim (vendor/makefun-bot.ts, a byte-identical copy
// of the kit's sdk/ts/makefun-bot.ts).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

// The bot answers every replay batch through the strategy; runBot owns
// the harness protocol (hello, batches, replies, done) and keeps the
// account, curves and pending orders current before each callback.

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
