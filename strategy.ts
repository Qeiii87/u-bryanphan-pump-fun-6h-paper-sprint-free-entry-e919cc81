// strategy.ts — a deterministic pump.fun scalper for the 6h paper sprint.
//
// The bot watches every bonding curve the harness delivers and, once per coin,
// buys a fixed 0.01 SOL stake the first time the coin's real SOL reserve
// reaches 1 SOL — but only when the coin looks un-rugged and the size cap lets
// the full stake through in one order. It then holds at most 8 slots and exits
// on take-profit, stop-loss, a trailing stop, a creator sell, or time.
//
// Everything here is a pure function of the hello and batch messages: no
// clock, no randomness, no network, no environment. Two runs on the same
// replay therefore answer every batch with the same orders.

import type {
  Batch,
  Bot,
  BotState,
  OrderInput,
  Pubkey,
  TradeEventRecord,
} from './vendor/makefun-bot.ts';

/** Lamports in one SOL. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** Fixed stake per coin: 0.01 SOL (10_000_000 lamports). */
export const STAKE_LAMPORTS = 10_000_000n;

/** Entry trigger: the coin's real SOL reserve first reaches 1 SOL. */
export const ENTRY_REAL_SOL_LAMPORTS = 1_000_000_000n;

/** Never hold more than 5 positions at once. */
export const MAX_OPEN_POSITIONS = 5;

/** Take profit at +20% over the entry cost. */
export const TAKE_PROFIT_NUM = 120n;
export const TAKE_PROFIT_DEN = 100n;

/** Stop loss at -15% under the entry cost. */
export const STOP_LOSS_NUM = 85n;
export const STOP_LOSS_DEN = 100n;

/** Trailing stop: arms at +20%; exits once the value falls 10% below its peak. */
export const TRAIL_ARM_NUM = 120n;
export const TRAIL_ARM_DEN = 100n;
export const TRAIL_DROP_NUM = 90n;
export const TRAIL_DROP_DEN = 100n;

/** Forced exit this many slots after the slot the buy was decided on. */
export const MAX_HOLD_SLOTS = 8;

/** Rug filter: at least this many distinct buyers before entry. */
export const MIN_DISTINCT_BUYERS = 2;

/** Rug filter: sells may be at most 30% of all traded SOL (3 of 10). */
export const MAX_SELL_SHARE_NUM = 3n;
export const MAX_SELL_SHARE_DEN = 10n;

/** Slippage guard on every order: 5%. */
export const MAX_SLIPPAGE_BPS = 500;

/** Everything the bot remembers about one coin. */
interface CoinState {
  /** Creator from the CreateEvent or a TradeEvent; null until first seen. */
  creator: Pubkey | null;
  /** True once a sell by the creator has been seen. */
  creatorSold: boolean;
  /** Distinct wallets that bought the coin. */
  buyers: Set<Pubkey>;
  /** SOL bought into the curve so far (lamports). */
  buySol: bigint;
  /** SOL sold out of the curve so far (lamports). */
  sellSol: bigint;
  /** True once a single sell took more than half the pre-trade reserve. */
  bigSell: boolean;
  /** True once the entry decision for this coin has been taken. */
  decided: boolean;
  /** Slot the buy was decided on, once bought; null until then. */
  entrySlot: number | null;
  /** Peak marked value since the trailing stop armed; 0n while unarmed. */
  peakValue: bigint;
}

function newCoinState(): CoinState {
  return {
    creator: null,
    creatorSold: false,
    buyers: new Set<Pubkey>(),
    buySol: 0n,
    sellSol: 0n,
    bigSell: false,
    decided: false,
    entrySlot: null,
    peakValue: 0n,
  };
}

/**
 * Marked value of a holding in lamports, from the curve's virtual reserves:
 * tokens * virtual_quote / virtual_token. Null when the curve is unknown or
 * its virtual token reserve is zero, so no price exists yet.
 */
function markValue(state: BotState, mint: Pubkey, tokens: bigint): bigint | null {
  const curve = state.curves.get(mint);
  if (curve === undefined) return null;
  if (curve.virtual_token_reserves <= 0n) return null;
  return (tokens * curve.virtual_quote_reserves) / curve.virtual_token_reserves;
}

/** The scalper: per-coin memory plus the per-batch decision. */
export class Scalper {
  readonly #coins = new Map<Pubkey, CoinState>();

