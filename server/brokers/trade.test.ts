// The four order adapters against LOCAL stand-in servers. These tests prove the code sends what its author understood the broker's
// documentation to say, and reads the answers shaped like that documentation. They prove nothing about the real brokers.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../angel/instruments';
import type { OrderRequest, TradeCtx } from '../trade/types';
import { angelTrade } from './angelTrade';
import { growwTrade } from './growwTrade';
import { kotakTrade } from './kotakTrade';
import { upstoxTrade } from './upstoxTrade';

interface Hit {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
type Reply = { status?: number; json: unknown } | ((h: Hit) => { status?: number; json: unknown });

let servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r()))));
  servers = [];
});

async function stand(reply: Reply): Promise<{ base: string; hits: Hit[] }> {
  const hits: Hit[] = [];
  const s = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const h: Hit = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      hits.push(h);
      const r = typeof reply === 'function' ? reply(h) : reply;
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(r.json));
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  servers.push(s);
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, hits };
}

const rec: InstrumentRecord = {
  id: 'NSE:RELIANCE', ticker: 'RELIANCE', name: 'Reliance', exchange: 'NSE', kind: 'stock', token: '2885', tickSize: 0.05, lotSize: 1,
  exchangeType: 1, tradingSymbol: 'RELIANCE-EQ', tk: 'RELIANCE', nm: 'RELIANCE',
};
const buy: OrderRequest = { sym: 'NSE:RELIANCE', side: 'BUY', qty: 3, price: 2500.05, product: 'DELIVERY' };
const sell: OrderRequest = { sym: 'NSE:RELIANCE', side: 'SELL', qty: 1, price: 2600, product: 'INTRADAY' };
const ctx = (publicIp?: string): TradeCtx => ({ fetch: (...a) => fetch(...a), timeoutMs: 3000, now: Date.now, ...(publicIp ? { publicIp } : {}) });

describe('Angel One', () => {
  const mk = (base: string) => angelTrade({ base, jwt: 'JWT-SECRET-VALUE', apiKey: 'KEY-SECRET', localIp: '10.0.0.2', publicIp: '1.1.1.1', mac: 'AA:BB:CC:DD:EE:FF' });

  it('places a LIMIT / DAY order and reads the order id', async () => {
    const s = await stand({ json: { status: true, message: 'SUCCESS', errorcode: '', data: { script: 'RELIANCE-EQ', orderid: '240102000123', uniqueorderid: 'u' } } });
    const r = await mk(s.base).place(rec, buy, ctx('203.0.113.9'));
    expect(r).toEqual({ orderId: '240102000123' });
    const h = s.hits[0];
    expect(h.method).toBe('POST');
    expect(h.url).toBe('/rest/secure/angelbroking/order/v1/placeOrder');
    expect(JSON.parse(h.body)).toEqual({
      variety: 'NORMAL', tradingsymbol: 'RELIANCE-EQ', symboltoken: '2885', transactiontype: 'BUY', exchange: 'NSE', ordertype: 'LIMIT',
      producttype: 'DELIVERY', duration: 'DAY', price: '2500.05', squareoff: '0', stoploss: '0', quantity: '3',
    });
    expect(h.headers.authorization).toBe('Bearer JWT-SECRET-VALUE');
    expect(h.headers['x-privatekey']).toBe('KEY-SECRET');
    expect(h.headers['x-clientpublicip']).toBe('203.0.113.9'); // the checked static IP, not the placeholder
  });

  it('prepare shows the same request without secrets or any network call', async () => {
    const p = mk('http://nowhere.invalid').prepare(rec, buy, ctx());
    expect(p.url).toBe('http://nowhere.invalid/rest/secure/angelbroking/order/v1/placeOrder');
    expect(JSON.stringify(p)).not.toMatch(/JWT-SECRET|KEY-SECRET/);
    expect(p.headers).toContain('Authorization');
    expect(p.body).toMatchObject({ ordertype: 'LIMIT', quantity: '3' });
  });

  it('treats {status:false} as a refusal with the broker’s words, and a missing order id as unconfirmed', async () => {
    const s1 = await stand({ json: { status: false, message: 'Insufficient funds', errorcode: 'AB1007' } });
    await expect(mk(s1.base).place(rec, buy, ctx())).rejects.toMatchObject({ kind: 'bad_request', message: expect.stringContaining('Insufficient funds') });
    const s2 = await stand({ json: { status: true, message: 'SUCCESS', data: {} } });
    await expect(mk(s2.base).place(rec, buy, ctx())).rejects.toMatchObject({ kind: 'server' });
  });

  it('cancels, lists orders and positions', async () => {
    const s = await stand((h) => {
      if (h.url.endsWith('/cancelOrder')) return { json: { status: true, data: { orderid: '1' } } };
      if (h.url.endsWith('/getOrderBook'))
        return { json: { status: true, data: [
          { orderid: '11', tradingsymbol: 'RELIANCE-EQ', transactiontype: 'BUY', quantity: '3', price: 2500.05, filledshares: '0', orderstatus: 'open', text: '' },
          { orderid: '12', tradingsymbol: 'TCS-EQ', transactiontype: 'SELL', quantity: '2', price: 3900, filledshares: '2', status: 'complete' },
          { orderid: '13', tradingsymbol: 'INFY-EQ', transactiontype: 'BUY', quantity: '5', price: 1500, filledshares: '0', orderstatus: 'rejected', text: 'RMS:Margin Exceeds' },
          { tradingsymbol: 'no id' },
        ] } };
      return { json: { status: true, data: [{ tradingsymbol: 'RELIANCE-EQ', netqty: '3', avgnetprice: '2500.05', ltp: '2510', pnl: '30', producttype: 'DELIVERY' }] } };
    });
    const b = mk(s.base);
    await b.cancel('11', ctx());
    expect(JSON.parse(s.hits[0].body)).toEqual({ variety: 'NORMAL', orderid: '11' });
    const o = await b.orders(ctx());
    expect(o.map((x) => [x.id, x.state, x.side])).toEqual([['11', 'open', 'BUY'], ['12', 'filled', 'SELL'], ['13', 'rejected', 'BUY']]);
    expect(o[2].text).toContain('RMS');
    const p = await b.positions(ctx());
    expect(p).toEqual([{ ticker: 'RELIANCE-EQ', qty: 3, avgPrice: 2500.05, ltp: 2510, pnl: 30, product: 'DELIVERY' }]);
  });
});

