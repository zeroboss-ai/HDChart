// Placing orders through the real hub over HTTP: a fake Groww (login, prices, orders) and a fake static-IP proxy, no network.
// Checks the whole chain a student would use — connect, add proxy, check IP, arm, check order, place, list, cancel — plus every way
// it must refuse, and that neither the proxy password nor any token appears in a response or a log line.

import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrokerOrder, DefaultIpInfo, EgressResult, TradeCheckResult, TradePlaced, TradeStatus } from '../shared/protocol';
import { loadConfig } from './config';
import { createHub, type RunningHub } from './index';
import { GROWW_MOCK, fakeGroww, growwOrderServer } from './mock/growwMock';
import { startFakeProxy, type FakeProxy } from './mock/fakeProxy';
import { totp } from './totp';
import { formatLogLine, type Logger } from './util/log';

const PROXY_USER = 'student42';
const PROXY_PASS = 'Pr0xy-P4ss-Very-Secret';

interface Rig {
  run: RunningHub;
  port: number;
  dir: string;
  logs: string[];
  fake: ReturnType<typeof fakeGroww>;
  proxy: FakeProxy;
  proxyUrl: string;
}
const rigs: Rig[] = [];
const cleanups: Array<() => Promise<void>> = [];

async function setup(env: Record<string, string> = {}): Promise<Rig> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zt-trade-'));
  const logs: string[] = [];
  const log: Logger = {
    info: (m, f) => logs.push(formatLogLine(m, f)),
    warn: (m, f) => logs.push(formatLogLine(m, f)),
    error: (m, f) => logs.push(formatLogLine(m, f)),
  };
  const fake = fakeGroww();
  const orderSrv = await growwOrderServer(fake);
  cleanups.push(orderSrv.close);
  const proxy = await startFakeProxy({ user: PROXY_USER, pass: PROXY_PASS, route: (h, p) => (h === 'broker.test' ? { host: '127.0.0.1', port: orderSrv.port } : { host: h, port: p }) });
  cleanups.push(() => proxy.close());
  const cfg = loadConfig(
    {
      PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, DIST_DIR: path.join(dir, 'x'), INSTRUMENT_MASTER_FILE: path.join(dir, 'missing.json'), DELAYED_FEED: '0',
      GROWW_API_BASE: 'http://broker.test', GROWW_INSTRUMENTS_URL: 'http://broker.test/instrument.csv', IP_ECHO_URL: 'http://broker.test/ip',
      TRADING_ENABLED: '1', TRADE_ALLOW_DIRECT: '0', TRADE_ALLOW_PRIVATE_PROXY: '1', ...env,
    } as NodeJS.ProcessEnv,
    { timing: { pollMs: 30, restTimeoutMs: 3000, marketCheckMs: 3_600_000, clientPingMs: 3_600_000 } as never, limits: { connectPerMin: 100, connectPerAccount10Min: 100 } as never },
  );
  const run = createHub(cfg, { log, fetchImpl: fake.fetchImpl });
  const port = await run.listen();
  const rig: Rig = { run, port, dir, logs, fake, proxy, proxyUrl: `http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:${proxy.port}` };
  rigs.push(rig);
  return rig;
}

afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.run.close();
    rmSync(r.dir, { recursive: true, force: true });
  }
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json<T = unknown>(): T;
}
function req(port: number, method: string, url: string, o: { headers?: Record<string, string>; body?: unknown } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const body = o.body === undefined ? undefined : JSON.stringify(o.body);
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: { ...(body !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...o.headers } }, (res) => {
      let text = '';
      res.on('data', (d: Buffer) => (text += d.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: <T>() => JSON.parse(text) as T }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

const code = (): string => totp(GROWW_MOCK.totpSecret, Date.now() / 1000);

/** connect to the fake Groww and return a small client that carries the session cookie */
async function signIn(rig: Rig): Promise<{ get: (u: string) => Promise<Res>; post: (u: string, b?: unknown, h?: Record<string, string>) => Promise<Res>; cookie: string }> {
  const r = await req(rig.port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: GROWW_MOCK.apiKey, totp: code() } } });
  expect(r.status).toBe(200);
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  return {
    cookie,
    get: (u) => req(rig.port, 'GET', u, { headers: { cookie } }),
    post: (u, b, h) => req(rig.port, 'POST', u, { headers: { cookie, ...h }, body: b ?? {} }),
  };
}

