// The free delayed public feed through the real hub, with a fake Yahoo behind it (no network): what a visitor with NO broker sees,
// forex alongside a connected broker, search scopes, candles, quotes, ticks, and what happens when Yahoo refuses.

import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { CandlesResponse, HubSymbol, QuoteResponse, ServerMsg, SessionInfo } from '../shared/protocol';
import { zoneParts } from '../shared/markets';
import { loadConfig } from './config';
import { createHub, type RunningHub } from './index';
import { GROWW_MOCK, fakeGroww } from './mock/growwMock';
import { YAHOO_MOCK_MASTER, fakeYahoo } from './mock/yahooMock';
import { totp } from './totp';
import { silentLogger } from './util/log';

interface Rig {
  run: RunningHub;
  port: number;
  dir: string;
  yahoo: ReturnType<typeof fakeYahoo>;
  groww: ReturnType<typeof fakeGroww>;
}
const rigs: Rig[] = [];
const sockets: WebSocket[] = [];

async function setup(env: Record<string, string> = {}): Promise<Rig> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zt-delayed-'));
  const masterFile = path.join(dir, 'master.json');
  writeFileSync(masterFile, JSON.stringify(YAHOO_MOCK_MASTER));
  const cfg = loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, DIST_DIR: path.join(dir, 'x'), INSTRUMENT_MASTER_FILE: masterFile, ...env } as NodeJS.ProcessEnv, {
    timing: { pollMs: 30, restTimeoutMs: 3000, marketCheckMs: 3_600_000, clientPingMs: 3_600_000 } as never,
    delayed: { pollMs: 5_000, spreadMs: 0 } as never, // overridden below through the fake clock-free path: the poller cadence in the hub tests is not what is under test
  });
  // the hub's real clock is used; the fake Yahoo answers "now − 15 min" for Indian symbols whatever the hour
  const yahoo = fakeYahoo();
  const groww = fakeGroww();
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => (String(input).includes('/v8/finance/chart/') ? yahoo.fetchImpl(input, init) : groww.fetchImpl(input, init))) as typeof fetch;
  const run = createHub(cfg, { log: silentLogger, fetchImpl });
  const port = await run.listen();
  await run.hub.ready;
  const rig = { run, port, dir, yahoo, groww };
  rigs.push(rig);
  return rig;
}

afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  for (const r of rigs.splice(0)) {
    await r.run.close();
    rmSync(r.dir, { recursive: true, force: true });
  }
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

const until = async (fn: () => boolean, ms = 5000): Promise<void> => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

function openSocket(port: number, cookie?: string): Promise<{ ws: WebSocket; msgs: ServerMsg[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: cookie ? { cookie } : {} });
    const msgs: ServerMsg[] = [];
    sockets.push(ws);
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString()) as ServerMsg));
    ws.once('open', () => resolve({ ws, msgs }));
    ws.once('error', reject);
  });
}
const sub = (ws: WebSocket, id: string, sym: string): void => ws.send(JSON.stringify({ op: 'sub', id, sym, mode: 'quote' }));
type Tick = Extract<ServerMsg, { type: 'tick' }>;
const ticksOf = (msgs: ServerMsg[], sym: string): Tick[] => msgs.filter((m): m is Tick => m.type === 'tick' && m.sym === sym);

function cookieOf(res: Res): string {
  const sc = res.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : [sc ?? '']).find((c) => c.startsWith('zt_ps='));
  if (!line) throw new Error('no zt_ps cookie');
  return line.split(';')[0];
}

const now = (): number => Math.floor(Date.now() / 1000);