describe('Upstox', () => {
  const mk = (base: string) => upstoxTrade({ base, token: 'UPSTOX-TOKEN-SECRET' });
  const up: InstrumentRecord = { ...rec, token: 'NSE_EQ|INE002A01018' };

  it('places a LIMIT / DAY order with the delivery product code', async () => {
    const s = await stand({ json: { status: 'success', data: { order_id: '240102000000009' } } });
    const r = await mk(s.base).place(up, buy, ctx());
    expect(r).toEqual({ orderId: '240102000000009' });
    expect(s.hits[0].url).toBe('/v2/order/place');
    expect(JSON.parse(s.hits[0].body)).toMatchObject({ instrument_token: 'NSE_EQ|INE002A01018', transaction_type: 'BUY', order_type: 'LIMIT', product: 'D', validity: 'DAY', price: 2500.05, quantity: 3, is_amo: false });
    expect(s.hits[0].headers.authorization).toBe('Bearer UPSTOX-TOKEN-SECRET');
    await mk(s.base).place(up, sell, ctx());
    expect(JSON.parse(s.hits[1].body)).toMatchObject({ product: 'I', transaction_type: 'SELL' });
  });

  it('a refused token explains the read-only Analytics Token', async () => {
    const s = await stand({ status: 401, json: { status: 'error', errors: [{ errorCode: 'UDAPI100050', message: 'Invalid token used to access API' }] } });
    const e = await mk(s.base).place(up, buy, ctx()).catch((x) => x);
    expect(e).toMatchObject({ kind: 'auth' });
    expect(e.message).toContain('Analytics Token');
    expect(e.message).not.toContain('UPSTOX-TOKEN-SECRET');
  });

  it('cancel uses DELETE with the order id in the query; lists parse', async () => {
    const s = await stand((h) => {
      if (h.url.startsWith('/v2/order/retrieve-all'))
        return { json: { status: 'success', data: [
          { order_id: '1', trading_symbol: 'RELIANCE', transaction_type: 'BUY', quantity: 3, filled_quantity: 1, price: 2500, status: 'open', status_message: '' },
          { order_id: '2', trading_symbol: 'TCS', transaction_type: 'SELL', quantity: 1, filled_quantity: 1, price: 3900, status: 'complete' },
          { order_id: '3', trading_symbol: 'INFY', transaction_type: 'BUY', quantity: 1, filled_quantity: 0, price: 1500, status: 'rejected', status_message: 'Price out of range' },
        ] } };
      if (h.url.startsWith('/v2/portfolio/short-term-positions')) return { json: { status: 'success', data: [{ trading_symbol: 'RELIANCE', quantity: -2, average_price: 2500, last_price: 2490, pnl: 20, product: 'I' }] } };
      return { json: { status: 'success', data: { order_id: '1' } } };
    });
    const b = mk(s.base);
    await b.cancel('1', ctx());
    expect(s.hits[0].method).toBe('DELETE');
    expect(s.hits[0].url).toBe('/v2/order/cancel?order_id=1');
    const o = await b.orders(ctx());
    expect(o.map((x) => x.state)).toEqual(['partial', 'filled', 'rejected']);
    expect(o[2].text).toBe('Price out of range');
    expect((await b.positions(ctx()))[0]).toMatchObject({ qty: -2, avgPrice: 2500, ltp: 2490, pnl: 20 });
  });
});