const order = { sym: 'NSE:RELIANCE', side: 'BUY', qty: 2, price: 2900, product: 'DELIVERY' };

describe('the default IP', () => {
  it('needs a broker login, shows the IP the internet sees, and says whether this server may send orders from it', async () => {
    const rig = await setup();
    expect((await req(rig.port, 'GET', '/api/in/trade/default-ip')).status).toBe(401);
    const c = await signIn(rig);
    const off = (await c.get('/api/in/trade/default-ip')).json<DefaultIpInfo>();
    expect(off).toMatchObject({ ip: '198.51.100.7', allowed: false });
    expect(off.message).toMatch(/not set up to send orders from its own IP/);

    const rig2 = await setup({ TRADE_ALLOW_DIRECT: '1' });
    const c2 = await signIn(rig2);
    const on = (await c2.get('/api/in/trade/default-ip')).json<DefaultIpInfo>();
    expect(on).toMatchObject({ ip: '198.51.100.7', allowed: true });
    expect(on.message).toMatch(/Register exactly this IP/);
  });

  it('works while real orders are switched off, because it only shows an address', async () => {
    const rig = await setup({ TRADING_ENABLED: '0' });
    const c = await signIn(rig);
    const r = await c.get('/api/in/trade/default-ip');
    expect(r.status).toBe(200);
    expect(r.json<DefaultIpInfo>().ip).toBe('198.51.100.7');
  });
});

