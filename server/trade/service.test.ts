// The order desk end to end with a fake broker and a fake proxy: the gates, their order, and that order calls really use the proxy.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { InstrumentRecord } from '../angel/instruments';
import { BrokerError } from '../brokers/errors';
import type { BrokerLink } from '../brokers/types';
import { loadConfig, type HubConfigOverrides } from '../config';
import { startFakeProxy, type FakeProxy } from '../mock/fakeProxy';
import { PersonalSession } from '../personal';
import { silentLogger } from '../util/log';
import { TradeService } from './service';
import type { TradeBackend, TradeCtx } from './types';

const DIRECT_IP = '198.51.100.7';
const rec: InstrumentRecord = {
  id: 'NSE:RELIANCE', ticker: 'RELIANCE', name: 'Reliance', exchange: 'NSE', kind: 'stock', token: '2885', tickSize: 0.05, lotSize: 1,
  exchangeType: 1, tradingSymbol: 'RELIANCE-EQ', tk: 'RELIANCE', nm: 'RELIANCE',
};
const order = { sym: 'NSE:RELIANCE', side: 'BUY', qty: 2, price: 2500, product: 'DELIVERY' };
const optRec: InstrumentRecord = {
  id: 'NFO:NIFTY30DEC2524000CE', ticker: 'NIFTY30DEC2524000CE', name: 'NIFTY 30 Dec 25 24000 CE', exchange: 'NFO', kind: 'option', token: 'NSE_FO|45124', tickSize: 0.05, lotSize: 75,
  exchangeType: 2, tradingSymbol: 'NIFTY25DEC2524000CE', tk: 'NIFTY30DEC2524000CE', nm: 'NIFTY 30 DEC 25 24000 CE',
};
const optOrder = { sym: optRec.id, side: 'BUY', qty: 150, price: 100, product: 'DELIVERY' };

let closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.map((c) => c()));
  closers = [];
});

interface Rig {
  svc: TradeService;
  s: PersonalSession;
  proxy: FakeProxy;
  calls: { place: number; cancel: string[]; orders: number };
  setNow(t: number): void;
  setLtp(p: number | 'fail'): void;
  failNext(e: Error): void;
  brokerHits: string[];
  proxyUrl: string;
}

async function rig(over: HubConfigOverrides['trade'] & { noBackend?: boolean } = {}, envOn = true): Promise<Rig> {
  const brokerHits: string[] = [];
  const broker = http.createServer((req, res) => {
    brokerHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => broker.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => broker.close(() => r())));
  const echo = http.createServer((_q, res) => res.writeHead(200).end(JSON.stringify({ ip: '203.0.113.9' })));
  await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => echo.close(() => r())));
  const bport = (broker.address() as AddressInfo).port;
  const eport = (echo.address() as AddressInfo).port;
  const proxy = await startFakeProxy({ user: 'u', pass: 'p', route: (h, p) => (h === 'echo.test' ? { host: '127.0.0.1', port: eport } : h === 'broker.test' ? { host: '127.0.0.1', port: bport } : { host: h, port: p }) });
  closers.push(() => proxy.close());

  let now = 1_000_000;
  let ltp: number | 'fail' = 2500;
  let failNext: Error | undefined;
  const calls = { place: 0, cancel: [] as string[], orders: 0 };
  const backend: TradeBackend = {
    prepare: (r, q) => ({ method: 'POST', url: 'http://broker.test/order', headers: ['Authorization'], body: { symbol: r.tradingSymbol, qty: q.qty, price: q.price } }),
    async place(_r, _q, ctx: TradeCtx) {
      calls.place++;
      if (failNext) {
        const e = failNext;
        failNext = undefined;
        throw e;
      }
      await ctx.fetch('http://broker.test/order', { method: 'POST', body: '{}' }); // goes wherever the visitor's route says
      return { orderId: 'ORD1' };
    },
    async cancel(id) {
      calls.cancel.push(id);
    },
    async orders() {
      calls.orders++;
      return [];
    },
    async positions() {
      return [];
    },
  };
  const link = {
    broker: 'upstox', label: 'Upstox', expiresAt: undefined, close() {},
    master: { resolve: (id: string) => (id === rec.id ? rec : id === optRec.id ? optRec : undefined), search: () => [] },
    ltp: async () => {
      if (ltp === 'fail') throw new Error('no quote');
      return ltp;
    },
    ...(over.noBackend ? {} : { trade: backend }),
  } as unknown as BrokerLink;
  const cfg = loadConfig({ TRADING_ENABLED: envOn ? '1' : '0', TRADE_ALLOW_DIRECT: '0', TRADE_ALLOW_PRIVATE_PROXY: '1', IP_ECHO_URL: 'http://echo.test/ip' }, { trade: over });
  const direct = (async (u: string) => (String(u).includes('echo.test') ? new Response(JSON.stringify({ ip: DIRECT_IP })) : new Response('direct', { status: 200 }))) as unknown as typeof fetch;
  const svc = new TradeService({ cfg, log: silentLogger, now: () => now, fetchImpl: direct });
  const s = new PersonalSession('sid', link, now, () => {});
  return {
    svc, s, proxy, calls, brokerHits,
    setNow: (t) => void (now = t),
    setLtp: (p) => void (ltp = p),
    failNext: (e) => void (failNext = e),
    proxyUrl: `http://u:p@127.0.0.1:${proxy.port}`,
  };
}