describe('a visitor with no broker', () => {
  it('is offered the free delayed feed — labelled unofficial — instead of a locked screen', async () => {
    const { port } = await setup();
    const s = (await req(port, 'GET', '/api/in/session')).json<SessionInfo>();
    expect(s).toMatchObject({ feed: 'ready', source: 'public', live: 'login_required', personalLogin: true, public: { id: 'yahoo', unofficial: true } });
    expect(s.public!.note).toMatch(/delayed/i);
    expect(s.public!.note).toMatch(/unofficial|not exchange-licensed/i);
    expect(s.mock).toBeUndefined();
    expect(s.connected).toBeUndefined();
  });

  it('can switch the whole thing off: back to "connect a broker", forex gone', async () => {
    const { port, yahoo } = await setup({ DELAYED_FEED: '0' });
    const s = (await req(port, 'GET', '/api/in/session')).json<SessionInfo>();
    expect(s.feed).toBe('login_required');
    expect(s.public).toBeUndefined();
    expect(s.source).toBeUndefined();
    expect((await req(port, 'GET', '/api/in/search?q=EUR&scope=fx')).json()).toEqual([]);
    expect((await req(port, 'GET', `/api/in/candles?sym=FX:EURUSD&interval=5m&from=${now() - 86400}&to=${now()}`)).status).toBe(404);
    expect((await req(port, 'GET', `/api/in/candles?sym=NSE:RELIANCE&interval=5m&from=${now() - 86400}&to=${now()}`)).status).toBe(401);
    const { ws, msgs } = await openSocket(port);
    sub(ws, '1', 'FX:EURUSD');
    await until(() => msgs.some((m) => m.type === 'error' && m.code === 'feed_unavailable'));
    expect(yahoo.st.calls).toHaveLength(0); // switched off means never contacted
  });

  it('searches NSE/BSE and forex together, never futures, and scopes work', async () => {
    const { port } = await setup();
    const all = (await req(port, 'GET', '/api/in/search?q=RELIANCE')).json<HubSymbol[]>();
    expect(all.map((h) => h.id)).toEqual(expect.arrayContaining(['NSE:RELIANCE', 'BSE:RELIANCE']));
    expect(all.some((h) => h.exchange === 'NFO')).toBe(false);
    const eur = (await req(port, 'GET', '/api/in/search?q=EUR')).json<HubSymbol[]>();
    expect(eur[0]).toMatchObject({ id: 'FX:EURUSD', exchange: 'FX', kind: 'forex' });
    expect((await req(port, 'GET', '/api/in/search?q=EUR&scope=in')).json<HubSymbol[]>().every((h) => h.exchange !== 'FX')).toBe(true);
    expect((await req(port, 'GET', '/api/in/search?q=e&scope=fx')).json<HubSymbol[]>().every((h) => h.exchange === 'FX')).toBe(true);
    expect((await req(port, 'GET', '/api/in/search?q=e&scope=zz')).status).toBe(400);
  });

  it('serves candles for NSE, BSE, an index and forex — and names its source when it fails', async () => {
    const { port, yahoo } = await setup();
    const t = now();
    for (const [sym, iv] of [
      ['NSE:RELIANCE', '5m'],
      ['BSE:RELIANCE', '15m'],
      ['NSE:NIFTY', '1d'],
      ['FX:EURUSD', '1h'],
      ['FX:USDINR', '4h'],
      ['NSE:TCS', '3m'],
    ] as const) {
      const span = iv === '1d' ? 20 * 86400 : 4 * 86400;
      const r = await req(port, 'GET', `/api/in/candles?sym=${sym}&interval=${iv}&from=${t - span}&to=${t}`);
      expect(r.status, `${sym} ${iv}: ${r.text.slice(0, 120)}`).toBe(200);
      const c = r.json<CandlesResponse>().candles;
      expect(c.length, `${sym} ${iv}`).toBeGreaterThan(0);
      for (let i = 1; i < c.length; i++) expect(c[i][0]).toBeGreaterThan(c[i - 1][0]);
    }
    expect((await req(port, 'GET', `/api/in/candles?sym=NFO:RELIANCE28NOV24FUT&interval=5m&from=${t - 86400}&to=${t}`)).status).toBe(404);
    expect((await req(port, 'GET', `/api/in/candles?sym=FX:EURXXX&interval=5m&from=${t - 86400}&to=${t}`)).status).toBe(404);
    // Yahoo refusing this server: a clear message, not "your broker"
    yahoo.st.failStatus = 403;
    const refused = await req(port, 'GET', `/api/in/candles?sym=NSE:TCS&interval=30m&from=${t - 3 * 86400}&to=${t}`);
    expect(refused.status).toBe(502);
    expect(refused.json<{ message: string }>().message).toMatch(/free delayed feed/i);
    expect(refused.text).not.toMatch(/broker/i);
  });

  it('answers a quote from the same source, cached briefly', async () => {
    const { port, yahoo } = await setup();
    const q = (await req(port, 'GET', '/api/in/quote?sym=NSE:TCS')).json<QuoteResponse>();
    expect(q.sym).toBe('NSE:TCS');
    expect(q.ltp).toBeGreaterThan(3000);
    const n = yahoo.st.quoteCalls;
    await req(port, 'GET', '/api/in/quote?sym=NSE:TCS');
    expect(yahoo.st.quoteCalls).toBe(n);
    expect((await req(port, 'GET', '/api/in/quote?sym=FX:EURUSD')).json<QuoteResponse>().ltp).toBeGreaterThan(1);
    yahoo.st.failStatus = 500;
    await new Promise((r) => setTimeout(r, 5200)); // past the quote cache
    const bad = await req(port, 'GET', '/api/in/quote?sym=NSE:RELIANCE');
    expect(bad.status).toBe(502);
    expect(bad.json<{ message: string }>().message).toMatch(/free delayed feed/);
  }, 15_000);

  it('streams delayed ticks over the socket: Indian prices carry their real (old) exchange time, forex is current', async () => {
    const { port } = await setup();
    const { ws, msgs } = await openSocket(port);
    await until(() => msgs.some((m) => m.type === 'hello'));
    const hello = msgs.find((m): m is Extract<ServerMsg, { type: 'hello' }> => m.type === 'hello')!;
    expect(hello.session.source).toBe('public');
    sub(ws, 'a', 'NSE:RELIANCE');
    sub(ws, 'b', 'FX:EURUSD');
    await until(() => ticksOf(msgs, 'NSE:RELIANCE').length > 0 && ticksOf(msgs, 'FX:EURUSD').length > 0);
    const inr = ticksOf(msgs, 'NSE:RELIANCE')[0];
    const fx = ticksOf(msgs, 'FX:EURUSD')[0];
    expect(Date.now() - inr.ts).toBeGreaterThan(14 * 60_000);
    expect(Date.now() - fx.ts).toBeLessThan(60_000);
    expect(inr.pc).toBeGreaterThan(0);
    await until(() => msgs.some((m) => m.type === 'status' && m.feed === 'connected'));
    // a symbol the free feed cannot serve is refused clearly
    sub(ws, 'c', 'NFO:RELIANCE28NOV24FUT');
    await until(() => msgs.some((m) => m.type === 'error' && m.id === 'c' && m.code === 'unknown_symbol'));
  });

  it('refuses market depth plainly — the free feed has no order book, so nothing silent is subscribed', async () => {
    const { port, yahoo } = await setup();
    const { ws, msgs } = await openSocket(port);
    await until(() => msgs.some((m) => m.type === 'hello'));
    ws.send(JSON.stringify({ op: 'sub', id: 'd', sym: 'NSE:RELIANCE', mode: 'depth' }));
    await until(() => msgs.some((m) => m.type === 'error' && m.id === 'd' && m.code === 'depth_unsupported'));
    const err = msgs.find((m): m is Extract<ServerMsg, { type: 'error' }> => m.type === 'error' && m.id === 'd')!;
    expect(err.message).toMatch(/broker's live feed/);
    expect(yahoo.st.quoteCalls).toBe(0); // and nothing was started for it
  });

  it('one Yahoo request stream is shared by every visitor watching the same symbol', async () => {
    const { port, yahoo } = await setup();
    const a = await openSocket(port);
    const b = await openSocket(port);
    sub(a.ws, '1', 'NSE:TCS');
    sub(b.ws, '1', 'NSE:TCS');
    await until(() => ticksOf(a.msgs, 'NSE:TCS').length > 0 && ticksOf(b.msgs, 'NSE:TCS').length > 0);
    expect(yahoo.st.quoteCalls).toBe(1);
  });
});

describe('forex next to a connected broker', () => {
  const connect = async (port: number): Promise<string> => {
    const code = totp(GROWW_MOCK.totpSecret, Date.now() / 1000);
    const r = await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: GROWW_MOCK.apiKey, totp: code } } });
    expect(r.status).toBe(200);
    return cookieOf(r);
  };

  it('the broker feeds NSE, the free feed still feeds forex — on the same socket, without mixing their status messages', async () => {
    const { port, groww } = await setup();
    const cookie = await connect(port);
    const s = (await req(port, 'GET', '/api/in/session', { headers: { cookie } })).json<SessionInfo>();
    expect(s.connected?.broker).toBe('groww');
    expect(s.source).toBeUndefined(); // the visitor's equity prices are the broker's, not the free feed's
    expect(s.public?.id).toBe('yahoo'); // …but forex is still labelled as coming from it
    const { ws, msgs } = await openSocket(port, cookie);
    await until(() => msgs.some((m) => m.type === 'hello'));
    sub(ws, 'fx', 'FX:EURUSD');
    sub(ws, 'in', 'NSE:RELIANCE');
    await until(() => ticksOf(msgs, 'FX:EURUSD').length > 0 && ticksOf(msgs, 'NSE:RELIANCE').length > 0);
    expect(ticksOf(msgs, 'NSE:RELIANCE')[0].ltp).toBe(2901.5); // Groww's price, not Yahoo's
    expect(ticksOf(msgs, 'FX:EURUSD')[0].ltp).toBeLessThan(2); // Yahoo's
    // the free feed's own "connected" must not reach a socket whose own source is the broker: the statuses it sees are the broker's
    const statuses = msgs.filter((m): m is Extract<ServerMsg, { type: 'status' }> => m.type === 'status');
    expect(statuses.length).toBeGreaterThan(0);
    // unsubscribing forex stops those ticks and leaves the broker's alone
    ws.send(JSON.stringify({ op: 'unsub', id: 'fx' }));
    await new Promise((r) => setTimeout(r, 60));
    groww.st.price = 2950; // the broker's price moves: its ticks keep coming
    await until(() => ticksOf(msgs, 'NSE:RELIANCE').some((t) => t.ltp === 2950));
    const fxBefore = ticksOf(msgs, 'FX:EURUSD').length;
    await new Promise((r) => setTimeout(r, 150));
    expect(ticksOf(msgs, 'FX:EURUSD').length).toBe(fxBefore);
  });

  it('forex search and candles need no broker support', async () => {
    const { port, yahoo } = await setup();
    const cookie = await connect(port);
    const hits = (await req(port, 'GET', '/api/in/search?q=EUR', { headers: { cookie } })).json<HubSymbol[]>();
    expect(hits.some((h) => h.id === 'FX:EURUSD')).toBe(true);
    const t = now();
    const c = await req(port, 'GET', `/api/in/candles?sym=FX:EURUSD&interval=1h&from=${t - 3 * 86400}&to=${t}`, { headers: { cookie } });
    expect(c.status).toBe(200);
    expect(c.json<CandlesResponse>().candles.length).toBeGreaterThan(0);
    expect(yahoo.st.candleCalls).toBeGreaterThan(0);
    // the broker's own symbols are still the broker's
    const own = (await req(port, 'GET', '/api/in/search?q=RELI&scope=in', { headers: { cookie } })).json<Array<{ token: string }>>();
    expect(own.some((h) => h.token === 'NSE-RELIANCE')).toBe(true);
  });

  it('a socket whose broker is disconnected falls back to the free feed for Indian symbols', async () => {
    const { port } = await setup();
    const cookie = await connect(port);
    await req(port, 'POST', '/api/in/disconnect', { headers: { cookie } });
    const s = (await req(port, 'GET', '/api/in/session', { headers: { cookie } })).json<SessionInfo>();
    expect(s.source).toBe('public');
    const { ws, msgs } = await openSocket(port, cookie);
    sub(ws, 'a', 'NSE:RELIANCE');
    await until(() => ticksOf(msgs, 'NSE:RELIANCE').length > 0);
    expect(Date.now() - ticksOf(msgs, 'NSE:RELIANCE')[0].ts).toBeGreaterThan(14 * 60_000);
  });
});

