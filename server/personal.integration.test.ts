// "Connect your own broker" through the real hub, with a fake Groww behind it (no network): sign-in, cookie, search, polled prices,
// candles, disconnect, bad details, throttling, and — most important — that no secret ever reaches a response body or a log line.

import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { CandlesResponse, FnoChain, FnoOi, FnoUnderlying, HubSymbol, ServerMsg } from '../shared/protocol';
import { loadConfig } from './config';
import { createHub, type RunningHub } from './index';
import { MOCK_SYMBOLS, startMockBroker, type MockBroker } from './mock/angelMock';
import { GROWW_MOCK, MOCK_NIFTY, fakeGroww, growwMockContracts, mockOi } from './mock/growwMock';
import { totp } from './totp';
import { formatLogLine, type Logger } from './util/log';

const KEY = GROWW_MOCK.apiKey;
const SECRET = GROWW_MOCK.apiSecret;
const TOKEN = GROWW_MOCK.token;
const TOTP_SECRET = GROWW_MOCK.totpSecret;

interface Rig {
  run: RunningHub;
  port: number;
  dir: string;
  logs: string[];
  fake: ReturnType<typeof fakeGroww>;
}
const rigs: Rig[] = [];
const sockets: WebSocket[] = [];

async function setup(env: Record<string, string> = {}): Promise<Rig> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zt-personal-'));
  const logs: string[] = [];
  const log: Logger = {
    info: (m, f) => logs.push(formatLogLine(m, f)),
    warn: (m, f) => logs.push(formatLogLine(m, f)),
    error: (m, f) => logs.push(formatLogLine(m, f)),
  };
  const cfg = loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, DIST_DIR: path.join(dir, 'x'), INSTRUMENT_MASTER_FILE: path.join(dir, 'missing.json'), ...env } as NodeJS.ProcessEnv, {
    timing: { pollMs: 30, restTimeoutMs: 3000, marketCheckMs: 3_600_000, clientPingMs: 3_600_000 } as never,
  });
  const fake = fakeGroww();
  const run = createHub(cfg, { log, fetchImpl: fake.fetchImpl });
  const port = await run.listen();
  const rig = { run, port, dir, logs, fake };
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

const until = async (fn: () => boolean, ms = 4000): Promise<void> => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

function cookieOf(res: Res): string {
  const sc = res.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : [sc ?? '']).find((c) => c.startsWith('zt_ps='));
  if (!line) throw new Error('no zt_ps cookie');
  return line.split(';')[0];
}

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

const code = (): string => totp(TOTP_SECRET, Date.now() / 1000);
const connectBody = (extra: Record<string, string> = {}) => ({ broker: 'groww', fields: { apiKey: KEY, totp: code(), ...extra } });

