// Small helpers the four broker order adapters share. Brokers answer in different shapes; these read them forgivingly, because an
// unfamiliar field must show up as "unknown", never crash a request or guess a wrong status.

import { BrokerError } from '../brokers/errors';
import type { OrderState, TradeSide } from '../../shared/protocol';
import type { OrderRequest } from './types';

export const numOf = (v: unknown): number => {
  const n = typeof v === 'string' ? parseFloat(v.replace(/,/g, '')) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : 0;
};

export const strOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

export const recOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The first non-empty value among several possible key names. */
export function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
}

/** A broker's status words → one of ours. Anything unfamiliar stays "unknown" (and the broker's own words are shown beside it). */
export function stateOf(status: string, filled: number, qty: number): OrderState {
  const s = status.toLowerCase();
  if (/reject/.test(s)) return 'rejected';
  if (/cancel/.test(s)) return 'cancelled';
  if (/partial/.test(s) || (filled > 0 && qty > 0 && filled < qty && !/complete|filled|executed|traded/.test(s))) return 'partial';
  if (/complete|filled|executed|traded/.test(s)) return 'filled';
  if (/open|pending|trigger|received|validation|new|placed|ack|queued|modify/.test(s)) return 'open';
  return 'unknown';
}

export const sideOf = (v: unknown): TradeSide | undefined => {
  const s = strOf(v).toUpperCase();
  if (s === 'BUY' || s === 'B') return 'BUY';
  if (s === 'SELL' || s === 'S') return 'SELL';
  return undefined;
};

/** A price as text with at least two decimals, and as many as the tick needs (₹0.05 → "2500.05", ₹0.005 → "12.345"). */
export function fmtPrice(price: number, tick: number): string {
  let dec = 2;
  for (let d = 2; d <= 4; d++) {
    const t = tick * 10 ** d;
    if (tick > 0 && Math.abs(t - Math.round(t)) > 1e-6) dec = d + 1;
  }
  return price.toFixed(Math.min(4, dec));
}

/** A broker's order id, made safe to show and to send back to cancel. */
export function orderIdOf(v: unknown): string {
  const s = strOf(v);
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(s) ? s : '';
}

/** What every adapter does with an answer that says "ok" but carries no order id: the order may exist, so this is NOT a plain failure. */
export function noOrderId(what: string): BrokerError {
  return new BrokerError(`${what}: the broker did not return an order number`, 'server');
}

export const productWord = (p: OrderRequest['product'], map: { DELIVERY: string; INTRADAY: string }): string => map[p];

/** an option contract (index, share, or MCX commodity option) — the only derivative that can be ordered; futures cannot */
export const isOption = (rec: { kind: string; exchange: string }): boolean => rec.kind === 'option' && (rec.exchange === 'NFO' || rec.exchange === 'BFO' || rec.exchange === 'MCX');