describe('the whole chain', () => {
  it('connect → proxy → check IP → arm → check order → place → list → cancel, all through the proxy', async () => {
    const rig = await setup();
    const c = await signIn(rig);

    let st = (await c.get('/api/in/trade/status')).json<TradeStatus>();
    expect(st).toMatchObject({ enabled: true, supported: true, broker: 'groww', networkReady: false, armed: false, unverified: true });
    expect(st.limits.maxQty).toBe(500);

    // nothing works before the proxy is in and checked
    expect((await c.post('/api/in/trade/arm', { armed: true, confirm: true })).json<{ error: string }>().error).toBe('no_proxy');
    expect((await c.post('/api/in/trade/order', { order })).json<{ error: string }>().error).toBe('not_armed');

    const set = await c.post('/api/in/trade/proxy', { url: rig.proxyUrl });
    expect(set.status).toBe(200);
    expect(set.text).not.toContain(PROXY_PASS);
    expect(set.text).not.toContain(PROXY_USER);
    st = set.json<TradeStatus>();
    expect(st.proxy).toMatchObject({ host: `127.0.0.1:${rig.proxy.port}`, scheme: 'http', login: true });
    expect(st.networkReady).toBe(false);
    expect((await c.post('/api/in/trade/arm', { armed: true, confirm: true })).json<{ error: string }>().error).toBe('proxy_unchecked');

    const ip = (await c.post('/api/in/trade/ip-check')).json<EgressResult>();
    expect(ip).toMatchObject({ ok: true, direct: '198.51.100.7', viaProxy: '203.0.113.9', same: false });

    expect((await c.post('/api/in/trade/arm', { armed: true })).status).toBe(400); // needs the explicit confirmation
    const armed = await c.post('/api/in/trade/arm', { armed: true, confirm: true });
    st = armed.json<TradeStatus>();
    expect(st).toMatchObject({ armed: true, networkReady: true });
    expect(st.proxy?.ip).toBe('203.0.113.9');
    expect(st.armedUntil).toBeGreaterThan(Date.now());

    const check = (await c.post('/api/in/trade/check', { order })).json<TradeCheckResult>();
    expect(check).toMatchObject({ sent: false, ok: true, lastPrice: 2901.5 });
    expect(check.request).toMatchObject({ method: 'POST', url: 'http://broker.test/v1/order/create', body: { trading_symbol: 'RELIANCE', quantity: 2, price: 2900, segment: 'CASH', order_type: 'LIMIT', product: 'CNC' } });
    expect(JSON.stringify(check)).not.toContain(GROWW_MOCK.token);
    expect(rig.fake.st.orders).toHaveLength(0); // checking sent nothing

    const placed = await c.post('/api/in/trade/order', { order });
    expect(placed.status).toBe(200);
    expect(placed.json<TradePlaced>()).toEqual({ orderId: 'GMK000001', broker: 'groww', fromIp: '203.0.113.9' });
    expect(rig.fake.st.orders).toHaveLength(1);
    expect(rig.fake.st.orders[0]).toMatchObject({ trading_symbol: 'RELIANCE', transaction_type: 'BUY', quantity: 2, price: 2900, viaProxy: true });
    expect(rig.proxy.seen.join('|')).toContain('broker.test'); // the order (and the IP check) went through the proxy, not this server's own route

    const list = (await c.get('/api/in/trade/orders')).json<{ orders: BrokerOrder[] }>().orders;
    expect(list).toEqual([expect.objectContaining({ id: 'GMK000001', ticker: 'RELIANCE', side: 'BUY', qty: 2, price: 2900, state: 'open' })]);

    expect((await c.post('/api/in/trade/cancel', { orderId: 'GMK000001' })).status).toBe(204);
    expect((await c.get('/api/in/trade/orders')).json<{ orders: BrokerOrder[] }>().orders[0].state).toBe('cancelled');
    expect((await c.get('/api/in/trade/positions')).json<{ positions: unknown[] }>().positions).toEqual([]);

    // nothing sensitive in any log line
    const all = rig.logs.join('\n');
    expect(all).not.toContain(PROXY_PASS);
    expect(all).not.toContain(GROWW_MOCK.token);
    expect(all).toMatch(/order sent/);
  });

  it('refuses unsafe orders with a plain reason and sends nothing', async () => {
    const rig = await setup();
    const c = await signIn(rig);
    await c.post('/api/in/trade/proxy', { url: rig.proxyUrl });
    await c.post('/api/in/trade/ip-check');
    await c.post('/api/in/trade/arm', { armed: true, confirm: true });
    const far = await c.post('/api/in/trade/order', { order: { ...order, price: 3400 } });
    expect(far.status).toBe(422);
    expect(far.json<{ error: string; message: string }>()).toMatchObject({ error: 'order_refused', message: expect.stringContaining('last price') });
    expect((await c.post('/api/in/trade/order', { order: { ...order, qty: 501, price: 10 } })).json<{ error: string }>().error).toBe('order_refused');
    expect((await c.post('/api/in/trade/order', { order: { ...order, side: 'SHORT' } })).json<{ error: string }>().error).toBe('bad_order');
    const idx = await c.post('/api/in/trade/order', { order: { ...order, sym: 'NSE:NIFTY' } }); // an index is not a share
    expect(idx.status).toBe(422);
    expect(idx.json<{ message: string }>().message).toMatch(/shares/);
    expect((await c.post('/api/in/trade/order', { order: { ...order, sym: 'NSE:NOSUCHCO' } })).status).toBe(404);
    expect((await c.post('/api/in/trade/order', {})).json<{ error: string }>().error).toBe('bad_order');
    expect(rig.fake.st.orders).toHaveLength(0);
  });

  it('a repeated click is caught, and the per-minute limit holds', async () => {
    const rig = await setup({ TRADE_ORDERS_PER_MIN: '2' });
    const c = await signIn(rig);
    await c.post('/api/in/trade/proxy', { url: rig.proxyUrl });
    await c.post('/api/in/trade/ip-check');
    await c.post('/api/in/trade/arm', { armed: true, confirm: true });
    expect((await c.post('/api/in/trade/order', { order })).status).toBe(200);
    expect((await c.post('/api/in/trade/order', { order })).json<{ error: string }>().error).toBe('duplicate');
    expect((await c.post('/api/in/trade/order', { order: { ...order, qty: 3 } })).status).toBe(200);
    expect((await c.post('/api/in/trade/order', { order: { ...order, qty: 4 } })).status).toBe(429);
    expect(rig.fake.st.orders).toHaveLength(2);
  });

  it('a proxy that does not change the IP blocks orders', async () => {
    const rig = await setup();
    rig.fake.st.proxyIp = rig.fake.st.directIp;
    const c = await signIn(rig);
    await c.post('/api/in/trade/proxy', { url: rig.proxyUrl });
    const ip = (await c.post('/api/in/trade/ip-check')).json<EgressResult>();
    expect(ip).toMatchObject({ ok: false, same: true });
    expect((await c.post('/api/in/trade/arm', { armed: true, confirm: true })).json<{ error: string }>().error).toBe('proxy_unchecked');
  });

  it('a wrong proxy password is reported, not hidden', async () => {
    const rig = await setup();
    const c = await signIn(rig);
    await c.post('/api/in/trade/proxy', { url: `http://${PROXY_USER}:WRONG@127.0.0.1:${rig.proxy.port}` });
    const ip = (await c.post('/api/in/trade/ip-check')).json<EgressResult>();
    expect(ip.ok).toBe(false);
    expect(ip.message).toMatch(/username or password/);
  });

  it('removing the proxy disarms and blocks orders again', async () => {
    const rig = await setup();
    const c = await signIn(rig);
    await c.post('/api/in/trade/proxy', { url: rig.proxyUrl });
    await c.post('/api/in/trade/ip-check');
    await c.post('/api/in/trade/arm', { armed: true, confirm: true });
    const st = (await c.post('/api/in/trade/proxy/clear')).json<TradeStatus>();
    expect(st).toMatchObject({ armed: false, networkReady: false });
    expect(st.proxy).toBeUndefined();
    expect((await c.post('/api/in/trade/order', { order })).json<{ error: string }>().error).toBe('not_armed');
  });
});