async function ready(r: Rig): Promise<void> {
  await r.svc.setProxy(r.s, r.proxyUrl);
  const e = await r.svc.checkIp(r.s);
  expect(e.ok).toBe(true);
  r.svc.arm(r.s, true, true);
}

describe('gates', () => {
  it('everything is refused while the operator has not switched trading on', async () => {
    const r = await rig({}, false);
    expect(r.svc.status(r.s)).toMatchObject({ enabled: false, unverified: true });
    await expect(r.svc.place(r.s, order)).rejects.toMatchObject({ code: 'trading_off', status: 403 });
    await expect(r.svc.setProxy(r.s, r.proxyUrl)).rejects.toMatchObject({ code: 'trading_off' });
    await expect(r.svc.check(r.s, order)).rejects.toMatchObject({ code: 'trading_off' });
    await expect(r.svc.cancel(r.s, 'X1')).rejects.toMatchObject({ code: 'trading_off' });
    await expect(r.svc.orders(r.s)).rejects.toMatchObject({ code: 'trading_off' });
    expect(r.calls.place).toBe(0);
  });

  it('a broker without order code says so', async () => {
    const r = await rig({ noBackend: true } as never);
    expect(r.svc.status(r.s).supported).toBe(false);
    await expect(r.svc.place(r.s, order)).rejects.toMatchObject({ code: 'not_supported', status: 501 });
  });

  it('a real order needs arming, then a checked proxy, in that order of explanation', async () => {
    const r = await rig();
    await expect(r.svc.place(r.s, order)).rejects.toMatchObject({ code: 'not_armed' });
    expect(() => r.svc.arm(r.s, true, true)).toThrowError(/Add your static-IP proxy/); // no proxy yet
    await r.svc.setProxy(r.s, r.proxyUrl);
    expect(() => r.svc.arm(r.s, true, true)).toThrowError(/Check IP/); // proxy not checked yet
    await r.svc.checkIp(r.s);
    expect(() => r.svc.arm(r.s, true, undefined)).toThrowError(/Confirm/); // needs the explicit confirmation
    expect(r.svc.arm(r.s, true, true).armed).toBe(true);
    expect(r.calls.place).toBe(0);
  });

  it('arming expires', async () => {
    const r = await rig({ armMinutes: 5 });
    await ready(r);
    expect(r.svc.status(r.s).armed).toBe(true);
    r.setNow(1_000_000 + 4 * 60_000);
    expect(r.svc.status(r.s).armed).toBe(true);
    r.setNow(1_000_000 + 5 * 60_000 + 1);
    expect(r.svc.status(r.s).armed).toBe(false);
    await expect(r.svc.place(r.s, order)).rejects.toMatchObject({ code: 'not_armed' });
  });

  it('changing or clearing the proxy disarms', async () => {
    const r = await rig();
    await ready(r);
    await r.svc.setProxy(r.s, r.proxyUrl);
    expect(r.svc.status(r.s)).toMatchObject({ armed: false, networkReady: false });
    await r.svc.checkIp(r.s);
    r.svc.arm(r.s, true, true);
    expect(r.svc.clearProxy(r.s).armed).toBe(false);
  });

  it('disarming is always allowed', async () => {
    const r = await rig();
    await ready(r);
    expect(r.svc.arm(r.s, false, undefined).armed).toBe(false);
  });
});