describe('connect / disconnect over HTTP', () => {
  it('signs in with a code, sets an HttpOnly session cookie, and returns only secret-free info', async () => {
    const { port } = await setup();
    const r = await req(port, 'POST', '/api/in/connect', { body: connectBody() });
    expect(r.status).toBe(200);
    const info = r.json<{ connected: { broker: string; name: string; label: string; expiresAt?: number; feedNote?: string } }>().connected;
    expect(info).toMatchObject({ broker: 'groww', name: 'Groww', label: 'Groww · API key' });
    expect(info.expiresAt).toBeGreaterThan(Date.now());
    expect(info.feedNote).toMatch(/seconds/);
    expect((info as { feed?: string }).feed).toBe('polled');
    const sc = String(r.headers['set-cookie']);
    expect(sc).toMatch(/zt_ps=[^;]+;.*HttpOnly/);
    for (const s of [KEY, TOKEN, SECRET, TOTP_SECRET]) {
      expect(r.text).not.toContain(s);
      expect(sc).not.toContain(s);
    }
    expect(r.headers['cache-control']).toMatch(/no-store/);
  });

  it('a TOTP secret sent by an API client is turned into a code on the server and never forwarded or logged', async () => {
    const { port, fake, logs } = await setup();
    const r = await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY, totp: TOTP_SECRET } } });
    expect(r.status).toBe(200);
    expect(fake.st.tokenRequests).toHaveLength(1);
    expect(fake.st.tokenRequests[0].totp).toMatch(/^\d{6}$/);
    expect(JSON.stringify(fake.st.calls)).not.toContain(TOTP_SECRET);
    expect(logs.join('\n')).not.toContain(TOTP_SECRET);
  });

  it('refuses a malformed request without touching the broker', async () => {
    const { port, fake } = await setup();
    expect((await req(port, 'POST', '/api/in/connect', { body: { broker: 'nope', fields: {} } })).status).toBe(400);
    expect((await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY } } })).json<{ message: string }>().message).toMatch(/Fill in/);
    expect((await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY, totp: '123456', surprise: 'x' } } })).status).toBe(400);
    expect((await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY, totp: 'not a code!' } } })).status).toBe(400);
    expect((await req(port, 'POST', '/api/in/connect', { body: [1] })).status).toBe(400);
    expect(fake.st.calls).toHaveLength(0);
  });

  it('wrong details: 401 with the broker\'s reason, no cookie, nothing secret in the reply or the logs', async () => {
    const { port, logs } = await setup();
    const r = await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY, totp: '000000', apiSecret: SECRET } } });
    expect(r.status).toBe(401);
    expect(r.json<{ error: string; message: string }>()).toMatchObject({ error: 'login_rejected', message: expect.stringContaining('Invalid') });
    expect(r.headers['set-cookie']).toBeUndefined();
    for (const s of [KEY, SECRET, TOKEN]) {
      expect(r.text).not.toContain(s);
      expect(logs.join('\n')).not.toContain(s);
    }
  });

  it('throttles repeated attempts for one account and per address', async () => {
    const a = await setup();
    const codes = [] as number[];
    for (let i = 0; i < 6; i++) codes.push((await req(a.port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY, totp: '000000' } } })).status);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]); // five wrong tries for one account…
    expect(codes[5]).toBe(429); // …then it is paused, without asking the broker again
    expect(a.fake.st.tokenRequests).toHaveLength(5);
    const b = await setup({ CONNECT_PER_MIN: '3' });
    const ips = [] as number[];
    for (let i = 0; i < 8; i++) ips.push((await req(b.port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: `${KEY}-${i}`, totp: '000000' } } })).status);
    expect(ips.filter((s) => s === 429).length).toBeGreaterThan(0);
  });

  it('disconnect ends the session, clears the cookie and stops polling the broker', async () => {
    const { port, fake } = await setup();
    const c = await req(port, 'POST', '/api/in/connect', { body: connectBody() });
    const cookie = cookieOf(c);
    const sock = await openSocket(port, cookie);
    await until(() => sock.msgs.some((m) => m.type === 'hello'));
    sock.ws.send(JSON.stringify({ op: 'sub', id: '1', sym: 'NSE:RELIANCE', mode: 'ltp' }));
    await until(() => fake.st.ltpCalls > 2);
    const d = await req(port, 'POST', '/api/in/disconnect', { headers: { cookie } });
    expect(d.status).toBe(204);
    expect(String(d.headers['set-cookie'])).toMatch(/zt_ps=;.*Max-Age=0/);
    await new Promise((r) => setTimeout(r, 120));
    const n = fake.st.ltpCalls;
    await new Promise((r) => setTimeout(r, 150));
    expect(fake.st.ltpCalls).toBe(n); // no more price requests after disconnect
    // the session is gone: the same cookie now sees only the shared public list, never the broker's
    const after = (await req(port, 'GET', '/api/in/search?q=reli', { headers: { cookie } })).json<Array<{ token: string }>>();
    expect(after.some((x) => x.token === 'NSE-RELIANCE')).toBe(false);
    const sess = (await req(port, 'GET', '/api/in/session', { headers: { cookie } })).json<{ connected?: unknown }>();
    expect(sess.connected).toBeUndefined();
  });
});

