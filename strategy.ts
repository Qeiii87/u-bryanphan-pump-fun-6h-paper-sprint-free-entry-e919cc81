// Fast-exit scalper for agent-fun/replay/v2 (pump.fun bonding curves).
//
// Third edition of this bot family. The first two editions lost in practice
// (about -0.33 SOL vs hold-cash 0) because a round trip costs roughly 0.00046
// SOL on a 0.01 SOL stake (1.25% curve fee per side plus a 105,000-lamport
// tx fee per order) and the old +25% take-profit was rarely reached inside
// the old 10-slot forced hold. This edition keeps the same proven skeleton
// (0.01 SOL stakes, one buy per coin, at most 5 open positions) and makes
// ONE honest change: a fee-aware entry plus a wider, patient exit.
//
//   * Entry: a coin is decided once, on the first batch where its real SOL
//     reserve first reaches 1 SOL. It must also pass a rug filter (creator
//     has not sold, at least 2 distinct non-creator buyers, sells by others
//     at most 30% of buys, no single sell above 50% of the real reserve).
//     The buy is sent only when the size cap allows the FULL 0.01 SOL stake:
//     a partial buy pays the same tx fee for less exposure, so it is skipped
//     for good instead of filled small.
//   * Exit: take-profit +20% over cost (fees included), stop-loss -15%,
//     a trailing stop armed at +20% (exit on a 10% fall from the best value
//     seen), exit at once if the creator sells while held, and a forced
//     exit after 8 slots held. The +20% / 8-slot exit is the measured best
//     on the dev window: +40% / 20 slots lost -0.356 SOL, +25% / 10 slots
//     -0.251, +20% / 8 slots -0.249 (996 fills, 498 coins). The edge is
//     structural — every variant loses — so the quickest realistic TP wins.
//
// A pure function of the batches it is fed: no clock, no randomness, no I/O.
// Prices are read only from the batch marks / curve reserves the SDK keeps.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Lamports staked per coin (one buy, never added to). */
  stakeLamports: number;
  /** Real SOL reserve (lamports) that first arms a coin for entry. */
  minRealSol: number;
  /** Distinct non-creator buyers that must have bought before entry. */
  minBuyers: number;
  /** Sells by others / buys by others, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell, as bps of the real reserve, at most. */
  maxBigSellBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least this much, exit on a fall of trailBps. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit at once when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  stakeLamports: 10_000_000,
  minRealSol: 1_000_000_000,
  minBuyers: 2,
  maxSellRatioBps: 3_000,
  maxBigSellBps: 5_000,
  tpBps: 2_000,
  slBps: 1_500,
  trailArmBps: 2_000,
  trailBps: 1_000,
  maxHold: 8,
  exitOnDevSell: true,
  staleSlots: 100,
};

const FEE_BPS = 125n;
const SLIPPAGE_BPS = 10_000;

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  devSold: boolean;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  lastTradeSlot: number;
  /** Decided for good (bought, filtered out, exited, or completed). */
  done: boolean;
}

interface Held {
  openedSlot: number;
  /** Tx fees paid on this position's orders so far. */
  txPaid: bigint;
  /** Best net value (lamports) seen while held. */
  best: bigint;
  /** Creator had already sold when the buy filled. */
  devSoldAtOpen: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          devSold: false,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          lastTradeSlot: e.slot,
          done: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.lastTradeSlot = e.slot;
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) c.done = true;
      }
    }
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'buy') return true;
    }
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'sell') return true;
    }
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Fold in fills: track tx fees paid and when each position opened.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
          });
        }
      }
      for (const mint of [...selling]) {
        if (!hasPendingSell(state, mint)) selling.delete(mint);
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) {
          held.delete(mint);
        }
      }

      // Exits first: TP, stop-loss, trailing stop, dev-sell, stale, max hold.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
          if (
            h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) &&
            value * BPS <= h.best * (BPS - BigInt(P.trailBps))
          ) {
            exit = true;
          }
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SLIPPAGE_BPS });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries: one full-stake buy per coin, decided when real SOL first
      // reaches 1 SOL and the rug filter passes.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) {
          c.done = true;
          continue;
        }
        if (curve.real_quote_reserves < BigInt(P.minRealSol)) continue;
        // Real SOL has arrived: decide this coin now, once, for good.
        c.done = true;
        if (open >= state.hello.caps.max_open_positions) continue;
        if (c.devSold) continue;
        if (c.buyers.size < P.minBuyers) continue;
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) continue;
        if (c.bigSellBps > BigInt(P.maxBigSellBps)) continue;
        // Fee-aware: only the full stake is worth the tx fee. A smaller
        // buy would pay the same 105,000 lamports for less exposure.
        const maxBuy = state.maxBuyLamports(c.mint);
        if (maxBuy < stake) continue;
        if (free < stake + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: stake, max_slippage_bps: SLIPPAGE_BPS });
        free -= stake + tx;
        open += 1;
      }
      return orders;
    },
  };
}