describe('Kotak Neo', () => {
  const mk = (base: string) => kotakTrade({ base, consumerKey: 'CONSUMER-SECRET', token: 'TRADE-TOKEN-SECRET', sid: 'SID-SECRET' });

  it('sends a form-encoded jData with the short field names', async () => {
    const s = await stand({ json: { stat: 'Ok', nOrdNo: '240102000555', stCode: 200 } });
    const r = await mk(s.base).place(rec, buy, ctx());
    expect(r).toEqual({ orderId: '240102000555' });
    const h = s.hits[0];
    expect(h.url).toBe('/quick/order/rule/ms/place');
    expect(h.headers['content-type']).toContain('application/x-www-form-urlencoded');
    expect(h.headers.authorization).toBe('CONSUMER-SECRET');
    expect(h.headers.sid).toBe('SID-SECRET');
    expect(h.headers.auth).toBe('TRADE-TOKEN-SECRET');
    expect(h.headers['neo-fin-key']).toBe('neotradeapi');
    const j = JSON.parse(decodeURIComponent(h.body.replace(/^jData=/, '')));
    expect(j).toEqual({ am: 'NO', dq: '0', es: 'nse_cm', mp: '0', pc: 'CNC', pf: 'N', pr: '2500.05', pt: 'L', qt: '3', rt: 'DAY', tp: '0', ts: 'RELIANCE-EQ', tt: 'B' });
    await mk(s.base).place({ ...rec, exchange: 'BSE' }, sell, ctx());
    expect(JSON.parse(decodeURIComponent(s.hits[1].body.replace(/^jData=/, '')))).toMatchObject({ es: 'bse_cm', pc: 'MIS', tt: 'S' });
  });

  it('prepare hides every secret', () => {
    const p = mk('http://x.invalid').prepare(rec, buy, ctx());
    expect(JSON.stringify(p)).not.toMatch(/SECRET/);
    expect(p.headers).toEqual(expect.arrayContaining(['Authorization', 'Sid', 'Auth', 'neo-fin-key']));
  });

  it('{stat:"Not_Ok"} with HTTP 200 is a refusal', async () => {
    const s = await stand({ json: { stat: 'Not_Ok', emsg: 'RMS:Rule: Check circuit limit', stCode: 1007 } });
    await expect(mk(s.base).place(rec, buy, ctx())).rejects.toMatchObject({ kind: 'bad_request', message: expect.stringContaining('circuit limit') });
  });

  it('cancel, orders and positions', async () => {
    const s = await stand((h) => {
      if (h.url.startsWith('/quick/user/orders'))
        return { json: { stat: 'Ok', data: [
          { nOrdNo: '7', trdSym: 'RELIANCE-EQ', trnsTp: 'B', qty: '3', prc: '2500.05', fldQty: '0', ordSt: 'open' },
          { nOrdNo: '8', trdSym: 'TCS-EQ', trnsTp: 'S', qty: '1', prc: '3900', fldQty: '1', ordSt: 'complete' },
          { nOrdNo: '9', trdSym: 'INFY-EQ', trnsTp: 'B', qty: '1', prc: '1500', fldQty: '0', ordSt: 'rejected', rejRsn: 'Insufficient limit' },
        ] } };
      if (h.url.startsWith('/quick/user/positions')) return { json: { stat: 'Ok', data: [{ trdSym: 'RELIANCE-EQ', flBuyQty: '5', flSellQty: '2', cfBuyQty: '0', cfSellQty: '0', buyAmt: '12500', sellAmt: '5000', cfBuyAmt: '0', cfSellAmt: '0', prod: 'MIS' }] } };
      return { json: { stat: 'Ok', nOrdNo: '7' } };
    });
    const b = mk(s.base);
    await b.cancel('7', ctx());
    expect(JSON.parse(decodeURIComponent(s.hits[0].body.replace(/^jData=/, '')))).toEqual({ on: '7', am: 'NO' });
    const o = await b.orders(ctx());
    expect(o.map((x) => [x.id, x.state, x.side])).toEqual([['7', 'open', 'BUY'], ['8', 'filled', 'SELL'], ['9', 'rejected', 'BUY']]);
    expect(o[2].text).toBe('Insufficient limit');
    expect((await b.positions(ctx()))[0]).toMatchObject({ ticker: 'RELIANCE-EQ', qty: 3, avgPrice: 2500 });
  });
});

