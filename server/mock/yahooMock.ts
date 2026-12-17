// A fake Yahoo Finance chart API for tests and the offline demo: the same response SHAPES the adapter expects (as recalled — Yahoo itself
// has never been reached from here), with SYNTHETIC prices. Injected as the hub's `fetchImpl`, so nothing touches the network.
// Never point a real deployment at this.

import { DAY_SEC, istMidnight, istWeekdayMon0 } from '../util/time';
import { isFxOpen } from '../brokers/yahoo';
import { MARKET_EXCHANGES, MARKET_SYMBOLS, WORLD_SESSIONS, tzOffsetSec, zoneParts, zonedDayStart, type MarketSymbol } from '../../shared/markets';

export const YAHOO_MOCK_BASES: Record<string, number> = {
  'RELIANCE.NS': 2900,
  'TCS.NS': 4100,
  '500325.BO': 2901,
  '^NSEI': 24000,
  '^NSEBANK': 52000,
  '^BSESN': 79000,
  'EURUSD=X': 1.08,
  'USDJPY=X': 150.2,
  'USDINR=X': 84.5,
  'XAUUSD=X': 2650,
  'GC=F': 2650,
  'SI=F': 31.5,
  'CL=F': 72.4,
  'BZ=F': 76.1,
  'NG=F': 3.25,
  // a few US / world symbols with believable levels (every other catalogue symbol gets a stable made-up level, see marketBase)
  AAPL: 230,
  MSFT: 420,
  NVDA: 140,
  '^GSPC': 5800,
  '^IXIC': 19000,
  '^FTSE': 8200,
  '^N225': 38500,
  '^HSI': 20000,
  '7203.T': 2800,
  'VOD.L': 70,
  '0700.HK': 400,
};

const MARKET_BY_Y = new Map<string, MarketSymbol>(MARKET_SYMBOLS.map((m) => [m.y, m]));
const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
/** a stable, made-up price level for a catalogue symbol (SYNTHETIC — never a real price) */
const marketBase = (m: MarketSymbol): number => (m.kind === 'index' ? 1000 + (hash(m.y) % 40000) : 10 + (hash(m.y) % 490));

export interface YahooMockState {
  calls: Array<{ url: string; headers: Record<string, string> }>;
  quoteCalls: number;
  candleCalls: number;
  /** minutes the Indian prices run behind (Yahoo's delay), default 15 */
  delayMin: number;
  /** seconds forex runs behind, default 5 */
  fxDelaySec: number;
  /** answer every request with this HTTP status (e.g. 429, 403) */
  failStatus: number | null;
  /** multiply every price (to test "the price jumped") */
  scale: number;
  /** answer the n-th request (1-based, counted over all requests) with this HTTP status, the others normally */
  failNth?: { n: number; status: number };
  /** every answer takes this long (default 0) — to test requests that overlap */
  delayMs?: number;
  /** how many requests were being answered at the same moment, at most (only counted while delayMs is set) */
  peakInflight?: number;
}

const INDEXES = new Set(['^NSEI', '^NSEBANK', '^BSESN']);