  #coin(mint: Pubkey): CoinState {
    let coin = this.#coins.get(mint);
    if (coin === undefined) {
      coin = newCoinState();
      this.#coins.set(mint, coin);
    }
    return coin;
  }

  /** Decide this batch's orders: exits first, then entries. */
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    this.#observe(batch);
    return [...this.#exits(state, batch), ...this.#entries(state, batch)];
  }

  /** Fold this batch's events into the per-coin memory. */
  #observe(batch: Batch): void {
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        const coin = this.#coin(event.mint);
        if (coin.creator === null) coin.creator = event.creator;
      } else if (event.event === 'TradeEvent') {
        this.#observeTrade(event);
      } else {
        // CompleteEvent: the curve is over; the harness closes any position.
        this.#coin(event.mint);
      }
    }
  }

  /** Fold one trade into its coin's rug-filter statistics. */
  #observeTrade(trade: TradeEventRecord): void {
    const coin = this.#coin(trade.mint);
    if (coin.creator === null) coin.creator = trade.creator;
    const sol = BigInt(trade.sol_amount);
    if (trade.is_buy) {
      coin.buyers.add(trade.user);
      coin.buySol += sol;
    } else {
      coin.sellSol += sol;
      if (trade.user === coin.creator) coin.creatorSold = true;
      // A sell bigger than half the pre-trade reserve: the reserve after the
      // trade is pre - sol, so sol > pre / 2 is the same as 2 * sol > post + sol.
      const post = BigInt(trade.real_sol_reserves);
      if (2n * sol > post + sol) coin.bigSell = true;
    }
  }

  /** True when a sell order for this mint is still waiting for its fill. */
  #hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'sell' && pending.order.mint === mint) return true;
    }
    return false;
  }

  /** Sell orders for positions whose exit rule fired this batch. */
  #exits(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (this.#hasPendingSell(state, mint)) continue;
      const coin = this.#coin(mint);
      const entrySlot = coin.entrySlot ?? batch.slot;
      const cost = holding.cost_lamports;
      const value = markValue(state, mint, holding.token_amount);
      let reason: string | null = null;
      if (coin.creatorSold) {
        reason = 'creator sold';
      } else if (value !== null && value <= (cost * STOP_LOSS_NUM) / STOP_LOSS_DEN) {
        reason = 'stop-loss -15%';
      } else if (
        value !== null &&
        coin.peakValue > 0n &&
        value <= (coin.peakValue * TRAIL_DROP_NUM) / TRAIL_DROP_DEN
      ) {
        reason = 'trailing stop -10% off peak';
      } else if (value !== null && value >= (cost * TAKE_PROFIT_NUM) / TAKE_PROFIT_DEN) {
        reason = 'take-profit +20%';
      } else if (batch.slot - entrySlot >= MAX_HOLD_SLOTS) {
        reason = `held ${batch.slot - entrySlot} slots`;
      }
      // Arm (or raise) the trailing stop once the value reaches +20%.
      if (
        value !== null &&
        value >= (cost * TRAIL_ARM_NUM) / TRAIL_ARM_DEN &&
        value > coin.peakValue
      ) {
        coin.peakValue = value;
      }
      if (reason !== null) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        console.error(`slot ${batch.slot}: sell ${mint.slice(0, 8)} (${reason})`);
      }
    }
    return orders;
  }

  /** Buy orders for coins reaching 1 SOL of real reserve for the first time. */
  #entries(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const txFee = state.txFeeLamports();
    let reserved = 0n;
    for (const [mint, curve] of state.curves) {
      if (state.committedPositionCount() + orders.length >= MAX_OPEN_POSITIONS) break;
      if (curve.complete) continue;
      const coin = this.#coin(mint);
      if (coin.decided) continue;
      if (curve.real_quote_reserves < ENTRY_REAL_SOL_LAMPORTS) continue;
      // First time the real reserve reaches 1 SOL: this coin gets its one
      // entry decision now, pass or fail.
      coin.decided = true;
      if (!this.#passesRugFilter(coin)) continue;
      // Fee-aware: only buy when the size cap lets the full 0.01 SOL stake
      // through in one order — a partial buy pays the same tx fee for less
      // exposure, so it is never worth it.
      if (state.maxBuyLamports(mint) < STAKE_LAMPORTS) continue;
      // Cash-aware: the stake plus this order's transaction fee must be free.
      if (state.freeCashLamports() - reserved < STAKE_LAMPORTS + txFee) continue;
      reserved += STAKE_LAMPORTS + txFee;
      coin.entrySlot = batch.slot;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: STAKE_LAMPORTS,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      console.error(`slot ${batch.slot}: buy ${mint.slice(0, 8)} 0.01 SOL`);
    }
    return orders;
  }

  /** The rug filter: all four conditions must hold at entry time. */
  #passesRugFilter(coin: CoinState): boolean {
    if (coin.creatorSold) return false;
    if (coin.buyers.size < MIN_DISTINCT_BUYERS) return false;
    const total = coin.buySol + coin.sellSol;
    if (total <= 0n) return false;
    if (coin.sellSol * MAX_SELL_SHARE_DEN > total * MAX_SELL_SHARE_NUM) return false;
    if (coin.bigSell) return false;
    return true;
  }
}

/** Build the bot object main.ts hands to runBot. */
export function createScalper(): Bot {
  const scalper = new Scalper();
  return {
    onHello(state) {
      console.error(
        `hello: capital ${state.hello.capital.lamports} lamports, ` +
          `max ${state.hello.caps.max_open_positions} open positions, ` +
          `latency ${state.hello.latency_slots} slots`,
      );
    },
    onBatch(state, batch) {
      return scalper.onBatch(state, batch);
    },
    onDone(state) {
      console.error(
        `done: cash ${state.cash} lamports, ${state.positions.size} positions left`,
      );
    },
  };
}
