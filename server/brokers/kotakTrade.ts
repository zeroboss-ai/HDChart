// Kotak Neo — placing, cancelling and listing orders.
//
// UNVERIFIED, and the least certain of the four. Written from memory of the Neo trade API's "quick" endpoints (the form-encoded
// `jData` body and the short field names) that go with the tradeApiLogin / tradeApiValidate login this app already uses. Kotak has
// been changing its API versions; if "Check order (no send)" does not match Kotak's current documentation, do not send a real order.

import type { BrokerOrder, BrokerPosition } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { fmtPrice, isOption, noOrderId, numOf, orderIdOf, pick, recOf, sideOf, stateOf, strOf } from '../trade/common';
import type { OrderRequest, PreparedOrder, TradeBackend, TradeCtx } from '../trade/types';
import { BrokerError } from './errors';
import { callJson, detailOf } from './http';

export interface KotakTradeOptions {
  /** the REST base Kotak assigned to this account */
  base: string;
  consumerKey: string;
  /** trade token and session id from the MPIN step */
  token: string;
  sid: string;
}

export function kotakTrade(o: KotakTradeOptions): TradeBackend {
  const headers = (form: boolean): Record<string, string> => ({
    Authorization: o.consumerKey,
    Sid: o.sid,
    Auth: o.token,
    'neo-fin-key': 'neotradeapi',
    Accept: 'application/json',
    ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
  });

  const build = (rec: InstrumentRecord, req: OrderRequest): { url: string; jData: Record<string, string> } => ({
    url: `${o.base}/quick/order/rule/ms/place`,
    jData: {
      am: 'NO', // not an after-market order
      dq: '0',
      es: isOption(rec) ? (rec.exchange === 'BFO' ? 'bse_fo' : rec.exchange === 'MCX' ? 'mcx_fo' : 'nse_fo') : rec.exchange === 'BSE' ? 'bse_cm' : 'nse_cm',
      mp: '0',
      pc: isOption(rec) ? (req.product === 'DELIVERY' ? 'NRML' : 'MIS') : req.product === 'DELIVERY' ? 'CNC' : 'MIS',
      pf: 'N',
      pr: fmtPrice(req.price, rec.tickSize),
      pt: 'L', // limit
      qt: String(req.qty),
      rt: 'DAY',
      tp: '0',
      ts: rec.tradingSymbol,
      tt: req.side === 'BUY' ? 'B' : 'S',
    },
  });

  const form = (j: Record<string, string>): string => `jData=${encodeURIComponent(JSON.stringify(j))}`;

  /** Kotak answers {stat:"Ok"} or {stat:"Not_Ok", emsg} — often with HTTP 200 */
  const unwrap = (j: unknown, what: string): Record<string, unknown> => {
    const e = recOf(j);
    const stat = strOf(e.stat).toLowerCase();
    if (stat === 'not_ok' || (stat && stat !== 'ok')) throw new BrokerError(`${what} refused: ${strOf(pick(e, 'emsg', 'errMsg', 'message')) || detailOf(j) || 'no reason given'}`, 'bad_request');
    return e;
  };

  const post = (ctx: TradeCtx, url: string, jData: Record<string, string>, what: string): Promise<unknown> => callJson(ctx.fetch, url, { method: 'POST', headers: headers(true), body: form(jData), timeoutMs: ctx.timeoutMs, what });
  const get = (ctx: TradeCtx, path: string, what: string): Promise<unknown> => callJson(ctx.fetch, `${o.base}${path}`, { headers: headers(false), timeoutMs: ctx.timeoutMs, what });

  return {
    note: 'Kotak Neo order code is the least certain of the four (Kotak changes its API versions). Compare "Check order" with Kotak\'s current documentation before a real order.',
    prepare(rec, req): PreparedOrder {
      const b = build(rec, req);
      return { method: 'POST', url: b.url, headers: Object.keys(headers(true)), body: { jData: b.jData } };
    },
    async place(rec, req, ctx) {
      const b = build(rec, req);
      const e = unwrap(await post(ctx, b.url, b.jData, 'Kotak order'), 'Kotak order');
      const id = orderIdOf(pick(e, 'nOrdNo', 'orderId', 'order_id'));
      if (!id) throw noOrderId('Kotak order');
      return { orderId: id };
    },
    async cancel(orderId, ctx) {
      unwrap(await post(ctx, `${o.base}/quick/order/cancel`, { on: orderId, am: 'NO' }, 'Kotak cancel'), 'Kotak cancel');
    },
    async orders(ctx): Promise<BrokerOrder[]> {
      const e = unwrap(await get(ctx, '/quick/user/orders', 'Kotak orders'), 'Kotak orders');
      const rows = Array.isArray(e.data) ? e.data : [];
      const out: BrokerOrder[] = [];
      for (const r of rows) {
        const x = recOf(r);
        const id = orderIdOf(pick(x, 'nOrdNo', 'orderId'));
        if (!id) continue;
        const qty = numOf(pick(x, 'qty', 'ordQty'));
        const filled = numOf(pick(x, 'fldQty', 'filledQty'));
        const status = strOf(pick(x, 'ordSt', 'stat'));
        const side = sideOf(pick(x, 'trnsTp', 'transactionType'));
        const text = strOf(x.rejRsn) || status;
        out.push({ id, ticker: strOf(pick(x, 'trdSym', 'tradingSymbol')), ...(side ? { side } : {}), qty, price: numOf(pick(x, 'prc', 'price')), filled, state: stateOf(status, filled, qty), ...(text ? { text } : {}) });
      }
      return out;
    },
    async positions(ctx): Promise<BrokerPosition[]> {
      const e = unwrap(await get(ctx, '/quick/user/positions', 'Kotak positions'), 'Kotak positions');
      const rows = Array.isArray(e.data) ? e.data : [];
      return rows.map((r): BrokerPosition => {
        const x = recOf(r);
        const buy = numOf(x.flBuyQty) + numOf(x.cfBuyQty);
        const sell = numOf(x.flSellQty) + numOf(x.cfSellQty);
        const net = buy - sell;
        const amt = net >= 0 ? numOf(x.buyAmt) + numOf(x.cfBuyAmt) : numOf(x.sellAmt) + numOf(x.cfSellAmt);
        const denom = net >= 0 ? buy : sell;
        const avgPrice = denom > 0 ? amt / denom : 0;
        const ltp = numOf(pick(x, 'ltp', 'lstTrdPrc', 'lp', 'mktPrc'));
        const rawPnl = pick(x, 'pnl', 'urmtom', 'rpnl', 'realisedPnl', 'unrealisedPnl');
        const pnl = rawPnl !== undefined ? numOf(rawPnl) : ltp > 0 && net !== 0 ? (ltp - avgPrice) * net : undefined;
        return {
          ticker: strOf(pick(x, 'trdSym', 'tradingSymbol')),
          qty: net,
          avgPrice,
          ...(ltp > 0 ? { ltp } : {}),
          ...(pnl !== undefined && Number.isFinite(pnl) ? { pnl } : {}),
          ...(strOf(x.prod) ? { product: strOf(x.prod) } : {}),
        };
      });
    },
  };
}
