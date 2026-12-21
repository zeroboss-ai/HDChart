// Offline demo/e2e hub for "bring your own broker": no broker credentials on the server, visitors sign in from the Connect screen,
// and the broker behind it is a FAKE Groww (server/mock/growwMock.ts) with SYNTHETIC prices.
//   Fake details to type in the Connect screen:  Groww → API key GROWWAPIKEY-0123456789ABCDEF, authenticator secret JBSWY3DPEHPK3PXP
// Never use this for real money or a real deployment.

import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../config';
import { createHub } from '../index';
import { consoleLogger } from '../util/log';
import { MOCK_SYMBOLS } from './angelMock';
import { fakeGroww, growwOrderServer } from './growwMock';
import { startFakeProxy } from './fakeProxy';
import { fakeYahoo } from './yahooMock';

const cfg = loadConfig(
  {
    PORT: process.env.PORT ?? '8788',
    HOST: process.env.HOST ?? '127.0.0.1',
    DATA_DIR: path.join(os.tmpdir(), 'hdchart-personal-mock'),
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173',
    // the free delayed public feed is off here unless asked for (MOCK_DELAYED=1), so the broker sign-in screens behave as without it
    DELAYED_FEED: process.env.MOCK_DELAYED ? '1' : '0',
    ...(process.env.DIST_DIR ? { DIST_DIR: process.env.DIST_DIR } : {}),
    // MOCK_TRADE=1: order placing is switched on, and the fake Groww's "orders" address is one only the fake static-IP proxy can reach
    ...(process.env.MOCK_TRADE ? { TRADING_ENABLED: '1', TRADE_ALLOW_PRIVATE_PROXY: '1', GROWW_API_BASE: 'http://broker.test', IP_ECHO_URL: 'http://broker.test/ip' } : {}),
    // MOCK_ALLOW_DIRECT=1: the operator also lets orders leave from this server's own (default) IP
    ...(process.env.MOCK_ALLOW_DIRECT ? { TRADE_ALLOW_DIRECT: '1' } : {}),
  } as NodeJS.ProcessEnv,
  {
    timing: { pollMs: Number(process.env.MOCK_POLL_MS ?? 400) } as never,
    // the browser test signs in many times in a row; the real limits (6/min per IP, 5 per 10 min per account) stay on otherwise
    ...(process.env.MOCK_RELAXED ? { limits: { connectPerMin: 100, connectPerAccount10Min: 100 } } : {}),
  },
);
const fake = fakeGroww();
// a FAKE Yahoo (synthetic prices, the shapes the adapter expects) for the free delayed feed; same base prices as the fake broker
const yahooBases: Record<string, number> = {};
const YAHOO_INDEX: Record<string, string> = { NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK', SENSEX: '^BSESN' };
for (const m of MOCK_SYMBOLS) yahooBases[m.index ? YAHOO_INDEX[m.name] : `${m.name}.NS`] = m.base;
const yahoo = fakeYahoo(Date.now, yahooBases);
// drift the fake price a little each call so the chart visibly moves
const orig = fake.fetchImpl;
// the shared (not-signed-in) symbol list is Angel One's public instrument master; serve a small synthetic one
const sharedMaster = MOCK_SYMBOLS.map((m) => ({ token: m.token, symbol: m.symbol, name: m.name, expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: m.index ? 'AMXIDX' : '', exch_seg: m.seg, tick_size: m.index ? '-1.000000' : '5.000000' }));
// MOCK_LATENCY_MS=400: every fake-Yahoo answer takes that long (+ up to 25 % jitter), like a real internet round trip — for timing work (scripts/perf-india.mjs)
// MOCK_LOG_YAHOO=1: print one line per fake-Yahoo request (what was asked, when), to count and order them
const yahooLatency = Number(process.env.MOCK_LATENCY_MS ?? 0);
const t0 = Date.now();
const fetchImpl = (async (...a: Parameters<typeof fetch>) => {
  if (String(a[0]).includes('/v8/finance/chart/')) {
    if (process.env.MOCK_LOG_YAHOO) {
      const u = new URL(String(a[0]));
      consoleLogger.info(`YAHOO +${Date.now() - t0}ms ${decodeURIComponent(u.pathname.split('/').pop() ?? '')} ${u.searchParams.get('interval')} ${u.searchParams.get('range') ?? `${u.searchParams.get('period1')}..${u.searchParams.get('period2')}`}`);
    }
    if (yahooLatency > 0) await new Promise((r) => setTimeout(r, yahooLatency * (1 + Math.random() * 0.25)));
    return yahoo.fetchImpl(...a);
  }
  if (String(a[0]).includes('OpenAPIScripMaster.json')) return new Response(JSON.stringify(sharedMaster), { headers: { 'content-type': 'application/json' } });
  fake.st.price = Math.round((fake.st.price + (Math.random() - 0.5) * 2) * 20) / 20;
  return orig(...a);
}) as typeof fetch;
const running = createHub(cfg, { log: consoleLogger, fetchImpl });
// the fake static-IP proxy (fixed login, below) in front of the fake Groww's order endpoints; its "what is my IP" answers 203.0.113.9
const trade = process.env.MOCK_TRADE
  ? await (async () => {
      const orders = await growwOrderServer(fake);
      const proxy = await startFakeProxy({ port: Number(process.env.MOCK_PROXY_PORT ?? 8798), user: 'student42', pass: 'Pr0xy-P4ss-Very-Secret', route: (h, p) => (h === 'broker.test' ? { host: '127.0.0.1', port: orders.port } : { host: h, port: p }) });
      consoleLogger.info(`MOCK static-IP proxy on 127.0.0.1:${proxy.port} (a fixed fake login) — order calls only`);
      return { proxy, orders };
    })()
  : null;
const port = await running.listen();
consoleLogger.info(`PERSONAL-LOGIN mock hub on http://${cfg.host}:${port} — FAKE Groww behind it, every price is SYNTHETIC`);
const stop = (): void => {
  void Promise.all([running.close(), trade?.proxy.close(), trade?.orders.close()]).then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