describe('server switches and who may call', () => {
  it('trading is off unless the operator turns it on', async () => {
    const rig = await setup({ TRADING_ENABLED: '0' });
    const c = await signIn(rig);
    expect((await c.get('/api/in/trade/status')).json<TradeStatus>()).toMatchObject({ enabled: false });
    for (const [u, b] of [['/api/in/trade/proxy', { url: rig.proxyUrl }], ['/api/in/trade/arm', { armed: true, confirm: true }], ['/api/in/trade/order', { order }], ['/api/in/trade/check', { order }]] as const) {
      const r = await c.post(u, b);
      expect(r.status, u).toBe(403);
      expect(r.json<{ error: string }>().error).toBe('trading_off');
    }
    expect(rig.fake.st.orders).toHaveLength(0);
  });

  it('needs a broker login: no cookie, wrong cookie, after disconnect', async () => {
    const rig = await setup();
    for (const [m, u] of [['GET', '/api/in/trade/status'], ['POST', '/api/in/trade/order'], ['POST', '/api/in/trade/proxy'], ['GET', '/api/in/trade/orders']] as const) {
      expect((await req(rig.port, m, u, { body: m === 'POST' ? {} : undefined })).status, u).toBe(401);
      expect((await req(rig.port, m, u, { headers: { cookie: 'zt_ps=bogus' }, body: m === 'POST' ? {} : undefined })).status, u).toBe(401);
    }
    const c = await signIn(rig);
    expect((await c.get('/api/in/trade/status')).status).toBe(200);
    await c.post('/api/in/disconnect');
    expect((await c.get('/api/in/trade/status')).status).toBe(401);
  });

  it('two visitors never share a proxy, arming or order desk', async () => {
    const rig = await setup();
    const a = await signIn(rig);
    const b = await signIn(rig);
    await a.post('/api/in/trade/proxy', { url: rig.proxyUrl });
    await a.post('/api/in/trade/ip-check');
    await a.post('/api/in/trade/arm', { armed: true, confirm: true });
    expect((await b.get('/api/in/trade/status')).json<TradeStatus>()).toMatchObject({ armed: false, networkReady: false });
    expect((await b.post('/api/in/trade/order', { order })).json<{ error: string }>().error).toBe('not_armed');
  });

  it('another website cannot place orders in the visitor’s name (cross-origin POST)', async () => {
    const rig = await setup();
    const c = await signIn(rig);
    await c.post('/api/in/trade/proxy', { url: rig.proxyUrl });
    await c.post('/api/in/trade/ip-check');
    await c.post('/api/in/trade/arm', { armed: true, confirm: true });
    const r = await c.post('/api/in/trade/order', { order }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(rig.fake.st.orders).toHaveLength(0);
  });

  it('refuses a proxy that points at this machine or the cloud metadata address', async () => {
    const rig = await setup({ TRADE_ALLOW_PRIVATE_PROXY: '0' });
    const c = await signIn(rig);
    for (const url of ['http://127.0.0.1:8080', 'http://169.254.169.254:80', 'http://[::1]:3128', 'http://10.1.2.3:3128', 'ftp://example.com:21', 'not a url']) {
      const r = await c.post('/api/in/trade/proxy', { url });
      expect(r.status, url).toBe(400);
      expect(['proxy_private', 'bad_proxy']).toContain(r.json<{ error: string }>().error);
    }
    expect((await c.get('/api/in/trade/status')).json<TradeStatus>().proxy).toBeUndefined();
  });
});
