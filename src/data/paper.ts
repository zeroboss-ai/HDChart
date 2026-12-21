// Paper trading: practice orders with pretend money, kept in THIS browser only. Nothing here talks to a broker or the hub.
//
// Honest limits (shown in the UI too): prices come from whatever feed the chart uses (free feeds are ~15 minutes late), and a
// resting limit order is filled when the price touches it, at the limit price — real exchanges have queues, partial fills and
// price improvement that a simulation cannot know.
//
// Order types (paper only — live orders are limit-only):
//   LIMIT   rests until the price touches it; fills at the limit (at the last price if it is already marketable when placed).
//   MARKET  fills at once at the last price. Refused when there is no price yet.
//   SL-M    stop-loss market: waits for the trigger (a BUY stop sits above the price, a SELL stop below), then fills at the price
//           of the tick that crossed it — a gap past the trigger fills at the gap, like a real stop.
//   SL      stop-loss limit: the trigger turns it into a limit order, which then rests like any other.
//
// OPTIONS (index and share options, ids like NFO:NIFTY30DEC2524000CE) are paper traded in whole lots; quantities are in units (lots × lot size),
// the price is the premium per unit. Buying costs the premium, selling credits it — both just move cash. Selling an option you do not hold
// (a SHORT) also blocks margin: SHORT_MARGIN_PCT of strike × units, a rough stand-in for the exchange's SPAN margin (which depends on volatility
// and the whole portfolio and is not modelled). The margin comes off the cash you can spend and is released when the short is closed.
// NOT modelled: expiry settlement (a contract that expires just keeps its last price — close it first), exercise/assignment, brokerage and taxes.
// FUTURES are not paper traded: the book refuses them.

import { MemoryStorage, defaultStorage, type StorageLike } from '../ai/store';

export type PaperSide = 'BUY' | 'SELL';
export type PaperProduct = 'INTRADAY' | 'DELIVERY';
export type PaperOrderState = 'open' | 'filled' | 'cancelled';
export type PaperOrderType = 'LIMIT' | 'MARKET' | 'SL' | 'SL-M';
export const PAPER_ORDER_TYPES: readonly PaperOrderType[] = ['LIMIT', 'MARKET', 'SL', 'SL-M'];

export interface PaperOrder {
  id: string;
  sym: string;
  side: PaperSide;
  qty: number;
  /** the limit price (LIMIT, SL); for MARKET the price it filled at; for SL-M the trigger (kept so the list has something to show) */
  price: number;
  /** options: units in one lot, and the strike (what the short margin is worked out from) */
  lot?: number;
  mpx?: number;
  product: PaperProduct;
  state: PaperOrderState;
  placedAt: number;
  filledAt?: number;
  fillPrice?: number;
  /** absent = LIMIT (orders saved before order types existed) */
  type?: PaperOrderType;
  /** SL and SL-M: the price that sets the order off */
  trigger?: number;
  /** SL: the trigger was reached and the order now rests as a limit order */
  triggered?: boolean;
  /** why an order the book cancelled by itself was cancelled */
  note?: string;
}

export interface PaperPosition {
  sym: string;
  /** net shares (options: units); negative = short (shares: Intraday only; options: either product) */
  qty: number;
  avg: number;
  /** options only: units in one lot, and the strike the short margin is worked out from */
  lot?: number;
  mpx?: number;
}

export interface PaperState {
  v: 1;
  cash: number;
  seq: number;
  realized: number;
  orders: PaperOrder[];
  positions: PaperPosition[];
}

export const PAPER_KEY = 'pb.paper.v1';
export const PAPER_START_CASH = 1_000_000;
export const MAX_OPEN_ORDERS = 50;
export const MAX_ORDERS_KEPT = 200;
export const MAX_QTY = 1_000_000;
/** an SL-M BUY fills at whatever price crosses its trigger, so cash is held for the trigger plus this much room for a gap */
export const SLM_RESERVE = 1.1;
/** margin blocked for a short option, as a share of strike × units (a rough stand-in for SPAN — see the header) */
export const SHORT_MARGIN_PCT = 0.12;
export const isOptionId = (id: string): boolean => /^NFO:[A-Z0-9&_-]+\d{2}[A-Z]{3}\d{2}\d+(?:\.\d+)?(?:CE|PE)$/i.test(id);
export const isFutureId = (id: string): boolean => /^NFO:[A-Z0-9&_-]+\d{2}[A-Z]{3}\d{2}FUT$/i.test(id);
const shortMargin = (units: number, strike: number | undefined): number => (strike !== undefined && units > 0 ? units * strike * SHORT_MARGIN_PCT : 0);