export function fakeYahoo(now: () => number = Date.now, extraBases: Record<string, number> = {}): { fetchImpl: typeof fetch; st: YahooMockState } {
  const baseOf = (sym: string): number | undefined => {
    const b = extraBases[sym] ?? YAHOO_MOCK_BASES[sym];
    if (b !== undefined) return b;
    const m = MARKET_BY_Y.get(sym);
    return m ? marketBase(m) : undefined;
  };
  const st: YahooMockState = { calls: [], quoteCalls: 0, candleCalls: 0, delayMin: 15, fxDelaySec: 5, failStatus: null, scale: 1 };
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const price = (sym: string, t: number): number => {
    const base = baseOf(sym) ?? 100;
    return base * st.scale * (1 + 0.004 * Math.sin(t / 5400));
  };
  const step = (code: string): number => ({ '1m': 60, '2m': 120, '5m': 300, '15m': 900, '30m': 1800, '60m': 3600, '1h': 3600, '1d': DAY_SEC })[code] ?? 0;

  let inflight = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (st.delayMs) {
      inflight++;
      st.peakInflight = Math.max(st.peakInflight ?? 0, inflight);
      try {
        await new Promise((r) => setTimeout(r, st.delayMs));
      } finally {
        inflight--;
      }
    }
    const url = String(input);
    const u = new URL(url);
    st.calls.push({ url, headers: Object.fromEntries([...new Headers(init?.headers).entries()]) });
    if (st.failNth && st.calls.length === st.failNth.n) return json(st.failNth.status, { finance: { error: { code: 'Too Many Requests', description: 'Too Many Requests' } } });
    if (st.failStatus) return json(st.failStatus, { finance: { error: { code: 'Too Many Requests', description: 'Too Many Requests' } } });
    const m = /^\/v8\/finance\/chart\/(.+)$/.exec(u.pathname);
    if (!m) return json(404, { message: 'not found' });
    const sym = decodeURIComponent(m[1]);
    if (baseOf(sym) === undefined) return json(404, { chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } });
    const fx = sym.endsWith('=X');
    // a US / world catalogue symbol: trades in its own exchange's hours and time zone
    const mk = MARKET_BY_Y.get(sym);
    const ex = mk ? MARKET_EXCHANGES[mk.ex] : undefined;
    const sess = ex ? WORLD_SESSIONS[ex.session] : undefined;
    const nowSec = Math.floor(now() / 1000);
    const lastSec = fx ? nowSec - st.fxDelaySec : nowSec - st.delayMin * 60;
    /** the opening time (UNIX s) of the local trading day `day` of the market symbol, or undefined on a weekend */
    const openOfDay = (day: number): number | undefined => {
      if (!sess) return undefined;
      const ds = zonedDayStart(sess.tz, day);
      const dow = (((day + 4) % 7) + 7) % 7;
      return dow >= 1 && dow <= 5 ? ds + sess.open : undefined;
    };
    const interval = u.searchParams.get('interval') ?? '1d';
    const meta = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      currency: fx ? sym.slice(3, 6) : ex ? ex.currency : 'INR',
      symbol: sym,
      exchangeName: fx ? 'CCY' : ex ? mk!.ex : 'NSI',
      instrumentType: fx ? 'CURRENCY' : INDEXES.has(sym) || mk?.kind === 'index' ? 'INDEX' : 'EQUITY',
      exchangeTimezoneName: fx ? 'Europe/London' : sess ? sess.tz : 'Asia/Kolkata',
      gmtoffset: fx ? 0 : sess ? tzOffsetSec(sess.tz, lastSec) : 19800,
      regularMarketPrice: price(sym, lastSec),
      regularMarketTime: lastSec,
      chartPreviousClose: price(sym, lastSec - DAY_SEC),
      regularMarketDayHigh: price(sym, lastSec) * 1.002,
      regularMarketDayLow: price(sym, lastSec) * 0.998,
      ...(fx || INDEXES.has(sym) || mk?.kind === 'index' ? {} : { regularMarketVolume: 123456 }),
      dataGranularity: interval,
      ...extra,
    });

    // quote: one daily candle for today
    if (u.searchParams.get('range')) {
      st.quoteCalls++;
      let t0 = fx ? Math.floor(lastSec / DAY_SEC) * DAY_SEC : istMidnight(lastSec) + 9 * 3600 + 15 * 60; // forex: 00:00 UTC; Indian: 09:15 IST
      if (sess) {
        // the latest trading day that has opened by `lastSec`: today's open in the exchange's own time zone, or the last weekday's
        const d = zoneParts(sess.tz, lastSec).day;
        t0 = lastSec;
        for (let k = 0; k < 7; k++) {
          const o = openOfDay(d - k);
          if (o !== undefined && o <= lastSec) {
            t0 = o;
            break;
          }
        }
      }
      const o = price(sym, t0);
      return json(200, {
        chart: {
          result: [{ meta: meta(), timestamp: [t0], indicators: { quote: [{ open: [o], high: [Math.max(o, price(sym, lastSec))], low: [Math.min(o, price(sym, lastSec))], close: [price(sym, lastSec)], volume: [fx ? 0 : 1000] }] } }],
          error: null,
        },
      });
    }

    // candles
    st.candleCalls++;
    const from = Number(u.searchParams.get('period1'));
    const to = Number(u.searchParams.get('period2'));
    const sec = step(interval);
    if (!Number.isFinite(from) || !Number.isFinite(to) || sec === 0) return json(400, { chart: { result: null, error: { code: 'Bad Request', description: 'Invalid input' } } });
    const ts: number[] = [];
    if (sess) {
      // US / world: bars inside the exchange's regular hours, in its own time zone (no lunch break, no holidays — like the app itself)
      for (let d = zoneParts(sess.tz, from).day; d <= zoneParts(sess.tz, to).day; d++) {
        const open = openOfDay(d);
        if (open === undefined) continue;
        if (interval === '1d') {
          if (open >= from && open <= to && open <= lastSec) ts.push(open); // Yahoo stamps a daily bar with the session's opening time
        } else {
          for (let t = open; t < open + (sess.close - sess.open); t += sec) if (t >= from && t <= to && t <= lastSec) ts.push(t);
        }
      }
    } else if (interval === '1d') {
      for (let d = Math.floor(from / DAY_SEC) * DAY_SEC; d <= to; d += DAY_SEC) {
        if (fx) {
          if (new Date(d * 1000).getUTCDay() % 6 !== 0 && d <= lastSec) ts.push(d); // weekdays, 00:00 UTC
        } else {
          const t = istMidnight(d + 1) + 9 * 3600 + 15 * 60; // 09:15 IST
          if (istWeekdayMon0(t) <= 4 && t >= from && t <= to && t <= lastSec) ts.push(t);
        }
      }
    } else if (fx) {
      for (let t = Math.ceil(from / sec) * sec; t <= to && t <= lastSec; t += sec) if (isFxOpen(t * 1000)) ts.push(t);
    } else {
      for (let d = istMidnight(from); d <= to; d += DAY_SEC) {
        if (istWeekdayMon0(d + 1) > 4) continue;
        const open = d + 9 * 3600 + 15 * 60;
        const close = d + 15 * 3600 + 30 * 60;
        for (let t = open; t < close; t += sec) if (t >= from && t <= to && t <= lastSec) ts.push(t);
      }
    }
    const open: Array<number | null> = [];
    const high: Array<number | null> = [];
    const low: Array<number | null> = [];
    const close: Array<number | null> = [];
    const volume: Array<number | null> = [];
    ts.forEach((t, i) => {
      if (i > 0 && i % 97 === 0) {
        // Yahoo marks an interval without trades with nulls
        open.push(null);
        high.push(null);
        low.push(null);
        close.push(null);
        volume.push(null);
        return;
      }
      const o = price(sym, t);
      const c = price(sym, t + sec);
      open.push(o);
      close.push(c);
      high.push(Math.max(o, c) * 1.0005);
      low.push(Math.min(o, c) * 0.9995);
      volume.push(fx || INDEXES.has(sym) || mk?.kind === 'index' ? 0 : 1000 + (i % 500));
    });
    return json(200, { chart: { result: [{ meta: meta(), timestamp: ts, indicators: { quote: [{ open, high, low, close, volume }] } }], error: null } });
  }) as typeof fetch;
  return { fetchImpl, st };
}