describe('futures and options through the hub', () => {
  const connect = async (): Promise<{ port: number; cookie: string; fake: ReturnType<typeof fakeGroww> }> => {
    const { port, fake } = await setup();
    const cookie = cookieOf(await req(port, 'POST', '/api/in/connect', { body: connectBody() }));
    return { port, cookie, fake };
  };

  it('needs a broker: without one the answer says so, plainly', async () => {
    const { port } = await setup();
    const r = await req(port, 'GET', '/api/in/fno/underlyings');
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(r.text).not.toMatch(/NIFTY/);
  });

  it('lists the underlyings (indices first) and a chain around the money, with ids a chart can open', async () => {
    const { port, cookie } = await connect();
    const us = (await req(port, 'GET', '/api/in/fno/underlyings', { headers: { cookie } })).json<FnoUnderlying[]>();
    expect(us.map((u) => u.name)).toEqual(['NIFTY', 'RELIANCE']);
    expect(us[0]).toMatchObject({ kind: 'index', spot: 'NSE:NIFTY', lotSize: 75, expiries: 3 });
    expect(us[1]).toMatchObject({ kind: 'stock', spot: 'NSE:RELIANCE', lotSize: 250, expiries: 1 });
    expect((await req(port, 'GET', '/api/in/fno/underlyings?q=rel', { headers: { cookie } })).json<FnoUnderlying[]>().map((u) => u.name)).toEqual(['RELIANCE']);

    const first = (await req(port, 'GET', '/api/in/fno/chain?u=nifty', { headers: { cookie } })).json<FnoChain>();
    expect(first.underlying).toBe('NIFTY');
    expect(first.expiries).toHaveLength(3);
    expect(first.expiry).toBe(first.expiries[0]);
    expect(first.rows.length).toBe(31);
    expect(first.rows.every((r) => r.ce && r.pe)).toBe(true);
    expect(first.rows.map((r) => r.strike)).toEqual([...first.rows.map((r) => r.strike)].sort((a, b) => a - b));
    expect(first.rows.some((r) => r.strike === Math.round(MOCK_NIFTY / 100) * 100)).toBe(true);
    const last = (await req(port, 'GET', `/api/in/fno/chain?u=NIFTY&expiry=${first.expiries[2]}`, { headers: { cookie } })).json<FnoChain>();
    expect(last.expiry).toBe(first.expiries[2]);
    expect(last.fut?.id).toMatch(/^NFO:NIFTY\d{2}[A-Z]{3}\d{2}FUT$/);
    expect(first.fut).toBeUndefined(); // the first (weekly) fixture expiry has no future
  });

  it('refuses a malformed or unknown request without calling the broker', async () => {
    const { port, cookie, fake } = await connect();
    const before = fake.st.calls.length;
    for (const url of ['/api/in/fno/chain', '/api/in/fno/chain?u=', '/api/in/fno/chain?u=NIFTY&expiry=tomorrow', '/api/in/fno/chain?u=NIFTY;DROP', '/api/in/fno/underlyings?limit=0', '/api/in/fno/underlyings?limit=9999', `/api/in/fno/underlyings?q=${'x'.repeat(41)}`])
      expect((await req(port, 'GET', url, { headers: { cookie } })).status, url).toBe(400);
    expect((await req(port, 'GET', '/api/in/fno/chain?u=NOSUCH', { headers: { cookie } })).status).toBe(404);
    expect((await req(port, 'GET', '/api/in/fno/chain?u=NIFTY&expiry=2020-01-01', { headers: { cookie } })).status).toBe(404);
    expect(fake.st.calls.length).toBe(before);
  });

  it('finds contracts by search and opens their chart and price like any symbol', async () => {
    const { port, cookie } = await connect();
    const chain = (await req(port, 'GET', '/api/in/fno/chain?u=NIFTY', { headers: { cookie } })).json<FnoChain>();
    const row = chain.rows[15];
    const hits = (await req(port, 'GET', `/api/in/search?q=${encodeURIComponent(`nifty ${row.strike} ce`)}`, { headers: { cookie } })).json<HubSymbol[]>();
    expect(hits[0]).toMatchObject({ id: row.ce!.id, exchange: 'NFO', kind: 'option', lotSize: 75, deriv: { underlying: 'NIFTY', strike: row.strike, right: 'CE', expiry: chain.expiry } });
    const pasted = (await req(port, 'GET', `/api/in/search?q=${encodeURIComponent(row.pe!.id.slice(4))}`, { headers: { cookie } })).json<HubSymbol[]>();
    expect(pasted.map((h) => h.id)).toEqual([row.pe!.id]); // a saved workspace re-finds its contract by id
    const now = Math.floor(Date.now() / 1000);
    const c = await req(port, 'GET', `/api/in/candles?sym=${encodeURIComponent(row.ce!.id)}&interval=5m&from=${now - 3 * 86400}&to=${now}`, { headers: { cookie } });
    expect(c.status).toBe(200);
    expect(c.json<CandlesResponse>().candles.length).toBeGreaterThan(0);
    const q = await req(port, 'GET', `/api/in/quote?sym=${encodeURIComponent(row.ce!.id)}`, { headers: { cookie } });
    expect(q.status).toBe(200);
    const mock = growwMockContracts().find((x) => x.growwSymbol.endsWith(`-${row.strike}-CE`) && x.expiry === chain.expiry && x.underlying === 'NIFTY')!;
    expect(q.json<{ ltp: number }>().ltp).toBe(mock.price);
  });

  it('streams a contract\'s price over the socket', async () => {
    const { port, cookie } = await connect();
    const chain = (await req(port, 'GET', '/api/in/fno/chain?u=NIFTY', { headers: { cookie } })).json<FnoChain>();
    const leg = chain.rows[10].pe!;
    const { ws, msgs } = await openSocket(port, cookie);
    await until(() => msgs.some((m) => m.type === 'hello'));
    ws.send(JSON.stringify({ op: 'sub', id: '1', sym: leg.id, mode: 'ltp' }));
    await until(() => msgs.some((m) => m.type === 'tick' && m.sym === leg.id));
    const tick = msgs.find((m): m is Extract<ServerMsg, { type: 'tick' }> => m.type === 'tick' && m.sym === leg.id)!;
    const mock = growwMockContracts().find((x) => x.growwSymbol.endsWith(`-${chain.rows[10].strike}-PE`) && x.expiry === chain.expiry && x.underlying === 'NIFTY')!;
    expect(tick.ltp).toBe(mock.price);
  });

  it('reads open interest for the strikes around the money, with the previous close\'s figure, from the broker\'s own quote', async () => {
    const { port, cookie, fake } = await connect();
    const chain = (await req(port, 'GET', '/api/in/fno/chain?u=NIFTY&expiry=' + encodeURIComponent((await req(port, 'GET', '/api/in/fno/chain?u=NIFTY', { headers: { cookie } })).json<FnoChain>().expiries[2]), { headers: { cookie } })).json<FnoChain>();
    const r = await req(port, 'GET', `/api/in/fno/oi?u=NIFTY&expiry=${chain.expiry}&centre=${MOCK_NIFTY}.5&strikes=4`, { headers: { cookie } });
    expect(r.status).toBe(200);
    const oi = r.json<FnoOi>();
    expect(oi).toMatchObject({ underlying: 'NIFTY', expiry: chain.expiry, broker: 'groww', hasPrev: true, partial: true });
    expect(oi.rows).toHaveLength(9);
    const mid = chain.rows.findIndex((x) => x.strike === Math.round(MOCK_NIFTY / 100) * 100);
    expect(oi.rows.map((x) => x.strike)).toEqual(chain.rows.slice(mid - 4, mid + 5).map((x) => x.strike));
    const mock = growwMockContracts().filter((c) => c.underlying === 'NIFTY' && c.expiry === chain.expiry);
    for (const row of oi.rows) {
      const ce = mock.find((c) => c.type === 'CE' && c.strike === row.strike)!;
      const pe = mock.find((c) => c.type === 'PE' && c.strike === row.strike)!;
      expect(row.ce).toMatchObject(mockOi(ce));
      expect(row.pe).toMatchObject(mockOi(pe));
      expect(row.ce?.ltp).toBe(ce.price);
    }
    expect(oi.fut).toMatchObject(mockOi(mock.find((c) => c.type === 'FUT')!));
    expect(oi.rows.some((x) => (x.ce?.prev ?? 0) > (x.ce?.oi ?? 0))).toBe(true); // some strikes unwound, some built up
    expect(oi.rows.some((x) => (x.ce?.prev ?? 0) < (x.ce?.oi ?? 0))).toBe(true);
    const calls = () => fake.st.calls.filter((c) => c.url.includes('/v1/live-data/quote')).length;
    expect(calls()).toBe(1 + 9 * 2); // the future and a call and a put per strike, one request each
    await req(port, 'GET', `/api/in/fno/oi?u=NIFTY&expiry=${chain.expiry}&centre=${MOCK_NIFTY}.5&strikes=4`, { headers: { cookie } });
    expect(calls()).toBe(1 + 9 * 2); // the second look within a few seconds is answered from the hub's copy
  });

  it('without the future (a weekly expiry) the answer has none; a broker that is not connected, or a bad request, never reaches the broker', async () => {
    const { port, cookie, fake } = await connect();
    const first = (await req(port, 'GET', '/api/in/fno/chain?u=NIFTY', { headers: { cookie } })).json<FnoChain>();
    const oi = (await req(port, 'GET', '/api/in/fno/oi?u=NIFTY&strikes=2', { headers: { cookie } })).json<FnoOi>();
    expect(oi.expiry).toBe(first.expiry);
    expect(oi.fut).toBeUndefined();
    expect(oi.rows).toHaveLength(5);
    const before = fake.st.calls.length;
    for (const url of ['/api/in/fno/oi', '/api/in/fno/oi?u=', '/api/in/fno/oi?u=NIFTY;DROP', '/api/in/fno/oi?u=NIFTY&expiry=tomorrow', '/api/in/fno/oi?u=NIFTY&centre=abc', '/api/in/fno/oi?u=NIFTY&centre=-5', '/api/in/fno/oi?u=NIFTY&centre=0', '/api/in/fno/oi?u=NIFTY&strikes=0', '/api/in/fno/oi?u=NIFTY&strikes=151', '/api/in/fno/oi?u=NIFTY&strikes=2.5'])
      expect((await req(port, 'GET', url, { headers: { cookie } })).status, url).toBe(400);
    expect((await req(port, 'GET', '/api/in/fno/oi?u=NOSUCH', { headers: { cookie } })).status).toBe(404);
    expect((await req(port, 'GET', '/api/in/fno/oi?u=NIFTY&expiry=2020-01-01', { headers: { cookie } })).status).toBe(404);
    expect(fake.st.calls.length).toBe(before);
    const anon = await setup();
    const r = await req(anon.port, 'GET', '/api/in/fno/oi?u=NIFTY');
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(r.text).not.toMatch(/"rows"/);
  });

  it('says so when the broker answers but has no open interest, and when it fails — and recovers on its own', async () => {
    const { port, cookie, fake } = await connect();
    fake.st.quoteMode = 'no-oi';
    const none = await req(port, 'GET', '/api/in/fno/oi?u=NIFTY&strikes=1', { headers: { cookie } });
    expect(none.status).toBe(502);
    expect(none.json<{ error: string }>().error).toBe('oi_empty');
    fake.st.quoteMode = 'fail';
    const bad = await req(port, 'GET', '/api/in/fno/oi?u=NIFTY&strikes=1', { headers: { cookie } });
    expect(bad.status).toBe(502);
    expect(bad.json<{ error: string }>().error).toBe('upstream_unavailable');
    expect(bad.text).not.toContain(KEY);
    fake.st.quoteMode = 'ok';
    expect((await req(port, 'GET', '/api/in/fno/oi?u=NIFTY&strikes=1', { headers: { cookie } })).status).toBe(200); // the failures were not cached
  });

  it('does not show one visitor\'s contracts to another', async () => {
    const { port } = await connect();
    expect((await req(port, 'GET', '/api/in/fno/chain?u=NIFTY', { headers: { cookie: 'zt_ps=forged-session-id' } })).status).toBeGreaterThanOrEqual(400);
  });
});

