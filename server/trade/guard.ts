// Order safety checks. They run for "Check order (no send)" and again, identically, before a real order is sent.
// Every check fails CLOSED: an unknown last price blocks the order instead of letting it through.

import type { TradeConfig } from '../config';
import type { InstrumentRecord } from '../angel/instruments';
import { SYM_RE } from '../angel/instruments';
import { isOption } from './common';
import { TradeError, type OrderRequest, type Product, type Side } from './types';

export interface Check {
  name: string;
  ok: boolean;
  note: string;
}

const SIDES = new Set<Side>(['BUY', 'SELL']);
const PRODUCTS = new Set<Product>(['INTRADAY', 'DELIVERY']);

/** Strict parse of the browser's order. Anything odd is rejected, nothing is coerced. */
export function parseOrder(body: unknown): OrderRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TradeError(400, 'bad_order', 'Expected an order object.');
  const o = body as Record<string, unknown>;
  if (typeof o.sym !== 'string' || !SYM_RE.test(o.sym)) throw new TradeError(400, 'bad_order', 'Pick a symbol first.');
  if (typeof o.side !== 'string' || !SIDES.has(o.side as Side)) throw new TradeError(400, 'bad_order', 'Side must be BUY or SELL.');
  if (typeof o.product !== 'string' || !PRODUCTS.has(o.product as Product)) throw new TradeError(400, 'bad_order', 'Product must be INTRADAY or DELIVERY.');
  if (typeof o.qty !== 'number' || !Number.isFinite(o.qty) || !Number.isInteger(o.qty) || o.qty < 1) throw new TradeError(400, 'bad_order', 'Quantity must be a whole number, at least 1.');
  if (typeof o.price !== 'number' || !Number.isFinite(o.price) || o.price <= 0) throw new TradeError(400, 'bad_order', 'Enter a limit price above zero. Market orders are not offered.');
  return { sym: o.sym, side: o.side as Side, qty: o.qty, price: o.price, product: o.product as Product };
}

/** Is `price` a multiple of `tick`, allowing for floating-point noise? */
export function onTick(price: number, tick: number): boolean {
  if (!(tick > 0)) return true;
  const n = price / tick;
  return Math.abs(n - Math.round(n)) < 1e-6 * Math.max(1, Math.abs(n));
}

/** The pure checks. `ltp` is the broker's own last price, or undefined when it could not be read. */
export function checkOrder(rec: InstrumentRecord, req: OrderRequest, ltp: number | undefined, cfg: TradeConfig): Check[] {
  const out: Check[] = [];
  const stock = rec.kind === 'stock' && (rec.exchange === 'NSE' || rec.exchange === 'BSE');
  const option = isOption(rec);
  const lot = rec.lotSize && rec.lotSize > 0 ? rec.lotSize : 1;
  out.push({
    name: 'instrument',
    ok: stock || (option && cfg.allowFno),
    note: stock
      ? `${rec.ticker} on ${rec.exchange}`
      : option
        ? cfg.allowFno
          ? `${rec.name} (option, lot ${lot})`
          : 'Option orders are switched off on this server (TRADE_ALLOW_FNO=0).'
        : rec.kind === 'future'
          ? 'Futures orders are not available — you can chart them. Options and NSE / BSE shares can be traded here.'
          : 'Only NSE / BSE shares and NSE / BSE / MCX options can be traded here. Indices are not supported.',
  });
  if (option) {
    const lots = req.qty / lot;
    const lotsOk = Number.isInteger(lots) && lots >= 1 && lots <= cfg.maxLots;
    out.push({
      name: 'quantity',
      ok: lotsOk,
      note: !Number.isInteger(lots) ? `The quantity must be a whole number of lots (1 lot = ${lot}).` : lots > cfg.maxLots ? `At most ${cfg.maxLots} lot${cfg.maxLots === 1 ? '' : 's'} per order on this server.` : `${lots} lot${lots === 1 ? '' : 's'} (${req.qty} units)`,
    });
    if (req.side === 'SELL') {
      out.push({ name: 'risk', ok: true, note: 'Selling an option you do not already hold opens a short position: your loss can be far larger than the premium you receive. Your broker\'s margin rules apply.' });
    }
  } else {
    out.push({
      name: 'quantity',
      ok: req.qty >= 1 && req.qty <= cfg.maxQty,
      note: req.qty <= cfg.maxQty ? `${req.qty} share${req.qty === 1 ? '' : 's'}` : `At most ${cfg.maxQty} shares per order on this server.`,
    });
  }
  const tick = rec.tickSize > 0 ? rec.tickSize : 0.05;
  const tickOk = onTick(req.price, tick);
  out.push({ name: 'tick', ok: tickOk, note: tickOk ? `₹${req.price} fits the ₹${tick} price step` : `The price must be a multiple of ₹${tick}.` });
  const value = req.qty * req.price;
  out.push({ name: 'value', ok: value <= cfg.maxValue, note: value <= cfg.maxValue ? `Order value about ₹${Math.round(value).toLocaleString('en-IN')}${option ? ' (premium × units)' : ''}` : `Order value ₹${Math.round(value).toLocaleString('en-IN')} is above this server's limit of ₹${Math.round(cfg.maxValue).toLocaleString('en-IN')}.` });
  const band = option ? cfg.fnoPriceBandPct : cfg.priceBandPct;
  if (ltp === undefined || !(ltp > 0)) {
    out.push({ name: 'price band', ok: false, note: 'Could not read the last traded price from your broker, so the price cannot be sanity-checked. Try again in a moment.' });
  } else {
    const dev = (req.price / ltp - 1) * 100;
    const ok = Math.abs(dev) <= band + 1e-9; // the edge itself is allowed (floating point would otherwise tip it over)
    out.push({
      name: 'price band',
      ok,
      note: ok ? `${dev >= 0 ? '+' : ''}${dev.toFixed(2)}% from the last price ₹${ltp}` : `₹${req.price} is ${dev >= 0 ? '+' : ''}${dev.toFixed(1)}% from the last price ₹${ltp}. Orders more than ${band}% away are refused (a typo guard).`,
    });
  }
  return out;
}

export const allOk = (checks: Check[]): boolean => checks.every((c) => c.ok);

/** Orders per minute per visitor, and "the same order twice within a few seconds". */
export class OrderLimiter {
  private stamps: number[] = [];
  private readonly recent = new Map<string, number>();
  constructor(
    private readonly perMin: number,
    private readonly now: () => number,
    private readonly dupWindowMs = 10_000,
  ) {}

  /** would another order be within the per-minute limit? (does not count it) */
  canSend(): boolean {
    const t = this.now();
    this.stamps = this.stamps.filter((s) => t - s < 60_000);
    return this.stamps.length < this.perMin;
  }

  retryAfterSec(): number {
    const t = this.now();
    const first = this.stamps[0];
    return first === undefined ? 1 : Math.max(1, Math.ceil((60_000 - (t - first)) / 1000));
  }

  /** is this exact order a repeat of one sent a moment ago? */
  isDuplicate(req: OrderRequest): boolean {
    const t = this.now();
    for (const [k, at] of this.recent) if (t - at > this.dupWindowMs) this.recent.delete(k);
    return this.recent.has(fingerprint(req));
  }

  /** count an order that is about to be sent */
  record(req: OrderRequest): void {
    const t = this.now();
    this.stamps.push(t);
    this.recent.set(fingerprint(req), t);
  }
}

const fingerprint = (r: OrderRequest): string => `${r.sym}|${r.side}|${r.qty}|${r.price}|${r.product}`;
