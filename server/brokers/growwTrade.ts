// Groww — placing, cancelling and listing orders (cash segment only).
//
// UNVERIFIED. Written from memory of Groww's public Trade API documentation (v1 order endpoints); never run against a live account.
// Groww wants a caller-chosen `order_reference_id` per order: it is random, so a retried request cannot become a second order.

import { randomBytes } from 'node:crypto';
import type { BrokerOrder, BrokerPosition } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { isOption, noOrderId, numOf, orderIdOf, pick, recOf, sideOf, stateOf, strOf } from '../trade/common';
import type { OrderRequest, PreparedOrder, TradeBackend, TradeCtx } from '../trade/types';
import { BrokerError } from './errors';
import { callJson, detailOf } from './http';

export interface GrowwTradeOptions {
  base: string;
  token: string;
}

export function growwTrade(o: GrowwTradeOptions): TradeBackend {
  const headers = (): Record<string, string> => ({ Authorization: `Bearer ${o.token}`, Accept: 'application/json', 'x-api-version': '1.0', 'x-client-platform': 'hdchart' });

  const build = (rec: InstrumentRecord, req: OrderRequest, ref: string): { url: string; body: Record<string, unknown> } => ({
    url: `${o.base}/v1/order/create`,
    body: {
      trading_symbol: rec.tradingSymbol,
      quantity: req.qty,
      price: req.price,
      validity: 'DAY',
      exchange: isOption(rec) ? 'NSE' : rec.exchange, // an option's exchange is NSE, its segment FNO (UNVERIFIED against a real F&O order)
      segment: isOption(rec) ? 'FNO' : 'CASH',
      product: isOption(rec) ? (req.product === 'DELIVERY' ? 'NRML' : 'MIS') : req.product === 'DELIVERY' ? 'CNC' : 'MIS',
      order_type: 'LIMIT',
      transaction_type: req.side,
      order_reference_id: ref,
    },
  });

  /** Groww answers {status:"SUCCESS", payload} or {status:"FAILURE", error:{…}} */
  const unwrap = (j: unknown, what: string): Record<string, unknown> => {
    const e = recOf(j);
    const st = strOf(e.status).toUpperCase();
    if (st && st !== 'SUCCESS') throw new BrokerError(`${what} refused: ${detailOf(j) || 'no reason given'}`, 'bad_request');
    return recOf(e.payload);
  };

  const get = (ctx: TradeCtx, path: string, what: string): Promise<unknown> => callJson(ctx.fetch, `${o.base}${path}`, { headers: headers(), timeoutMs: ctx.timeoutMs, what });

  return {
    note: 'Groww order code covers shares (cash segment) and options (FNO segment). Groww requires the API access to be on a paid Trade API plan.',
    prepare(rec, req): PreparedOrder {
      const b = build(rec, req, 'pb' + 'x'.repeat(12) /* a random one is made for each real order */);
      return { method: 'POST', url: b.url, headers: [...Object.keys(headers()), 'Content-Type'], body: b.body };
    },
    async place(rec, req, ctx) {
      const b = build(rec, req, 'pb' + randomBytes(6).toString('hex'));
      const p = unwrap(await callJson(ctx.fetch, b.url, { method: 'POST', headers: headers(), json: b.body, timeoutMs: ctx.timeoutMs, what: 'Groww order' }), 'Groww order');
      const id = orderIdOf(p.groww_order_id);
      if (!id) throw noOrderId('Groww order');
      return { orderId: id };
    },
    async cancel(orderId, ctx) {
      unwrap(await callJson(ctx.fetch, `${o.base}/v1/order/cancel`, { method: 'POST', headers: headers(), json: { segment: 'CASH', groww_order_id: orderId }, timeoutMs: ctx.timeoutMs, what: 'Groww cancel' }), 'Groww cancel');
    },
    async orders(ctx): Promise<BrokerOrder[]> {
      const p = unwrap(await get(ctx, '/v1/order/list?segment=CASH&page=0&page_size=50', 'Groww orders'), 'Groww orders');
      const rows = Array.isArray(p.order_list) ? p.order_list : [];
      const out: BrokerOrder[] = [];
      for (const r of rows) {
        const x = recOf(r);
        const id = orderIdOf(x.groww_order_id);
        if (!id) continue;
        const qty = numOf(x.quantity);
        const filled = numOf(x.filled_quantity);
        const status = strOf(x.order_status);
        const side = sideOf(x.transaction_type);
        const text = strOf(x.remark) || status;
        out.push({ id, ticker: strOf(x.trading_symbol), ...(side ? { side } : {}), qty, price: numOf(x.price), filled, state: stateOf(status, filled, qty), ...(text ? { text } : {}) });
      }
      return out;
    },
    async positions(ctx): Promise<BrokerPosition[]> {
      const p = unwrap(await get(ctx, '/v1/positions/user?segment=CASH', 'Groww positions'), 'Groww positions');
      const rows = Array.isArray(p.positions) ? p.positions : [];
      return rows.map((r): BrokerPosition => {
        const x = recOf(r);
        const net = pick(x, 'net_carry_forward_quantity', 'quantity');
        const qty = net !== undefined ? numOf(net) : numOf(x.credit_quantity) - numOf(x.debit_quantity);
        const avg = numOf(pick(x, 'net_price', 'average_price')) || numOf(x.credit_price) || numOf(x.debit_price);
        return { ticker: strOf(x.trading_symbol), qty, avgPrice: avg, ...(strOf(x.product) ? { product: strOf(x.product) } : {}) };
      });
    },
  };
}