/** a small Angel-style instrument master the demo and tests share (NSE/BSE stocks and indices, plus a future that Yahoo cannot serve) */
export const YAHOO_MOCK_MASTER = [
  { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', exch_seg: 'NSE', instrumenttype: '', tick_size: '5', lotsize: '1' },
  { token: '11536', symbol: 'TCS-EQ', name: 'TCS', exch_seg: 'NSE', instrumenttype: '', tick_size: '5', lotsize: '1' },
  { token: '500325', symbol: 'RELIANCE', name: 'RELIANCE', exch_seg: 'BSE', instrumenttype: '', tick_size: '5', lotsize: '1' },
  { token: '99926000', symbol: 'Nifty 50', name: 'NIFTY', exch_seg: 'NSE', instrumenttype: 'AMXIDX', tick_size: '-1', lotsize: '1' },
  { token: '99926009', symbol: 'Nifty Bank', name: 'BANKNIFTY', exch_seg: 'NSE', instrumenttype: 'AMXIDX', tick_size: '-1', lotsize: '1' },
  { token: '99919000', symbol: 'SENSEX', name: 'SENSEX', exch_seg: 'BSE', instrumenttype: 'AMXIDX', tick_size: '-1', lotsize: '1' },
  { token: '99926004', symbol: 'Nifty Smallcap', name: 'NIFTYSMLCAP', exch_seg: 'NSE', instrumenttype: 'AMXIDX', tick_size: '-1', lotsize: '1' },
  { token: '35003', symbol: 'RELIANCE28NOV24FUT', name: 'RELIANCE', exch_seg: 'NFO', instrumenttype: 'FUTSTK', expiry: '28NOV2024', tick_size: '5', lotsize: '250' },
];