describe('Groww', () => {
  const mk = (base: string) => growwTrade({ base, token: 'GROWW-TOKEN-SECRET' });

  it('creates a CASH LIMIT order with a fresh order_reference_id each time', async () => {
    const s = await stand({ json: { status: 'SUCCESS', payload: { groww_order_id: 'GMK39038RDS838475', order_status: 'ACKED', order_reference_id: 'x' } } });
    const b = mk(s.base);
    expect(await b.place(rec, buy, ctx())).toEqual({ orderId: 'GMK39038RDS838475' });
    await b.place(rec, sell, ctx());
    const [a, c] = s.hits.map((h) => JSON.parse(h.body));
    expect(s.hits[0].url).toBe('/v1/order/create');
    expect(a).toMatchObject({ trading_symbol: 'RELIANCE-EQ', quantity: 3, price: 2500.05, validity: 'DAY', exchange: 'NSE', segment: 'CASH', product: 'CNC', order_type: 'LIMIT', transaction_type: 'BUY' });
    expect(c).toMatchObject({ product: 'MIS', transaction_type: 'SELL' });
    expect(a.order_reference_id).toMatch(/^pb[0-9a-f]{12}$/);
    expect(a.order_reference_id).not.toBe(c.order_reference_id);
    expect(s.hits[0].headers['x-api-version']).toBe('1.0');
    expect(s.hits[0].headers.authorization).toBe('Bearer GROWW-TOKEN-SECRET');
  });

  it('FAILURE is a refusal', async () => {
    const s = await stand({ json: { status: 'FAILURE', error: { code: 'GA003', message: 'Bad request', displayMessage: 'Not enough balance' } } });
    await expect(mk(s.base).place(rec, buy, ctx())).rejects.toMatchObject({ kind: 'bad_request', message: expect.stringContaining('Not enough balance') });
  });

  it('cancel, orders, positions', async () => {
    const s = await stand((h) => {
      if (h.url.startsWith('/v1/order/list'))
        return { json: { status: 'SUCCESS', payload: { order_list: [
          { groww_order_id: 'G1', trading_symbol: 'RELIANCE', transaction_type: 'BUY', quantity: 3, price: 2500, filled_quantity: 0, order_status: 'OPEN', remark: '' },
          { groww_order_id: 'G2', trading_symbol: 'TCS', transaction_type: 'SELL', quantity: 1, price: 3900, filled_quantity: 1, order_status: 'EXECUTED' },
          { groww_order_id: 'G3', trading_symbol: 'INFY', transaction_type: 'BUY', quantity: 1, price: 1500, filled_quantity: 0, order_status: 'REJECTED', remark: 'RMS reject' },
        ] } } };
      if (h.url.startsWith('/v1/positions/user')) return { json: { status: 'SUCCESS', payload: { positions: [{ trading_symbol: 'RELIANCE', quantity: 4, net_price: 2501.5, product: 'CNC' }] } } };
      return { json: { status: 'SUCCESS', payload: { groww_order_id: 'G1', order_status: 'CANCELLATION_REQUESTED' } } };
    });
    const b = mk(s.base);
    await b.cancel('G1', ctx());
    expect(JSON.parse(s.hits[0].body)).toEqual({ segment: 'CASH', groww_order_id: 'G1' });
    const o = await b.orders(ctx());
    expect(o.map((x) => [x.id, x.state])).toEqual([['G1', 'open'], ['G2', 'filled'], ['G3', 'rejected']]);
    expect((await b.positions(ctx()))[0]).toMatchObject({ ticker: 'RELIANCE', qty: 4, avgPrice: 2501.5 });
  });
});