const SYM_RE = /^[A-Z][A-Z0-9]*:[\w.&-]+$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const freshState = (): PaperState => ({ v: 1, cash: PAPER_START_CASH, seq: 1, realized: 0, orders: [], positions: [] });

/** Read what storage holds, dropping anything malformed (the storage can be edited by hand or damaged). */
export function parseState(raw: string | null): PaperState {
  if (!raw) return freshState();
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return freshState();
  }
  if (!isObj(j) || j.v !== 1) return freshState();
  const cash = num(j.cash);
  const seq = num(j.seq);
  const realized = num(j.realized);
  if (cash === null || seq === null || realized === null) return freshState();
  const orders: PaperOrder[] = [];
  for (const o of Array.isArray(j.orders) ? j.orders : []) {
    if (!isObj(o)) continue;
    const price = num(o.price);
    const qty = num(o.qty);
    if (typeof o.id !== 'string' || typeof o.sym !== 'string' || !SYM_RE.test(o.sym) || price === null || price <= 0 || qty === null || !Number.isInteger(qty) || qty < 1) continue;
    if ((o.side !== 'BUY' && o.side !== 'SELL') || (o.product !== 'INTRADAY' && o.product !== 'DELIVERY')) continue;
    if (o.state !== 'open' && o.state !== 'filled' && o.state !== 'cancelled') continue;
    let type: PaperOrderType | undefined;
    if (o.type !== undefined) {
      if (!PAPER_ORDER_TYPES.includes(o.type as PaperOrderType)) continue;
      type = o.type as PaperOrderType;
    }
    const trigger = num(o.trigger);
    if ((type === 'SL' || type === 'SL-M') && (trigger === null || trigger <= 0)) continue; // a stop without a trigger can never fire: drop it
    const lot = num(o.lot);
    const mpx = num(o.mpx);
    orders.push({
      id: o.id, sym: o.sym, side: o.side, qty, price, product: o.product, state: o.state, placedAt: num(o.placedAt) ?? 0,
      ...(lot !== null && lot >= 1 && Number.isInteger(lot) ? { lot } : {}),
      ...(mpx !== null && mpx > 0 ? { mpx } : {}),
      ...(num(o.filledAt) !== null ? { filledAt: num(o.filledAt)! } : {}),
      ...(num(o.fillPrice) !== null ? { fillPrice: num(o.fillPrice)! } : {}),
      ...(type && type !== 'LIMIT' ? { type } : {}),
      ...(trigger !== null && trigger > 0 && (type === 'SL' || type === 'SL-M') ? { trigger } : {}),
      ...(o.triggered === true && type === 'SL' ? { triggered: true } : {}),
      ...(typeof o.note === 'string' && o.note ? { note: o.note.slice(0, 160) } : {}),
    });
  }
  const positions: PaperPosition[] = [];
  for (const p of Array.isArray(j.positions) ? j.positions : []) {
    if (!isObj(p)) continue;
    const qty = num(p.qty);
    const avg = num(p.avg);
    if (typeof p.sym !== 'string' || !SYM_RE.test(p.sym) || qty === null || avg === null || !Number.isInteger(qty) || qty === 0 || avg <= 0) continue;
    const lot = num(p.lot);
    const mpx = num(p.mpx);
    positions.push({ sym: p.sym, qty, avg, ...(lot !== null && lot >= 1 && Number.isInteger(lot) ? { lot } : {}), ...(mpx !== null && mpx > 0 ? { mpx } : {}) });
  }
  return { v: 1, cash, seq: Math.max(1, Math.floor(seq)), realized, orders: orders.slice(-MAX_ORDERS_KEPT), positions };
}

export interface PaperRequest {
  sym: string;
  side: PaperSide;
  qty: number;
  /** the limit price (LIMIT and SL); ignored for MARKET and SL-M */
  price: number;
  product: PaperProduct;
  /** default LIMIT */
  type?: PaperOrderType;
  /** required for SL and SL-M */
  trigger?: number;
  /** options: units in one lot (the quantity must be a whole number of lots) and the strike (for the margin of a short) */
  lot?: number;
  mpx?: number;
}
export type PlaceResult = { ok: true; order: PaperOrder } | { ok: false; message: string };