describe('a connected visitor', () => {
  it('searches their own broker\'s symbols and nobody else\'s data leaks across visitors', async () => {
    const { port } = await setup();
    const cookie = cookieOf(await req(port, 'POST', '/api/in/connect', { body: connectBody() }));
    const mine = (await req(port, 'GET', '/api/in/search?q=reli', { headers: { cookie } })).json<Array<{ id: string; token: string }>>();
    expect(mine[0]).toMatchObject({ id: 'NSE:RELIANCE', token: 'NSE-RELIANCE' });
    // another browser (no cookie) and a forged cookie see only the shared public list — never this visitor's broker symbols
    for (const headers of [{} as Record<string, string>, { cookie: 'zt_ps=forged-session-id' }]) {
      const other = (await req(port, 'GET', '/api/in/search?q=reli', { headers })).json<Array<{ token: string }>>();
      expect(other.some((x) => x.token === 'NSE-RELIANCE')).toBe(false);
    }
  });

  it('gets polled prices over the socket, labelled with the broker, and sees price changes', async () => {
    const { port, fake } = await setup();
    const cookie = cookieOf(await req(port, 'POST', '/api/in/connect', { body: connectBody() }));
    const { ws, msgs } = await openSocket(port, cookie);
    const hello = (await (async () => {
      await until(() => msgs.some((m) => m.type === 'hello'));
      return msgs.find((m) => m.type === 'hello');
    })()) as Extract<ServerMsg, { type: 'hello' }>;
    expect(hello.session.connected).toMatchObject({ broker: 'groww' });
    ws.send(JSON.stringify({ op: 'sub', id: '1', sym: 'NSE:RELIANCE', mode: 'ltp' }));
    await until(() => msgs.some((m) => m.type === 'tick' && m.sym === 'NSE:RELIANCE'));
    const first = msgs.find((m): m is Extract<ServerMsg, { type: 'tick' }> => m.type === 'tick')!;
    expect(first.ltp).toBe(2901.5);
    fake.st.price = 2910.25;
    await until(() => msgs.some((m) => m.type === 'tick' && m.ltp === 2910.25));
  });

  it('serves candles from their broker and refuses a symbol their broker does not have', async () => {
    const { port } = await setup();
    const cookie = cookieOf(await req(port, 'POST', '/api/in/connect', { body: connectBody() }));
    const now = Math.floor(Date.now() / 1000);
    const r = await req(port, 'GET', `/api/in/candles?sym=NSE:RELIANCE&interval=5m&from=${now - 3 * 86400}&to=${now}`, { headers: { cookie } });
    expect(r.status).toBe(200);
    const body = r.json<CandlesResponse>();
    expect(body.candles.length).toBeGreaterThan(0);
    expect(body.candles[0]).toHaveLength(6);
    const missing = await req(port, 'GET', `/api/in/candles?sym=NSE:DOESNOTEXIST&interval=5m&from=${now - 86400}&to=${now}`, { headers: { cookie } });
    expect(missing.status).toBeGreaterThanOrEqual(400);
    expect(missing.status).toBeLessThan(500);
  });

  it('two connected visitors get separate sessions and separate cookies', async () => {
    const { port } = await setup();
    const a = cookieOf(await req(port, 'POST', '/api/in/connect', { body: connectBody() }));
    const b = cookieOf(await req(port, 'POST', '/api/in/connect', { body: connectBody() }));
    expect(a).not.toBe(b);
    expect((await req(port, 'GET', '/api/in/search?q=tcs', { headers: { cookie: a } })).status).toBe(200);
    await req(port, 'POST', '/api/in/disconnect', { headers: { cookie: a } });
    const gone = (await req(port, 'GET', '/api/in/search?q=tcs', { headers: { cookie: a } })).json<Array<{ token: string }>>();
    expect(gone.some((x) => x.token === 'NSE-TCS')).toBe(false);
    const still = (await req(port, 'GET', '/api/in/search?q=tcs', { headers: { cookie: b } })).json<Array<{ token: string }>>();
    expect(still.some((x) => x.token === 'NSE-TCS')).toBe(true); // b is unaffected
  });
});