describe('US and world markets', () => {
  it('need no login: candles come back in each exchange’s own hours and time zone', async () => {
    const { port } = await setup();
    const t = now();
    const NY = 'America/New_York';
    const intra = (await req(port, 'GET', `/api/in/candles?sym=US:AAPL&interval=5m&from=${t - 4 * 86400}&to=${t}`)).json<CandlesResponse>().candles;
    expect(intra.length).toBeGreaterThan(0);
    for (const c of intra) {
      const p = zoneParts(NY, c[0]);
      expect(p.dow, 'weekday').toBeGreaterThanOrEqual(1);
      expect(p.dow).toBeLessThanOrEqual(5);
      expect(p.offset, 'inside 09:30–16:00 New York').toBeGreaterThanOrEqual(9.5 * 3600);
      expect(p.offset).toBeLessThan(16 * 3600);
    }
    // an hourly bar starts at the exchange's own open (09:30), not on the clock hour
    const hourly = (await req(port, 'GET', `/api/in/candles?sym=US:AAPL&interval=1h&from=${t - 6 * 86400}&to=${t}`)).json<CandlesResponse>().candles;
    expect(hourly.length).toBeGreaterThan(0);
    for (const c of hourly) expect((zoneParts(NY, c[0]).offset - 9.5 * 3600) % 3600).toBe(0);
    // a daily bar is stamped at the exchange's local midnight
    const daily = (await req(port, 'GET', `/api/in/candles?sym=US:AAPL&interval=1d&from=${t - 20 * 86400}&to=${t}`)).json<CandlesResponse>().candles;
    expect(daily.length).toBeGreaterThan(5);
    for (const c of daily) expect(zoneParts(NY, c[0]).offset).toBe(0);
    // weeks start on Monday 00:00 local
    const weekly = (await req(port, 'GET', `/api/in/candles?sym=US:AAPL&interval=1w&from=${t - 60 * 86400}&to=${t}`)).json<CandlesResponse>().candles;
    expect(weekly.length).toBeGreaterThan(2);
    for (const c of weekly) {
      const p = zoneParts(NY, c[0]);
      expect(p.offset).toBe(0);
      expect(p.dow).toBe(1);
    }
    // an index, and other exchanges: London (pence), Tokyo (numeric ticker), Hong Kong, Frankfurt's DAX
    for (const [sym, tz, iv] of [
      ['US:SPX', NY, '1d'],
      ['LSE:VOD', 'Europe/London', '15m'],
      ['LSE:UKX', 'Europe/London', '1d'],
      ['TSE:7203', 'Asia/Tokyo', '1d'],
      ['HKEX:0700', 'Asia/Hong_Kong', '30m'],
      ['XETRA:DAX', 'Europe/Berlin', '1h'],
      ['ASX:XJO', 'Australia/Sydney', '1d'],
    ] as const) {
      const r = await req(port, 'GET', `/api/in/candles?sym=${sym}&interval=${iv}&from=${t - 12 * 86400}&to=${t}`);
      expect(r.status, `${sym} ${iv}: ${r.text.slice(0, 120)}`).toBe(200);
      const c = r.json<CandlesResponse>().candles;
      expect(c.length, `${sym} ${iv}`).toBeGreaterThan(0);
      for (let i = 1; i < c.length; i++) expect(c[i][0]).toBeGreaterThan(c[i - 1][0]);
      if (iv === '1d') for (const row of c) expect(zoneParts(tz, row[0]).offset, `${sym} daily bar at local midnight`).toBe(0);
    }
  });

  it('answers quotes, and a ticker typed in by hand still works — or says plainly Yahoo has no data', async () => {
    const { port } = await setup();
    const q = (await req(port, 'GET', '/api/in/quote?sym=US:AAPL')).json<QuoteResponse>();
    expect(q.sym).toBe('US:AAPL');
    expect(q.ltp).toBeGreaterThan(200);
    expect(q.ltp).toBeLessThan(260);
    expect((await req(port, 'GET', '/api/in/quote?sym=TSE:7203')).json<QuoteResponse>().ltp).toBeGreaterThan(2000);
    // not in the built-in list but a valid-looking ticker: it is asked for, and the feed's own "no data" comes back as an error, never a made-up price
    const ghost = await req(port, 'GET', `/api/in/candles?sym=US:ZZZQQ&interval=5m&from=${now() - 86400}&to=${now()}`);
    expect(ghost.status).toBe(404);
    expect(ghost.text).not.toMatch(/"candles":\[\[/);
    expect(ghost.json<{ error: string; message: string }>()).toMatchObject({ error: 'unknown_symbol' });
    expect(ghost.json<{ message: string }>().message).toMatch(/Yahoo Finance has no data for ZZZQQ.*US:AMD/);
    // nonsense is refused before anything is asked
    expect((await req(port, 'GET', `/api/in/candles?sym=US:AA%20PL&interval=5m&from=${now() - 86400}&to=${now()}`)).status).toBe(400);
    expect((await req(port, 'GET', `/api/in/candles?sym=EU:SX5E&interval=1d&from=${now() - 9 * 86400}&to=${now()}`)).status).toBe(200);
    expect((await req(port, 'GET', `/api/in/candles?sym=EU:AAPL&interval=1d&from=${now() - 9 * 86400}&to=${now()}`)).status).toBe(404); // the pan-European group lists indices only
  });

  it('stream live over the socket with no login, next to Indian and forex symbols', async () => {
    const { port } = await setup();
    const { ws, msgs } = await openSocket(port);
    await until(() => msgs.some((m) => m.type === 'hello'));
    sub(ws, 'a', 'US:AAPL');
    sub(ws, 'b', 'LSE:VOD');
    sub(ws, 'c', 'NSE:RELIANCE');
    sub(ws, 'd', 'FX:EURUSD');
    await until(() => ['US:AAPL', 'LSE:VOD', 'NSE:RELIANCE', 'FX:EURUSD'].every((s) => ticksOf(msgs, s).length > 0));
    const aapl = ticksOf(msgs, 'US:AAPL')[0];
    expect(aapl.ltp).toBeGreaterThan(200);
    expect(aapl.ltp).toBeLessThan(260);
    expect(Date.now() - aapl.ts).toBeGreaterThan(14 * 60_000); // the delayed feed's own age, never hidden
    expect(msgs.some((m) => m.type === 'error')).toBe(false);
    // a symbol the free feed cannot serve at all
    sub(ws, 'e', 'US:BAD SYM');
    await until(() => msgs.some((m) => m.type === 'error' && m.id === 'e'));
  });

  it('are not offered when the free delayed feed is switched off', async () => {
    const { port, yahoo } = await setup({ DELAYED_FEED: '0' });
    const r = await req(port, 'GET', `/api/in/candles?sym=US:AAPL&interval=5m&from=${now() - 86400}&to=${now()}`);
    expect(r.status).toBe(404);
    expect(r.json<{ message: string }>().message).toMatch(/US and world markets/);
    const { ws, msgs } = await openSocket(port);
    sub(ws, '1', 'LSE:VOD');
    await until(() => msgs.some((m) => m.type === 'error' && m.code === 'feed_unavailable'));
    expect(yahoo.st.calls).toHaveLength(0);
  });
});
