// main.ts — entrypoint for the pump.fun 6h paper sprint scalper.
//
// The grader runs `node /bot/main.ts` with its working directory at `/`, so
// this file takes nothing from the working directory: it imports the strategy
// and the vendored SDK shim by module path and lets the shim own the wire —
// one JSON line in per batch from the harness, one reply line out.
//
// The flow per run is: hello once (capital, caps, fees), then one batch per
// slot (that slot's events, marks and fills, and the orders decided on it),
// then done once (the final account, positions already flattened). The
// strategy in strategy.ts answers every batch with its orders; the shim
// validates them, echoes the batch's seq, and writes the reply to stdout.
// Diagnostics go to stderr only — stdout carries replies and nothing else.

import { runBot } from './vendor/makefun-bot.ts';
import { createScalper } from './strategy.ts';

await runBot(createScalper());
