// Contracts for sending orders. A broker adapter that can trade provides a `TradeBackend`; the hub's TradeService does everything
// that is the same for every broker (static-IP routing, arming, safety checks, rate limits) and only then calls the backend.
//
// SAFETY STANCE: every backend was written from the broker's public documentation (or from memory of it) and has NEVER been run
// against a live account. The hub says so to the visitor, and its first-order advice is "tiny limit order far from the market, then cancel".

import type { BrokerOrder, BrokerPosition, OrderRequest, OrderState, TradeProduct, TradeSide } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';

export type Side = TradeSide;
export type Product = TradeProduct;
export type { OrderRequest, OrderState, BrokerOrder, BrokerPosition };

/** What a backend would send, with every secret removed. Shown by "Check order (no send)". */
export interface PreparedOrder {
  method: 'POST' | 'DELETE' | 'PUT';
  /** full URL; no credentials, no query string with secrets */
  url: string;
  /** header NAMES only (values are secrets) */
  headers: string[];
  body: Record<string, unknown>;
}

/** The network an order call must use. `fetch` is already the proxied one when the visitor set a static-IP proxy. */
export interface TradeCtx {
  fetch: typeof fetch;
  /** the public IP the broker will see (known after "Check IP"); some brokers want it in a header */
  publicIp?: string;
  timeoutMs: number;
  now: () => number;
}

export interface TradeBackend {
  /** short note shown beside the broker's trading controls, e.g. "needs a normal Upstox access token, not the analytics one" */
  readonly note?: string;
  /** exactly what `place` would send — builds it without sending anything */
  prepare(rec: InstrumentRecord, req: OrderRequest, ctx: TradeCtx): PreparedOrder;
  place(rec: InstrumentRecord, req: OrderRequest, ctx: TradeCtx): Promise<{ orderId: string }>;
  cancel(orderId: string, ctx: TradeCtx): Promise<void>;
  orders(ctx: TradeCtx): Promise<BrokerOrder[]>;
  positions(ctx: TradeCtx): Promise<BrokerPosition[]>;
}

export class TradeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TradeError';
  }
}