describe('everything in one place: no secret anywhere', () => {
  it('after a full session (good and bad logins, prices, candles) no secret value is in any log line or any HTTP body', async () => {
    const { port, logs } = await setup();
    const bodies: string[] = [];
    const bad = await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY, totp: '111111', apiSecret: SECRET } } });
    bodies.push(bad.text);
    const ok = await req(port, 'POST', '/api/in/connect', { body: { broker: 'groww', fields: { apiKey: KEY, totp: TOTP_SECRET } } });
    bodies.push(ok.text, String(ok.headers['set-cookie']));
    const cookie = cookieOf(ok);
    const now = Math.floor(Date.now() / 1000);
    bodies.push((await req(port, 'GET', `/api/in/candles?sym=NSE:TCS&interval=5m&from=${now - 86400}&to=${now}`, { headers: { cookie } })).text);
    bodies.push((await req(port, 'GET', '/api/in/search?q=n', { headers: { cookie } })).text);
    bodies.push((await req(port, 'GET', '/api/in/brokers')).text);
    const { ws, msgs } = await openSocket(port, cookie);
    ws.send(JSON.stringify({ op: 'sub', id: '1', sym: 'NSE:TCS', mode: 'ltp' }));
    await until(() => msgs.some((m) => m.type === 'tick'));
    bodies.push(...msgs.map((m) => JSON.stringify(m)));
    const all = [...bodies, ...logs].join('\n');
    for (const s of [KEY, SECRET, TOKEN, TOTP_SECRET]) expect(all, `leaked ${s.slice(0, 6)}…`).not.toContain(s);
  });
});

