// Angel One SmartAPI — placing, cancelling and listing orders.
//
// UNVERIFIED. Written from memory of the public SmartAPI documentation (order/v1 endpoints); never run against a live account.
// "Check order (no send)" shows exactly what would be sent so it can be compared with the docs before the first real order.
// Angel notes: market and IOC orders are not allowed for API orders (this adapter only ever sends LIMIT / DAY); one static IP per client.

import type { BrokerOrder, BrokerPosition } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { fmtPrice, isOption, noOrderId, numOf, orderIdOf, pick, recOf, sideOf, stateOf, strOf } from '../trade/common';
import type { OrderRequest, PreparedOrder, TradeBackend, TradeCtx } from '../trade/types';
import { BrokerError } from './errors';
import { callJson, detailOf } from './http';

const P = '/rest/secure/angelbroking/order/v1';

export interface AngelTradeOptions {
  base: string;
  jwt: string;
  apiKey: string;
  /** placeholders used when the visitor has no checked static IP (the real values come from the hub's config) */
  localIp: string;
  publicIp: string;
  mac: string;
}

export function angelTrade(o: AngelTradeOptions): TradeBackend {
  const headers = (ctx: TradeCtx): Record<string, string> => ({
    Accept: 'application/json',
    'X-UserType': 'USER',
    'X-SourceID': 'WEB',
    'X-ClientLocalIP': o.localIp,
    'X-ClientPublicIP': ctx.publicIp ?? o.publicIp,
    'X-MACAddress': o.mac,
    'X-PrivateKey': o.apiKey,
    Authorization: `Bearer ${o.jwt}`,
  });

  const build = (rec: InstrumentRecord, req: OrderRequest): { url: string; body: Record<string, unknown> } => ({
    url: `${o.base}${P}/placeOrder`,
    body: {
      variety: 'NORMAL',
      tradingsymbol: rec.tradingSymbol,
      symboltoken: rec.token,
      transactiontype: req.side,
      exchange: rec.exchange,
      ordertype: 'LIMIT',
      // shares: INTRADAY | DELIVERY. Options: INTRADAY (squared off by the broker) | CARRYFORWARD (kept until expiry, "NRML") — UNVERIFIED against a real F&O order
      producttype: isOption(rec) ? (req.product === 'DELIVERY' ? 'CARRYFORWARD' : 'INTRADAY') : req.product,
      duration: 'DAY',
      price: fmtPrice(req.price, rec.tickSize),
      squareoff: '0',
      stoploss: '0',
      quantity: String(req.qty),
    },
  });

  /** Angel often answers HTTP 200 with {status:false, message}; that is a refusal, not a success */
  const unwrap = (j: unknown, what: string): Record<string, unknown> => {
    const e = recOf(j);
    if (e.status === false) throw new BrokerError(`${what} refused: ${detailOf(j) || 'no reason given'}`, 'bad_request', undefined, strOf(e.errorcode) || undefined);
    return e;
  };

  const call = (ctx: TradeCtx, path: string, what: string, json?: unknown): Promise<unknown> =>
    callJson(ctx.fetch, `${o.base}${P}${path}`, { method: json === undefined ? 'GET' : 'POST', headers: headers(ctx), ...(json === undefined ? {} : { json }), timeoutMs: ctx.timeoutMs, what });

  return {
    note: 'Angel One accepts API orders only from the one static IP registered on your SmartAPI app. Limit orders only. Options use the NFO / BFO / MCX segment (carry-forward or intraday); never tried against a live account.',
    prepare(rec, req, ctx): PreparedOrder {
      const b = build(rec, req);
      return { method: 'POST', url: b.url, headers: Object.keys(headers(ctx)).concat('Content-Type'), body: b.body };
    },
    async place(rec, req, ctx) {
      const b = build(rec, req);
      const e = unwrap(await callJson(ctx.fetch, b.url, { method: 'POST', headers: headers(ctx), json: b.body, timeoutMs: ctx.timeoutMs, what: 'Angel One order' }), 'Angel One order');
      const id = orderIdOf(recOf(e.data).orderid);
      if (!id) throw noOrderId('Angel One order');
      return { orderId: id };
    },
    async cancel(orderId, ctx) {
      unwrap(await call(ctx, '/cancelOrder', 'Angel One cancel', { variety: 'NORMAL', orderid: orderId }), 'Angel One cancel');
    },
    async orders(ctx): Promise<BrokerOrder[]> {
      const e = unwrap(await call(ctx, '/getOrderBook', 'Angel One orders'), 'Angel One orders');
      const rows = Array.isArray(e.data) ? e.data : [];
      const out: BrokerOrder[] = [];
      for (const r of rows) {
        const x = recOf(r);
        const id = orderIdOf(x.orderid);
        if (!id) continue;
        const qty = numOf(x.quantity);
        const filled = numOf(x.filledshares);
        const status = strOf(pick(x, 'orderstatus', 'status'));
        const side = sideOf(x.transactiontype);
        out.push({ id, ticker: strOf(x.tradingsymbol), ...(side ? { side } : {}), qty, price: numOf(x.price), filled, state: stateOf(status, filled, qty), ...(strOf(x.text) || status ? { text: strOf(x.text) || status } : {}) });
      }
      return out;
    },
    async positions(ctx): Promise<BrokerPosition[]> {
      const e = unwrap(await call(ctx, '/getPosition', 'Angel One positions'), 'Angel One positions');
      const rows = Array.isArray(e.data) ? e.data : [];
      return rows.map((r): BrokerPosition => {
        const x = recOf(r);
        const ltp = numOf(x.ltp);
        const pnl = numOf(x.pnl) || numOf(x.unrealised) + numOf(x.realised);
        return { ticker: strOf(x.tradingsymbol), qty: numOf(x.netqty), avgPrice: numOf(pick(x, 'avgnetprice', 'netprice')), ...(ltp ? { ltp } : {}), ...(pnl ? { pnl } : {}), ...(strOf(x.producttype) ? { product: strOf(x.producttype) } : {}) };
      });
    },
  };
}