export interface PaperSummary {
  cash: number;
  realized: number;
  unrealized: number;
  /** cash plus the market value of positions (positions without a known price count at their average price) */
  equity: number;
  /** options: cash blocked as margin for short positions (it is still yours; it just cannot be spent while the short is open) */
  margin: number;
  /** equity − the starting money */
  total: number;
}

export class PaperBook {
  state: PaperState;
  private listeners = new Set<() => void>();
  readonly persistent: boolean;

  constructor(
    private readonly storage: StorageLike = defaultStorage(),
    private readonly now: () => number = Date.now,
  ) {
    this.persistent = !(storage instanceof MemoryStorage);
    let raw: string | null = null;
    try {
      raw = storage.getItem(PAPER_KEY);
    } catch {
      /* blocked storage: start fresh in memory */
    }
    this.state = parseState(raw);
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** while several orders are placed as one, nothing is saved or announced until all of them are in */
  private batching = false;

  private commit(): void {
    if (this.batching) return;
    this.state = { ...this.state, orders: this.state.orders.slice(-MAX_ORDERS_KEPT) };
    try {
      this.storage.setItem(PAPER_KEY, JSON.stringify(this.state));
    } catch {
      /* storage full or blocked: keep working in memory */
    }
    for (const l of [...this.listeners]) l();
  }

  open(): PaperOrder[] {
    return this.state.orders.filter((o) => o.state === 'open');
  }

  /** symbols whose price matters right now: an open order waits on it, or a position is marked to it */
  watching(): string[] {
    return [...new Set([...this.open().map((o) => o.sym), ...this.state.positions.map((p) => p.sym)])];
  }

  position(sym: string): PaperPosition | undefined {
    return this.state.positions.find((p) => p.sym === sym);
  }

  /** cash promised to open BUY orders */
  private reserved(): number {
    return this.open().reduce((s, o) => s + (o.side === 'BUY' ? o.qty * reservePrice(o) : 0), 0);
  }

  /** margin blocked by the short option positions held now */
  marginUsed(): number {
    return this.state.positions.reduce((s, p) => s + (p.qty < 0 ? shortMargin(-p.qty, p.mpx) : 0), 0);
  }

  /**
   * margin that open SELL orders on options would need if they all filled: per contract, the units sold beyond what is held long
   * (`extra` is an order being placed right now, counted as if it were open already)
   */
  private pendingMargin(extra?: { sym: string; qty: number; mpx: number | undefined }): number {
    const sold = new Map<string, { qty: number; mpx: number | undefined }>();
    for (const o of this.open()) {
      if (o.side !== 'SELL' || o.mpx === undefined) continue;
      const cur = sold.get(o.sym) ?? { qty: 0, mpx: o.mpx };
      cur.qty += o.qty;
      sold.set(o.sym, cur);
    }
    if (extra && extra.mpx !== undefined) {
      const cur = sold.get(extra.sym) ?? { qty: 0, mpx: extra.mpx };
      cur.qty += extra.qty;
      cur.mpx = extra.mpx;
      sold.set(extra.sym, cur);
    }
    let m = 0;
    for (const [sym, v] of sold) {
      const held = this.position(sym)?.qty ?? 0;
      const covered = Math.max(0, held); // units held long can be sold without opening a short; an existing short already counts in marginUsed
      m += shortMargin(Math.max(0, v.qty - covered), v.mpx);
    }
    return m;
  }

  /** cash that can be spent now: cash, minus what open BUY orders hold back, minus margin blocked for shorts (held and pending) */
  freeCash(): number {
    return this.state.cash - this.reserved() - this.marginUsed() - this.pendingMargin();
  }

  place(req: PaperRequest, last?: number): PlaceResult {
    const bad = (message: string): PlaceResult => ({ ok: false, message });
    const type: PaperOrderType = req.type ?? 'LIMIT';
    const known = last !== undefined && Number.isFinite(last) && last > 0 ? last : undefined;
    if (!SYM_RE.test(req.sym)) return bad('Pick a symbol first.');
    const option = isOptionId(req.sym);
    if (/^NFO:/i.test(req.sym) && !option) return bad(isFutureId(req.sym) ? 'Orders on futures are not available yet — you can chart and watch them. Options and shares can be traded.' : 'This kind of contract cannot be paper traded.');
    if (req.side !== 'BUY' && req.side !== 'SELL') return bad('Choose Buy or Sell.');
    if (req.product !== 'INTRADAY' && req.product !== 'DELIVERY') return bad('Choose Intraday or Delivery.');
    if (!PAPER_ORDER_TYPES.includes(type)) return bad('Choose Limit, Market, Stop-loss or Stop-loss market.');
    if (!Number.isInteger(req.qty) || req.qty < 1 || req.qty > MAX_QTY) return bad(option ? 'Quantity must be a whole number of lots, at least 1.' : 'Quantity must be a whole number of shares, at least 1.');
    if (option) {
      if (req.lot === undefined || !Number.isInteger(req.lot) || req.lot < 1) return bad('The lot size of this contract is not known yet, so the order cannot be placed. Try again in a moment.');
      if (req.qty % req.lot !== 0) return bad(`An option is traded in whole lots (1 lot = ${req.lot} units).`);
      if (req.mpx === undefined || !Number.isFinite(req.mpx) || req.mpx <= 0) return bad('The strike of this contract is not known, so the margin cannot be worked out.');
    }
    const needsLimit = type === 'LIMIT' || type === 'SL';
    const needsTrigger = type === 'SL' || type === 'SL-M';
    if (needsLimit && (!Number.isFinite(req.price) || req.price <= 0)) return bad('Enter a limit price above zero.');
    const trigger = req.trigger;
    if (needsTrigger && (trigger === undefined || !Number.isFinite(trigger) || trigger <= 0)) return bad('Enter a trigger price above zero.');
    if (type === 'MARKET' && known === undefined) return bad('There is no price for this symbol yet, so a market order has nothing to fill at. Wait for the price, or place a limit order.');
    if (needsTrigger) {
      // a stop only makes sense on the far side of the market: a BUY stop above the price, a SELL stop below it (a broker refuses the others too)
      if (known === undefined) return bad('There is no price for this symbol yet, so a stop cannot be placed. Wait for the price.');
      const t = trigger as number;
      if (req.side === 'BUY' && t <= known) return bad(`A stop-loss BUY triggers when the price rises to the trigger, so it must be above the current price (₹${fmtPx(known)}).`);
      if (req.side === 'SELL' && t >= known) return bad(`A stop-loss SELL triggers when the price falls to the trigger, so it must be below the current price (₹${fmtPx(known)}).`);
      if (type === 'SL' && req.side === 'BUY' && req.price < t) return bad('For a stop-loss BUY the limit price must be at or above the trigger — it is the most you will pay once triggered.');
      if (type === 'SL' && req.side === 'SELL' && req.price > t) return bad('For a stop-loss SELL the limit price must be at or below the trigger — it is the least you will accept once triggered.');
    }
    if (this.open().length >= MAX_OPEN_ORDERS) return bad(`You already have ${MAX_OPEN_ORDERS} open paper orders. Cancel some first.`);
    // the price this order is expected to cost (BUY): the limit, the last price, or the trigger with room for a gap
    const priceForValue = type === 'MARKET' ? (known as number) : type === 'SL-M' ? (trigger as number) * SLM_RESERVE : req.price;
    const value = req.qty * priceForValue;
    if (req.side === 'BUY' && value > this.freeCash() + 1e-9) return bad(`Not enough paper cash: this order needs ₹${fmt(value)}, you have ₹${fmt(this.freeCash())} free${this.marginUsed() + this.pendingMargin() > 0 ? ' (after the margin blocked for your short options)' : ''}.`);
    if (option && req.side === 'SELL') {
      // selling beyond what is held opens a short: its margin must fit in the cash that is free
      const marginNeeded = this.pendingMargin({ sym: req.sym, qty: req.qty, mpx: req.mpx }) - this.pendingMargin();
      if (marginNeeded > this.freeCash() + 1e-9) return bad(`Not enough paper margin: selling this option short blocks about ₹${fmt(marginNeeded)} (${Math.round(SHORT_MARGIN_PCT * 100)}% of strike × units — a rough stand-in for the exchange's SPAN margin), you have ₹${fmt(this.freeCash())} free.`);
    }
    if (req.side === 'SELL' && !option) {
      const held = Math.max(0, this.position(req.sym)?.qty ?? 0);
      const promised = this.open().filter((o) => o.sym === req.sym && o.side === 'SELL').reduce((s, o) => s + o.qty, 0);
      if (req.product === 'DELIVERY' && req.qty > held - promised) return bad(`You hold ${Math.max(0, held - promised)} share${held - promised === 1 ? '' : 's'} free to sell. Selling more (short) is only allowed for Intraday.`);
    }
    const stored = type === 'MARKET' ? (known as number) : type === 'SL-M' ? (trigger as number) : req.price;
    const order: PaperOrder = {
      id: `P${this.state.seq}`, sym: req.sym, side: req.side, qty: req.qty, price: stored, product: req.product, state: 'open', placedAt: this.now(),
      ...(option ? { lot: req.lot as number, mpx: req.mpx as number } : {}),
      ...(type !== 'LIMIT' ? { type } : {}),
      ...(needsTrigger ? { trigger: trigger as number } : {}),
    };
    this.state = { ...this.state, seq: this.state.seq + 1, orders: [...this.state.orders, order] };
    if (type === 'MARKET') this.fill(order.id, known as number);
    // a limit order that is already marketable at the last price fills right away, at that price (never pays more / sells for less than its limit)
    else if (type === 'LIMIT' && known !== undefined && crosses(order, known)) this.fill(order.id, known);
    this.commit();
    return { ok: true, order: this.state.orders.find((o) => o.id === order.id)! };
  }

  /**
   * Place several orders as one: either every one of them is accepted, or none is (a straddle with only one leg is not a straddle). The orders
   * are placed in the given order, each one checked against the cash and margin left by the ones before it. On a refusal the book is exactly
   * as it was and the message says which leg was refused.
   */
  placeMany(items: ReadonlyArray<{ req: PaperRequest; last?: number }>): { ok: true; orders: PaperOrder[] } | { ok: false; message: string; index: number } {
    if (items.length === 0) return { ok: false, message: 'There is nothing to place.', index: -1 };
    const before = this.state;
    const placed: PaperOrder[] = [];
    this.batching = true;
    try {
      for (let i = 0; i < items.length; i++) {
        const r = this.place(items[i].req, items[i].last);
        if (!r.ok) {
          this.state = before;
          return { ok: false, message: items.length > 1 ? `Leg ${i + 1} of ${items.length} was refused: ${r.message}` : r.message, index: i };
        }
        placed.push(r.order);
      }
    } catch (e) {
      this.state = before;
      throw e;
    } finally {
      this.batching = false;
    }
    this.commit();
    return { ok: true, orders: placed.map((o) => this.state.orders.find((x) => x.id === o.id) ?? o) };
  }

  cancel(id: string): boolean {
    const o = this.state.orders.find((x) => x.id === id);
    if (!o || o.state !== 'open') return false;
    this.state = { ...this.state, orders: this.state.orders.map((x) => (x.id === id ? { ...x, state: 'cancelled' as const } : x)) };
    this.commit();
    return true;
  }

  /** a new price for a symbol: sets off any stop it reaches and fills any open order it touches (oldest first). Returns the orders that filled. */
  onPrice(sym: string, price: number): PaperOrder[] {
    if (!Number.isFinite(price) || price <= 0) return [];
    const hit = this.open().filter((o) => o.sym === sym);
    const filled: string[] = [];
    let changed = false;
    for (const o of hit) {
      const stop = o.type === 'SL' || o.type === 'SL-M';
      if (stop && !o.triggered) {
        if (!reaches(o, price)) continue;
        if (o.type === 'SL-M') {
          // a stop-market order fills at the price that crossed the trigger (a gap fills at the gap)
          if (this.fill(o.id, price)) filled.push(o.id);
          changed = true;
          continue;
        }
        // a stop-limit order is now a limit order; if this very price already satisfies the limit it fills at this price
        this.state = { ...this.state, orders: this.state.orders.map((x) => (x.id === o.id ? { ...x, triggered: true } : x)) };
        changed = true;
        const now = this.state.orders.find((x) => x.id === o.id)!;
        if (crosses(now, price) && this.fill(o.id, price)) filled.push(o.id);
        continue;
      }
      if (crosses(o, price)) {
        if (this.fill(o.id, o.price)) filled.push(o.id); // resting orders fill AT their limit: no free price improvement
        changed = true;
      }
    }
    if (changed) this.commit();
    return filled.map((id) => this.state.orders.find((x) => x.id === id)!).filter((x) => x.state === 'filled');
  }

  /** fill an open order at `at` (a limit never gets a worse price than its limit). false = it did not fill (a stop that gapped past the cash). */
  private fill(id: string, at: number): boolean {
    const o = this.state.orders.find((x) => x.id === id);
    if (!o || o.state !== 'open') return false;
    const capped = o.type === undefined || o.type === 'LIMIT' || o.type === 'SL' ? (o.side === 'BUY' ? Math.min(at, o.price) : Math.max(at, o.price)) : at;
    const price = capped;
    if (o.side === 'BUY' && o.qty * price > this.state.cash + 1e-9) {
      // only a stop-market order can get here (it fills at any price): the gap took it past the cash it had set aside
      this.state = { ...this.state, orders: this.state.orders.map((x) => (x.id === id ? { ...x, state: 'cancelled' as const, note: `Cancelled: it triggered at ₹${fmtPx(price)}, which is more than the cash available.` } : x)) };
      return false;
    }
    let cash = this.state.cash;
    let realized = this.state.realized;
    const positions = this.state.positions.map((p) => ({ ...p }));
    let pos = positions.find((p) => p.sym === o.sym);
    if (!pos) {
      pos = { sym: o.sym, qty: 0, avg: price };
      positions.push(pos);
    }
    if (o.lot !== undefined && o.mpx !== undefined) {
      pos.lot = o.lot;
      pos.mpx = o.mpx;
    }
    const signed = o.side === 'BUY' ? o.qty : -o.qty;
    cash += o.side === 'BUY' ? -o.qty * price : o.qty * price;
    if (pos.qty === 0 || Math.sign(pos.qty) === Math.sign(signed)) {
      pos.avg = (pos.avg * Math.abs(pos.qty) + price * o.qty) / (Math.abs(pos.qty) + o.qty);
      pos.qty += signed;
    } else {
      const closing = Math.min(Math.abs(pos.qty), o.qty);
      realized += (pos.qty > 0 ? price - pos.avg : pos.avg - price) * closing;
      pos.qty += signed;
      if (Math.abs(signed) > closing) pos.avg = price; // flipped through zero: the rest opens a new position at this price
    }
    this.state = {
      ...this.state,
      cash: round2(cash),
      realized: round2(realized),
      positions: positions.filter((p) => p.qty !== 0),
      orders: this.state.orders.map((x) => (x.id === id ? { ...x, state: 'filled' as const, filledAt: this.now(), fillPrice: price } : x)),
    };
    return true;
  }

  summary(prices: Record<string, number | undefined>): PaperSummary {
    let unrealized = 0;
    let market = 0;
    for (const p of this.state.positions) {
      const last = prices[p.sym];
      const px = last !== undefined && Number.isFinite(last) && last > 0 ? last : p.avg;
      unrealized += (px - p.avg) * p.qty;
      market += px * p.qty;
    }
    const equity = this.state.cash + market;
    return { cash: this.state.cash, realized: this.state.realized, unrealized: round2(unrealized), equity: round2(equity), margin: round2(this.marginUsed()), total: round2(equity - PAPER_START_CASH) };
  }

  reset(): void {
    this.state = freshState();
    this.commit();
  }

  /** an independent copy of the book as it is now (the Trader page keeps one before each exit, so "Undo" can put it back exactly) */
  snapshot(): PaperState {
    return JSON.parse(JSON.stringify(this.state)) as PaperState;
  }

  /** put the book back exactly as a snapshot of it had been (cash, positions, orders and the realized profit all return) */
  restore(s: PaperState): void {
    this.state = JSON.parse(JSON.stringify(s)) as PaperState;
    this.commit();
  }
}

/** a limit order (or a triggered stop-limit) is touched: a BUY by a price at or below its limit, a SELL by one at or above it */
const crosses = (o: PaperOrder, price: number): boolean => (o.side === 'BUY' ? price <= o.price : price >= o.price);
/** a stop's trigger is reached: a BUY stop when the price rises to it, a SELL stop when it falls to it */
const reaches = (o: PaperOrder, price: number): boolean => (o.trigger === undefined ? false : o.side === 'BUY' ? price >= o.trigger : price <= o.trigger);
/** the price an open BUY order is expected to cost, for the cash it holds back */
const reservePrice = (o: PaperOrder): number => (o.type === 'SL-M' ? (o.trigger ?? o.price) * SLM_RESERVE : o.price);
const fmtPx = (n: number): string => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const round2 = (n: number): number => Math.round(n * 100) / 100;
const fmt = (n: number): string => Math.round(n).toLocaleString('en-IN');