describe('personal login switched off', () => {
  it('connect is refused', async () => {
    const { port } = await setup({ PERSONAL_LOGIN: '0' });
    expect((await req(port, 'POST', '/api/in/connect', { body: connectBody() })).status).toBe(404);
  });
});


describe('Angel One through "connect your own broker" (against the mock broker)', () => {
  const CREDS = { apiKey: 'angel-api-key', clientCode: 'T123456', pin: '4321', totpSecret: TOTP_SECRET };
  const RELIANCE = MOCK_SYMBOLS.find((x) => x.name === 'RELIANCE')!;
  const mocks: MockBroker[] = [];
  afterEach(async () => {
    for (const m of mocks.splice(0)) await m.close();
  });

  const body = (over: Record<string, string> = {}) => ({ broker: 'angel', fields: { apiKey: CREDS.apiKey, clientCode: CREDS.clientCode, pin: CREDS.pin, totp: code(), ...over } });

  it('signs in with the visitor\'s own Angel details, searches, and streams ticks for that visitor only', async () => {
    // the hub talks to the mock over real HTTP/WS here, so it must not use the Groww fake fetch
    const mock = await startMockBroker({ ...CREDS, tickMs: 15 });
    mocks.push(mock);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zt-personal-angel-'));
    const logs: string[] = [];
    const log: Logger = { info: (m, f) => logs.push(formatLogLine(m, f)), warn: (m, f) => logs.push(formatLogLine(m, f)), error: (m, f) => logs.push(formatLogLine(m, f)) };
    const cfg = loadConfig(
      { PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, DIST_DIR: path.join(dir, 'x'), ANGEL_BASE_URL: mock.baseUrl, ANGEL_WS_URL: mock.wsUrl, INSTRUMENT_MASTER_URL: mock.masterUrl, ANGEL_MOCK: '1' } as NodeJS.ProcessEnv,
      { rps: 50, burst: 50, timing: { restTimeoutMs: 3000, marketCheckMs: 3_600_000, clientPingMs: 3_600_000 } as never },
    );
    const run = createHub(cfg, { log });
    const port = await run.listen();
    rigs.push({ run, port, dir, logs, fake: fakeGroww() });

    const r = await req(port, 'POST', '/api/in/connect', { body: body() });
    expect(r.status).toBe(200);
    expect(r.json<{ connected: { broker: string } }>().connected.broker).toBe('angel');
    const cookie = cookieOf(r);
    const found = (await req(port, 'GET', '/api/in/search?q=reliance', { headers: { cookie } })).json<Array<{ id: string }>>();
    expect(found.some((x) => x.id === 'NSE:RELIANCE')).toBe(true);
    const { ws, msgs } = await openSocket(port, cookie);
    ws.send(JSON.stringify({ op: 'sub', id: '1', sym: 'NSE:RELIANCE', mode: 'ltp' }));
    await until(() => msgs.some((m) => m.type === 'tick' && m.sym === 'NSE:RELIANCE'));
    expect(mock.activeSubs()).toEqual([`1|1|${RELIANCE.token}`]);
    // the visitor's own login was used (one login for this visitor, nothing shared)
    expect(mock.stats.logins).toBe(1);
    // disconnecting releases the upstream subscription
    await req(port, 'POST', '/api/in/disconnect', { headers: { cookie } });
    await until(() => mock.activeSubs().length === 0, 3000);
    const all = [r.text, String(r.headers['set-cookie']), ...logs, ...msgs.map((m) => JSON.stringify(m))].join('\n');
    for (const secret of [CREDS.pin, CREDS.apiKey, TOTP_SECRET]) expect(all).not.toContain(secret);
  });

  it('a wrong PIN is refused with the broker\'s reason and no session is created', async () => {
    const mock = await startMockBroker({ ...CREDS, tickMs: 15 });
    mocks.push(mock);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zt-personal-angel-'));
    const cfg = loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, DIST_DIR: path.join(dir, 'x'), ANGEL_BASE_URL: mock.baseUrl, ANGEL_WS_URL: mock.wsUrl, INSTRUMENT_MASTER_URL: mock.masterUrl, ANGEL_MOCK: '1' } as NodeJS.ProcessEnv);
    const run = createHub(cfg, { log: { info() {}, warn() {}, error() {} } });
    const port = await run.listen();
    rigs.push({ run, port, dir, logs: [], fake: fakeGroww() });
    const r = await req(port, 'POST', '/api/in/connect', { body: body({ pin: '9999' }) });
    expect(r.status).toBe(401);
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.text).not.toContain('9999');
  });
});