describe('shared', () => {
  it('a slow broker times out as a network error (the hub then says "may or may not have been placed")', async () => {
    const s = http.createServer(() => {});
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    servers.push(s);
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const e = await upstoxTrade({ base, token: 'T'.repeat(30) }).place({ ...rec, token: 'NSE_EQ|X' }, buy, { ...ctx(), timeoutMs: 150 }).catch((x) => x);
    expect(e).toMatchObject({ kind: 'network' });
    s.closeAllConnections?.();
  });
});

describe('options on every broker (what each adapter would send — UNVERIFIED against the real brokers)', () => {
  const opt: InstrumentRecord = {
    id: 'NFO:NIFTY30DEC2524000CE', ticker: 'NIFTY30DEC2524000CE', name: 'NIFTY 30 Dec 25 24000 CE', exchange: 'NFO', kind: 'option', token: 'NSE_FO|45124', tickSize: 0.05, lotSize: 75,
    exchangeType: 2, tradingSymbol: 'NIFTY25DEC2524000CE', tk: 'NIFTY30DEC2524000CE', nm: 'NIFTY 30 DEC 25 24000 CE',
  };
  const o1: OrderRequest = { sym: opt.id, side: 'BUY', qty: 150, price: 101.35, product: 'DELIVERY' };
  const o2: OrderRequest = { ...o1, side: 'SELL', product: 'INTRADAY' };

  it('Angel One: NFO exchange, CARRYFORWARD (NRML) or INTRADAY, quantity in units', () => {
    const a = angelTrade({ base: 'http://x', jwt: 'j', apiKey: 'k', localIp: '1', publicIp: '2', mac: 'm' });
    expect(a.prepare(opt, o1, ctx()).body).toMatchObject({ exchange: 'NFO', producttype: 'CARRYFORWARD', tradingsymbol: 'NIFTY25DEC2524000CE', symboltoken: 'NSE_FO|45124', quantity: '150', transactiontype: 'BUY', price: '101.35' });
    expect(a.prepare(opt, o2, ctx()).body).toMatchObject({ producttype: 'INTRADAY', transactiontype: 'SELL' });
    expect(a.prepare(rec, buy, ctx()).body).toMatchObject({ exchange: 'NSE', producttype: 'DELIVERY' }); // shares unchanged
  });
  it('Kotak Neo: nse_fo segment, NRML or MIS', () => {
    const k = kotakTrade({ base: 'http://x', consumerKey: 'c', token: 't', sid: 's' });
    const j = (r: OrderRequest, rr = opt) => (k.prepare(rr, r, ctx()).body as { jData: Record<string, string> }).jData;
    expect(j(o1)).toMatchObject({ es: 'nse_fo', pc: 'NRML', ts: 'NIFTY25DEC2524000CE', qt: '150', tt: 'B', pr: '101.35' });
    expect(j(o2)).toMatchObject({ es: 'nse_fo', pc: 'MIS', tt: 'S' });
    expect(j(buy, rec)).toMatchObject({ es: 'nse_cm', pc: 'CNC' });
  });
  it('Groww: NSE exchange, FNO segment, NRML or MIS', () => {
    const g = growwTrade({ base: 'http://x', token: 't' } as never);
    expect(g.prepare(opt, o1, ctx()).body).toMatchObject({ exchange: 'NSE', segment: 'FNO', product: 'NRML', trading_symbol: 'NIFTY25DEC2524000CE', quantity: 150, transaction_type: 'BUY' });
    expect(g.prepare(opt, o2, ctx()).body).toMatchObject({ segment: 'FNO', product: 'MIS', transaction_type: 'SELL' });
    expect(g.prepare(rec, buy, ctx()).body).toMatchObject({ exchange: 'NSE', segment: 'CASH', product: 'CNC' });
  });
  it('Upstox: the NSE_FO instrument key, D or I', () => {
    const u = upstoxTrade({ base: 'http://x', token: 't' } as never);
    expect(u.prepare(opt, o1, ctx()).body).toMatchObject({ instrument_token: 'NSE_FO|45124', product: 'D', quantity: 150, price: 101.35 });
    expect(u.prepare(opt, o2, ctx()).body).toMatchObject({ product: 'I', transaction_type: 'SELL' });
  });
});
