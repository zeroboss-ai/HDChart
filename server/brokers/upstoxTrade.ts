// Upstox — placing, cancelling and listing orders.
//
// UNVERIFIED. Written from memory of Upstox's public API documentation (v2 order endpoints); never run against a live account.
// The read-only Analytics Token cannot place orders: a normal access token (valid for one day) is needed.
// Upstox rule (from 1 April 2026): order calls must come from a registered static IP; one primary + one secondary per user.

import type { BrokerOrder, BrokerPosition } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { noOrderId, numOf, orderIdOf, pick, recOf, sideOf, stateOf, strOf } from '../trade/common';
import type { OrderRequest, PreparedOrder, TradeBackend, TradeCtx } from '../trade/types';
import { BrokerError } from './errors';
import { callJson } from './http';

export interface UpstoxTradeOptions {
  base: string;
  token: string;
}

const READ_ONLY_HINT = ' If you connected with the read-only Analytics Token, orders need a normal Upstox access token (valid for one day).';

export function upstoxTrade(o: UpstoxTradeOptions): TradeBackend {
  const headers = (): Record<string, string> => ({ Authorization: `Bearer ${o.token}`, Accept: 'application/json' });

  const build = (rec: InstrumentRecord, req: OrderRequest): { url: string; body: Record<string, unknown> } => ({
    url: `${o.base}/v2/order/place`,
    body: {
      quantity: req.qty,
      product: req.product === 'DELIVERY' ? 'D' : 'I',
      validity: 'DAY',
      price: req.price,
      tag: 'hdchart',
      instrument_token: rec.token, // a share: "NSE_EQ|INE002A01018"; an option: "NSE_FO|45124"
      order_type: 'LIMIT',
      transaction_type: req.side,
      disclosed_quantity: 0,
      trigger_price: 0,
      is_amo: false,
    },
  });

  /** a 401/403 on an order call is most often the wrong kind of token: say so */
  const hinted = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof BrokerError && e.kind === 'auth') throw new BrokerError(`${e.message}.${READ_ONLY_HINT}`, 'auth', e.status);
      throw e;
    }
  };

  const get = (ctx: TradeCtx, path: string, what: string): Promise<unknown> => hinted(() => callJson(ctx.fetch, `${o.base}${path}`, { headers: headers(), timeoutMs: ctx.timeoutMs, what }));

  return {
    note: 'Orders need a normal Upstox access token (valid one day), not the read-only Analytics Token. Upstox allows one primary and one secondary static IP per user.',
    prepare(rec, req): PreparedOrder {
      const b = build(rec, req);
      return { method: 'POST', url: b.url, headers: [...Object.keys(headers()), 'Content-Type'], body: b.body };
    },
    async place(rec, req, ctx) {
      const b = build(rec, req);
      const j = await hinted(() => callJson(ctx.fetch, b.url, { method: 'POST', headers: headers(), json: b.body, timeoutMs: ctx.timeoutMs, what: 'Upstox order' }));
      const id = orderIdOf(recOf(recOf(j).data).order_id);
      if (!id) throw noOrderId('Upstox order');
      return { orderId: id };
    },
    async cancel(orderId, ctx) {
      await hinted(() => callJson(ctx.fetch, `${o.base}/v2/order/cancel?order_id=${encodeURIComponent(orderId)}`, { method: 'DELETE', headers: headers(), timeoutMs: ctx.timeoutMs, what: 'Upstox cancel' }));
    },
    async orders(ctx): Promise<BrokerOrder[]> {
      const j = recOf(await get(ctx, '/v2/order/retrieve-all', 'Upstox orders'));
      const rows = Array.isArray(j.data) ? j.data : [];
      const out: BrokerOrder[] = [];
      for (const r of rows) {
        const x = recOf(r);
        const id = orderIdOf(x.order_id);
        if (!id) continue;
        const qty = numOf(x.quantity);
        const filled = numOf(x.filled_quantity);
        const status = strOf(x.status);
        const side = sideOf(x.transaction_type);
        const text = strOf(x.status_message) || status;
        out.push({ id, ticker: strOf(pick(x, 'trading_symbol', 'tradingsymbol')), ...(side ? { side } : {}), qty, price: numOf(x.price), filled, state: stateOf(status, filled, qty), ...(text ? { text } : {}) });
      }
      return out;
    },
    async positions(ctx): Promise<BrokerPosition[]> {
      const j = recOf(await get(ctx, '/v2/portfolio/short-term-positions', 'Upstox positions'));
      const rows = Array.isArray(j.data) ? j.data : [];
      return rows.map((r): BrokerPosition => {
        const x = recOf(r);
        const ltp = numOf(x.last_price);
        const pnl = numOf(x.pnl);
        return { ticker: strOf(pick(x, 'trading_symbol', 'tradingsymbol')), qty: numOf(x.quantity), avgPrice: numOf(x.average_price), ...(ltp ? { ltp } : {}), ...(pnl ? { pnl } : {}), ...(strOf(x.product) ? { product: strOf(x.product) } : {}) };
      });
    },
  };
}