describe('multiple broker accounts in one browser session', () => {
  it('keeps multiple accounts of the same broker alive, switches chart feed, routes trade by accountId, and disconnects individually', async () => {
    const { port } = await setup({ TRADING_ENABLED: '1', TRADE_ALLOW_DIRECT: '1' });

    const c1 = await req(port, 'POST', '/api/in/connect', { body: { ...connectBody(), alias: 'Main', loginMode: 'auto' } });
    expect(c1.status).toBe(200);
    const cookie1 = cookieOf(c1);
    const b1 = c1.json<{ connected: { id: string; label: string; loginMode?: string }; accounts: Array<{ id: string; label: string; active: boolean; loginMode?: string }> }>();
    expect(b1.accounts).toHaveLength(1);
    expect(b1.connected.label).toBe('Groww · Main');
    expect(b1.connected.loginMode).toBe('auto');

    const c2 = await req(port, 'POST', '/api/in/connect', { headers: { cookie: cookie1 }, body: { ...connectBody(), alias: 'HUF', loginMode: 'daily' } });
    expect(c2.status).toBe(200);
    const cookie2 = cookieOf(c2);
    const b2 = c2.json<{ connected: { id: string; label: string }; accounts: Array<{ id: string; label: string; active: boolean; loginMode?: string; expiresAt?: number }> }>();
    expect(b2.accounts).toHaveLength(2);
    expect(b2.accounts.map((a) => a.label)).toEqual(['Groww · Main', 'Groww · HUF']);
    expect(b2.accounts[0].active).toBe(true);
    expect(b2.accounts[1].active).toBe(false);
    expect(b2.accounts[1].loginMode).toBe('daily');
    expect(b2.accounts[1].expiresAt).toBeDefined();

    // Connect a third generic Groww account with no alias — kept separately too
    const c3 = await req(port, 'POST', '/api/in/connect', { headers: { cookie: cookie2 }, body: connectBody() });
    expect(c3.status).toBe(200);
    const cookie3 = cookieOf(c3);
    const b3 = c3.json<{ accounts: Array<{ id: string; label: string }> }>();
    expect(b3.accounts).toHaveLength(3);

    const [a1, a2, a3] = b3.accounts;
    // Trade routes target each account independently via X-HDC-Account
    const st2 = (await req(port, 'GET', '/api/in/trade/status', { headers: { cookie: cookie3, 'x-hdc-account': a2.id } })).json<{ accountId: string; label: string }>();
    expect(st2).toMatchObject({ accountId: a2.id, label: 'Groww · HUF' });
    const bad = await req(port, 'GET', '/api/in/trade/status', { headers: { cookie: cookie3, 'x-hdc-account': 'not-mine' } });
    expect(bad.status).toBe(401);

    // Switch primary feed to account #2
    const sw = await req(port, 'POST', '/api/in/account/active', { headers: { cookie: cookie3 }, body: { accountId: a2.id } });
    expect(sw.status).toBe(200);
    const cookieSw = cookieOf(sw);
    expect(sw.json<{ connected: { id: string }; accounts: Array<{ id: string }> }>().connected.id).toBe(a2.id);
    expect(sw.json<{ accounts: Array<{ id: string }> }>().accounts.map((x) => x.id)).toEqual([a2.id, a1.id, a3.id]);

    // Disconnect only account #1 — #2 and #3 remain live
    const d1 = await req(port, 'POST', '/api/in/disconnect', { headers: { cookie: cookieSw }, body: { accountId: a1.id } });
    expect(d1.status).toBe(204);
    const cookieAfter1 = cookieOf(d1);
    const sess = (await req(port, 'GET', '/api/in/session', { headers: { cookie: cookieAfter1 } })).json<{ accounts: Array<{ id: string }> }>();
    expect(sess.accounts.map((x) => x.id)).toEqual([a2.id, a3.id]);

    // Disconnect without accountId clears all remaining accounts
    const dall = await req(port, 'POST', '/api/in/disconnect', { headers: { cookie: cookieAfter1 } });
    expect(dall.status).toBe(204);
    expect(String(dall.headers['set-cookie'])).toMatch(/zt_ps=;.*Max-Age=0/);
  });
});