describe('placing', () => {
  it('sends through the proxy, once, and tells the visitor the IP the broker saw', async () => {
    const r = await rig();
    await ready(r);
    const before = r.proxy.seen.length;
    const out = await r.svc.place(r.s, order);
    expect(out).toEqual({ orderId: 'ORD1', broker: 'upstox', fromIp: '203.0.113.9' });
    expect(r.calls.place).toBe(1);
    expect(r.proxy.seen.slice(before).join('|')).toContain('broker.test');
    expect(r.brokerHits).toContain('POST /order');
  });

  it('refuses an order that breaks a limit — and never calls the broker', async () => {
    const r = await rig();
    await ready(r);
    await expect(r.svc.place(r.s, { ...order, qty: 600, price: 10 })).rejects.toMatchObject({ code: 'order_refused', status: 422 });
    await expect(r.svc.place(r.s, { ...order, price: 2900 })).rejects.toMatchObject({ code: 'order_refused' }); // +16%
    await expect(r.svc.place(r.s, { ...order, price: 2500.01 })).rejects.toMatchObject({ code: 'order_refused' });
    await expect(r.svc.place(r.s, { ...order, qty: 500, price: 2500 })).rejects.toMatchObject({ code: 'order_refused' }); // value
    expect(r.calls.place).toBe(0);
    expect(r.brokerHits).toEqual([]);
  });

  it('sends an option order (whole lots) through the proxy — with the premium price band, not the share one', async () => {
    const r = await rig();
    await ready(r);
    r.setLtp(100);
    const before = r.proxy.seen.length;
    const out = await r.svc.place(r.s, { ...optOrder, price: 126 }); // +26 %: far outside a share's 10 % band, fine for an option
    expect(out).toMatchObject({ orderId: 'ORD1', broker: 'upstox' });
    expect(r.calls.place).toBe(1);
    expect(r.proxy.seen.slice(before).join('|')).toContain('broker.test');
  });

  it('refuses a part-lot, too many lots, a too-far price and an option when the operator switched them off — never calling the broker', async () => {
    const r = await rig();
    await ready(r);
    r.setLtp(100);
    await expect(r.svc.place(r.s, { ...optOrder, qty: 100 })).rejects.toMatchObject({ code: 'order_refused', status: 422 });
    await expect(r.svc.place(r.s, { ...optOrder, qty: 75 * 11, price: 1 })).rejects.toMatchObject({ code: 'order_refused' });
    await expect(r.svc.place(r.s, { ...optOrder, price: 140 })).rejects.toMatchObject({ code: 'order_refused' }); // +40 %
    expect(r.calls.place).toBe(0);
    const off = await rig({ allowFno: false });
    await ready(off);
    off.setLtp(100);
    await expect(off.svc.place(off.s, optOrder)).rejects.toMatchObject({ code: 'order_refused' });
    expect(off.calls.place).toBe(0);
  });

  it('"Check order" for an option shows the lots check and, for a sell, the short-position warning', async () => {
    const r = await rig();
    await ready(r);
    r.setLtp(100);
    const c = await r.svc.check(r.s, { ...optOrder, side: 'SELL' });
    expect(c.ok).toBe(true);
    expect(c.checks.find((x) => x.name === 'quantity')?.note).toBe('2 lots (150 units)');
    expect(c.checks.find((x) => x.name === 'risk')?.note).toMatch(/short position/);
    expect(c.sent).toBe(false);
    expect(r.calls.place).toBe(0);
  });

  it('refuses when the last price cannot be read', async () => {
    const r = await rig();
    await ready(r);
    r.setLtp('fail');
    await expect(r.svc.place(r.s, order)).rejects.toMatchObject({ code: 'order_refused' });
    expect(r.calls.place).toBe(0);
  });

  it('rejects a malformed order and an unknown symbol before anything else', async () => {
    const r = await rig();
    await ready(r);
    await expect(r.svc.place(r.s, { ...order, side: 'HOLD' })).rejects.toMatchObject({ code: 'bad_order' });
    await expect(r.svc.place(r.s, { ...order, sym: 'NSE:NOPE' })).rejects.toMatchObject({ code: 'unknown_symbol', status: 404 });
    expect(r.calls.place).toBe(0);
  });

  it('blocks an instant repeat, even after the first one failed to confirm', async () => {
    const r = await rig();
    await ready(r);
    r.failNext(new BrokerError('Upstox order: timed out', 'network'));
    const e = await r.svc.place(r.s, order).catch((x) => x);
    expect(e).toMatchObject({ code: 'order_unconfirmed' });
    expect(e.message).toMatch(/Orders list/);
    await expect(r.svc.place(r.s, order)).rejects.toMatchObject({ code: 'duplicate', status: 409 });
    expect(r.calls.place).toBe(1);
    // a deliberately different order is fine
    await expect(r.svc.place(r.s, { ...order, qty: 3 })).resolves.toMatchObject({ orderId: 'ORD1' });
    // and the same one after the window
    r.setNow(1_000_000 + 11_000);
    await expect(r.svc.place(r.s, order)).resolves.toMatchObject({ orderId: 'ORD1' });
  });

  it('limits orders per minute', async () => {
    const r = await rig({ ordersPerMin: 3 });
    await ready(r);
    for (let i = 1; i <= 3; i++) await r.svc.place(r.s, { ...order, qty: i });
    await expect(r.svc.place(r.s, { ...order, qty: 4 })).rejects.toMatchObject({ code: 'order_rate', status: 429 });
    expect(r.calls.place).toBe(3);
    r.setNow(1_000_000 + 61_000);
    await expect(r.svc.place(r.s, { ...order, qty: 4 })).resolves.toBeTruthy();
  });

  it('one order at a time: a second call during the first waits out', async () => {
    const r = await rig();
    await ready(r);
    const [a, b] = await Promise.allSettled([r.svc.place(r.s, order), r.svc.place(r.s, { ...order, qty: 3 })]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect((a.status === 'rejected' ? a : (b as PromiseRejectedResult)).reason).toMatchObject({ code: 'busy' });
    expect(r.calls.place).toBe(1);
  });

  it('a broker rejection comes back as a plain 422 without secrets', async () => {
    const r = await rig();
    await ready(r);
    r.failNext(new BrokerError('Upstox order failed (HTTP 400): Insufficient funds', 'bad_request', 400));
    await expect(r.svc.place(r.s, order)).rejects.toMatchObject({ code: 'order_rejected', status: 422, message: expect.stringContaining('Insufficient funds') });
  });
});

describe('check (no send)', () => {
  it('reports every gate, builds the request, sends nothing — even when armed and ready', async () => {
    const r = await rig();
    await r.svc.setProxy(r.s, r.proxyUrl);
    const c = await r.svc.check(r.s, order);
    expect(c.sent).toBe(false);
    expect(c.ok).toBe(false); // proxy unchecked, not armed
    expect(c.checks.find((x) => x.name === 'network')!.ok).toBe(false);
    expect(c.checks.find((x) => x.name === 'armed')!.ok).toBe(false);
    expect(c.request).toMatchObject({ method: 'POST', url: 'http://broker.test/order', headers: ['Authorization'], body: { symbol: 'RELIANCE-EQ', qty: 2, price: 2500 } });
    expect(c.lastPrice).toBe(2500);
    await r.svc.checkIp(r.s);
    r.svc.arm(r.s, true, true);
    const c2 = await r.svc.check(r.s, order);
    expect(c2.ok).toBe(true);
    expect(r.calls.place).toBe(0);
    expect(r.brokerHits).toEqual([]);
  });

  it('shows why an order would be refused', async () => {
    const r = await rig();
    await ready(r);
    const c = await r.svc.check(r.s, { ...order, price: 3200 });
    expect(c.ok).toBe(false);
    expect(c.checks.find((x) => x.name === 'price band')).toMatchObject({ ok: false });
  });
});

describe('cancel, orders, positions', () => {
  it('cancel needs the network to be ready but not arming', async () => {
    const r = await rig();
    await expect(r.svc.cancel(r.s, 'ORD1')).rejects.toMatchObject({ code: 'no_proxy' });
    await r.svc.setProxy(r.s, r.proxyUrl);
    await r.svc.checkIp(r.s);
    await r.svc.cancel(r.s, 'ORD1');
    expect(r.calls.cancel).toEqual(['ORD1']);
    await expect(r.svc.cancel(r.s, 'bad id!')).rejects.toMatchObject({ code: 'bad_order' });
    await expect(r.svc.cancel(r.s, undefined)).rejects.toMatchObject({ code: 'bad_order' });
  });
  it('reads need neither proxy nor arming', async () => {
    const r = await rig();
    await expect(r.svc.orders(r.s)).resolves.toEqual([]);
    await expect(r.svc.positions(r.s)).resolves.toEqual([]);
  });
  it('enriches broker positions with canonical sym, lotSize, and expiry from the master', async () => {
    const posOpt: InstrumentRecord = {
      id: 'NFO:NIFTY29DEC2626400CE',
      ticker: 'NIFTY29DEC2626400CE',
      name: 'NIFTY 29 Dec 2026 26400 CE',
      exchange: 'NFO',
      kind: 'option',
      token: '51234',
      tickSize: 0.05,
      lotSize: 65,
      deriv: { underlying: 'NIFTY', expiry: '2026-12-29', strike: 26400, right: 'CE' },
      exchangeType: 2,
      tradingSymbol: 'NIFTY26DEC26400CE',
      tk: 'NIFTY29DEC2626400CE',
      nm: 'NIFTY 29 DEC 2026 26400 CE',
    };
    const backend: TradeBackend = {
      prepare: (x, q) => ({ method: 'POST', url: 'http://broker.test/order', headers: [], body: { symbol: x.tradingSymbol, qty: q.qty } }),
      async place() {
        return { orderId: 'ORD2' };
      },
      async cancel() {},
      async orders() {
        return [];
      },
      async positions() {
        return [
          { ticker: 'NIFTY26DEC26400CE', qty: -65, avgPrice: 12.5, product: 'NRML' },
          { ticker: 'UNKNOWN_CONTRACT', qty: 10, avgPrice: 100, product: 'MIS' },
        ];
      },
    };
    const link = {
      broker: 'kotak',
      label: 'Kotak',
      expiresAt: undefined,
      close() {},
      master: {
        resolve: (id: string) => (id === posOpt.id ? posOpt : undefined),
        resolveByTradingSymbol: (ts: string) => (ts === 'NIFTY26DEC26400CE' ? posOpt : undefined),
        search: () => [],
      },
      ltp: async () => 12.5,
      trade: backend,
    } as unknown as BrokerLink;
    const cfg = loadConfig({ TRADING_ENABLED: '1', TRADE_ALLOW_DIRECT: '1' });
    const svc = new TradeService({ cfg, log: silentLogger, now: () => 1_000_000, fetchImpl: fetch });
    const s = new PersonalSession('sid2', link, 1_000_000, () => {});
    const rows = await svc.positions(s);
    expect(rows).toEqual([
      {
        ticker: 'NIFTY26DEC26400CE',
        qty: -65,
        avgPrice: 12.5,
        product: 'NRML',
        sym: 'NFO:NIFTY29DEC2626400CE',
        lotSize: 65,
        expiry: '2026-12-29',
      },
      { ticker: 'UNKNOWN_CONTRACT', qty: 10, avgPrice: 100, product: 'MIS' },
    ]);
  });
});

describe('status', () => {
  it('never exposes the proxy login', async () => {
    const r = await rig();
    await r.svc.setProxy(r.s, r.proxyUrl);
    const st = JSON.stringify(r.svc.status(r.s));
    expect(st).not.toContain('"u"');
    expect(st).not.toMatch(/:p@/);
    expect(r.svc.status(r.s).proxy).toMatchObject({ login: true, scheme: 'http' });
  });
  it('dropping the session closes the proxy', async () => {
    const r = await rig();
    await r.svc.setProxy(r.s, r.proxyUrl);
    for (const c of r.s.closers) c();
    expect(r.svc.status(r.s).proxy).toBeUndefined();
  });
});
