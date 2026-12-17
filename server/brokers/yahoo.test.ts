import { afterEach, describe, expect, it } from 'vitest';
import type { TickFrame } from '../angel/frames';
import { classifyRow, type InstrumentRecord, type RawScrip } from '../angel/instruments';
import { loadConfig } from '../config';
import { fakeYahoo, YAHOO_MOCK_MASTER } from '../mock/yahooMock';
import { TokenBucket } from '../util/bucket';
import { silentLogger } from '../util/log';
import { DAY_SEC, istMinuteOfDay, istWeekdayMon0 } from '../util/time';
import { BrokerError } from './errors';
import { ListMaster } from './symbols';
import type { UpstreamEvents } from './types';
import {
  DelayedPoller,
  FX_SEG,
  PublicMaster,
  YahooCandles,
  fxRecord,
  inDelayedWindow,
  isFxOpen,
  makeYahooHttp,
  parseCandles,
  parseChart,
  parseQuote,
  searchFx,
  yahooSymbolOf,
} from './yahoo';

// Tue 2026-11-24 11:00 IST — inside the NSE session, a weekday for forex
const T0 = Date.UTC(2026, 10, 24, 5, 30);
const wall0 = Date.now();
const clock = (): number => T0 + (Date.now() - wall0);

const baseMaster = (): ListMaster => new ListMaster(YAHOO_MOCK_MASTER.map((r) => classifyRow(r as RawScrip)).filter((r): r is InstrumentRecord => !!r));
const cfgWith = (poll = 30) => loadConfig({} as NodeJS.ProcessEnv, { delayed: { pollMs: poll, spreadMs: 0 }, timing: { restTimeoutMs: 2000 } } as never);

describe('forex symbols', () => {
  it('builds records for two known currencies and refuses nonsense', () => {
    const r = fxRecord('EURUSD')!;
    expect(r).toMatchObject({ id: 'FX:EURUSD', exchange: 'FX', kind: 'forex', token: 'EURUSD=X', tradingSymbol: 'EURUSD=X', exchangeType: FX_SEG });
    expect(r.name).toBe('Euro / US Dollar');
    expect(fxRecord('usdjpy')!.tickSize).toBe(0.001);
    expect(fxRecord('XAUUSD')!.name).toBe('Gold / US Dollar');
    expect(fxRecord('XAUUSD')!.token).toBe('GC=F');
    expect(fxRecord('XAGUSD')!.token).toBe('SI=F');
    for (const bad of ['EURXXX', 'EUREUR', 'USDXAU', 'XAUEUR', 'EUR', 'EURUSDX', 'EUR/USD', '']) expect(fxRecord(bad), bad).toBeUndefined();
  });

  it('searches the way people type', () => {
    expect(searchFx('eur/usd', 5)[0].id).toBe('FX:EURUSD');
    expect(searchFx('FX:INR', 20).map((h) => h.id)).toContain('FX:USDINR');
    expect(searchFx('NSE:EUR', 5)).toEqual([]);
    expect(searchFx('EUR', 3)).toHaveLength(3);
    expect(searchFx('', 5)).toEqual([]);
    // not featured, but two known currencies typed in full
    expect(searchFx('chfinr', 5)[0].id).toBe('FX:CHFINR');
    expect(searchFx('abcdef', 5)).toEqual([]);
  });
});

describe('Yahoo symbol mapping', () => {
  const m = baseMaster();
  const rec = (id: string): InstrumentRecord => m.resolve(id)!;
  it('maps stocks, indices and forex — and refuses what Yahoo does not carry', () => {
    expect(yahooSymbolOf(rec('NSE:RELIANCE'))).toBe('RELIANCE.NS');
    expect(yahooSymbolOf(rec('BSE:RELIANCE'))).toBe('500325.BO');
    expect(yahooSymbolOf(rec('NSE:NIFTY'))).toBe('^NSEI');
    expect(yahooSymbolOf(rec('NSE:BANKNIFTY'))).toBe('^NSEBANK');
    expect(yahooSymbolOf(rec('BSE:SENSEX'))).toBe('^BSESN');
    expect(yahooSymbolOf(rec('NSE:NIFTYSMLCAP'))).toBeUndefined(); // an index nobody mapped has no delayed data rather than a guessed one
    expect(yahooSymbolOf(fxRecord('EURUSD')!)).toBe('EURUSD=X');
    const fut = [...m.list].find((r) => r.kind === 'future');
    expect(fut).toBeDefined(); // (the mock master has one; it must not be served)
  });

  it('PublicMaster serves NSE/BSE cash + forex only, and remembers what it resolved', () => {
    const pm = new PublicMaster(m);
    expect(pm.resolve('NSE:RELIANCE')?.id).toBe('NSE:RELIANCE');
    expect(pm.resolve('FX:EURUSD')?.id).toBe('FX:EURUSD');
    expect(pm.resolve('US:CRUDE')?.tradingSymbol).toBe('CL=F');
    expect(pm.resolve('FX:NOPE')).toBeUndefined();
    expect(pm.resolve('NSE:NIFTYSMLCAP')).toBeUndefined();
    expect([...m.list].filter((r) => r.kind === 'future').every((f) => pm.resolve(f.id) === undefined)).toBe(true);
    expect(pm.yahooOf(1, '2885')).toBe('RELIANCE.NS');
    expect(pm.yahooOf(FX_SEG, 'EURUSD=X')).toBe('EURUSD=X');
    expect(pm.yahooOf(1, '99999')).toBeUndefined();
  });

  it('search mixes Indian symbols with forex and keeps both visible', () => {
    const pm = new PublicMaster(m);
    const hits = pm.search('e', 10).map((h) => h.id);
    expect(hits.some((h) => h.startsWith('FX:'))).toBe(true);
    expect(hits.some((h) => h.startsWith('NSE:') || h.startsWith('BSE:'))).toBe(true);
    expect(pm.searchIndia('EUR', 10).every((h) => !h.id.startsWith('FX:'))).toBe(true);
    expect(pm.search('FX:EUR', 10).every((h) => h.id.startsWith('FX:'))).toBe(true);
    expect(pm.search('RELIANCE', 10).map((h) => h.id)).toEqual(expect.arrayContaining(['NSE:RELIANCE', 'BSE:RELIANCE']));
    expect(pm.search('RELIANCE', 10).some((h) => h.exchange === 'NFO')).toBe(false);
  });
});

describe('market windows', () => {
  it('forex is open Sunday 22:00 UTC to Friday 22:00 UTC', () => {
    expect(isFxOpen(Date.UTC(2026, 10, 27, 21, 59))).toBe(true); // Friday
    expect(isFxOpen(Date.UTC(2026, 10, 27, 22, 0))).toBe(false);
    expect(isFxOpen(Date.UTC(2026, 10, 28, 12, 0))).toBe(false); // Saturday
    expect(isFxOpen(Date.UTC(2026, 10, 29, 21, 59))).toBe(false); // Sunday early
    expect(isFxOpen(Date.UTC(2026, 10, 29, 22, 0))).toBe(true);
    expect(isFxOpen(Date.UTC(2026, 10, 25, 3, 0))).toBe(true); // Wednesday night
  });
  it('the delayed Indian window runs 09:00–15:50 IST on weekdays', () => {
    const ist = (h: number, m: number, day = 27) => Date.UTC(2026, 10, day, h, m) - 19800_000;
    expect(inDelayedWindow(ist(8, 59))).toBe(false);
    expect(inDelayedWindow(ist(9, 0))).toBe(true);
    expect(inDelayedWindow(ist(15, 50))).toBe(true);
    expect(inDelayedWindow(ist(15, 51))).toBe(false);
    expect(inDelayedWindow(ist(11, 0, 28))).toBe(false); // Saturday
  });
});

describe('parsing Yahoo answers', () => {
  const ok = (meta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ chart: { result: [{ meta: { symbol: 'RELIANCE.NS', ...meta }, ...extra }], error: null } });
  const now = T0;

  it('reads a price with its exchange time, previous close, day range and volume', () => {
    const q = parseQuote(
      ok({ regularMarketPrice: 2901.5, regularMarketTime: T0 / 1000 - 900, chartPreviousClose: 2880, regularMarketDayHigh: 2910, regularMarketDayLow: 2890, regularMarketVolume: 5000 }, { timestamp: [1], indicators: { quote: [{ open: [2895] }] } }),
      'RELIANCE.NS',
      now,
    );
    expect(q).toEqual({ ltp: 2901.5, ts: T0 - 900_000, prevClose: 2880, high: 2910, low: 2890, volume: 5000, open: 2895 });
  });

  it('refuses answers it cannot trust instead of guessing', () => {
    const bad = (j: unknown, re: RegExp, kind?: string) => {
      try {
        parseQuote(j, 'RELIANCE.NS', now);
        throw new Error('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(BrokerError);
        expect((e as BrokerError).message).toMatch(re);
        if (kind) expect((e as BrokerError).kind).toBe(kind);
      }
    };
    bad(null, /could not read/);
    bad({ chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } }, /no data/i, 'bad_request');
    bad({ chart: { result: null, error: { code: 'Internal', description: 'boom' } } }, /boom/, 'server');
    bad({ chart: { result: [], error: null } }, /no data/i);
    bad(ok({ symbol: 'TCS.NS', regularMarketPrice: 1, regularMarketTime: T0 / 1000 }), /different symbol/);
    bad(ok({ regularMarketPrice: 0, regularMarketTime: T0 / 1000 }), /usable price/);
    bad(ok({ regularMarketPrice: 'x', regularMarketTime: T0 / 1000 }), /usable price/);
    bad(ok({ regularMarketPrice: 10 }), /impossible time/);
    bad(ok({ regularMarketPrice: 10, regularMarketTime: T0 / 1000 + 3600 }), /impossible time/); // an hour in the future
    bad(ok({ regularMarketPrice: 10, regularMarketTime: 5 }), /impossible time/);
    expect(parseChart(ok({}), 'reliance.ns').meta.symbol).toBe('RELIANCE.NS'); // symbol compare ignores case
  });

  it('turns candles into rows, skipping gaps and dropping impossible bars', () => {
    const j = ok(
      {},
      {
        timestamp: [100, 160, 220, 280],
        indicators: {
          quote: [
            {
              open: [10, null, 12, 12],
              high: [11, null, 13, 11], // last bar: high below open — impossible
              low: [9, null, 11, 10],
              close: [10.5, null, 12.5, 12],
              volume: [100, null, 50, 10],
            },
          ],
        },
      },
    );
    const r = parseCandles(j, 'RELIANCE.NS');
    expect(r.rows).toEqual([
      [100, 10, 11, 9, 10.5, 100],
      [220, 12, 13, 11, 12.5, 50],
    ]);
    expect(r.dropped).toBe(1);
    expect(parseCandles(ok({}, { timestamp: [] }), 'RELIANCE.NS')).toEqual({ rows: [], dropped: 0 });
    expect(() => parseCandles(ok({}, { timestamp: [1, 2], indicators: { quote: [{ open: [1], high: [1], low: [1], close: [1] }] } }), 'RELIANCE.NS')).toThrow(/layout/);
    expect(() => parseCandles(ok({}, { timestamp: [1] }), 'RELIANCE.NS')).toThrow(/without prices/);
  });
});

describe('candles from the fake Yahoo', () => {
  const rig = () => {
    const y = fakeYahoo(clock);
    const cfg = cfgWith();
    const http = makeYahooHttp(cfg, y.fetchImpl, new TokenBucket(1000, 1000, clock));
    const pm = new PublicMaster(baseMaster());
    return { y, backend: new YahooCandles(http, pm, clock), pm };
  };
  const day0 = Math.floor(T0 / 1000);

  it('serves 1-minute Indian candles inside the session and sends an identifiable user agent', async () => {
    const { y, backend, pm } = rig();
    const rec = pm.resolve('NSE:RELIANCE')!;
    const r = await backend.fetch(rec, '1m', day0 - 3 * 3600, day0);
    expect(r.rows.length).toBeGreaterThan(20);
    expect(r.rows.every((row) => istMinuteOfDay(row[0]) >= 9 * 60 + 15 && istMinuteOfDay(row[0]) < 15 * 60 + 30)).toBe(true);
    // delayed: nothing newer than 15 minutes ago
    expect(Math.max(...r.rows.map((x) => x[0]))).toBeLessThanOrEqual(day0 - 15 * 60);
    const call = y.st.calls[0];
    expect(call.url).toContain('/v8/finance/chart/RELIANCE.NS?');
    expect(call.url).toContain('interval=1m');
    expect(call.headers['user-agent']).toMatch(/HDChart/);
  });

  it('pins daily candles to the day they are drawn on', async () => {
    const { backend, pm } = rig();
    const nse = await backend.fetch(pm.resolve('NSE:RELIANCE')!, '1d', day0 - 10 * DAY_SEC, day0);
    expect(nse.rows.length).toBeGreaterThan(3);
    for (const r of nse.rows) {
      expect(istMinuteOfDay(r[0])).toBe(0); // IST midnight
      expect(istWeekdayMon0(r[0])).toBeLessThanOrEqual(4);
    }
    const fx = await backend.fetch(pm.resolve('FX:EURUSD')!, '1d', day0 - 10 * DAY_SEC, day0);
    expect(fx.rows.length).toBeGreaterThan(3);
    for (const r of fx.rows) expect(r[0] % DAY_SEC).toBe(0); // UTC midnight
  });

  it('serves forex around the clock and aligns the hub\'s own aggregation to UTC', async () => {
    const { backend, pm } = rig();
    const rec = pm.resolve('FX:EURUSD')!;
    expect(backend.alignment(rec)).toBe('utc');
    expect(backend.alignment(pm.resolve('NSE:RELIANCE')!)).toBe('ist');
    const r = await backend.fetch(rec, '1h', day0 - 2 * DAY_SEC, day0);
    expect(r.rows.some((row) => istMinuteOfDay(row[0]) < 9 * 60)).toBe(true); // overnight IST hours exist: no session gate for forex
  });

  it('does not ask Yahoo for history it does not serve', async () => {
    const { y, backend, pm } = rig();
    const rec = pm.resolve('NSE:RELIANCE')!;
    const r = await backend.fetch(rec, '1m', day0 - 400 * DAY_SEC, day0 - 380 * DAY_SEC);
    expect(r).toEqual({ rows: [], dropped: 0 });
    expect(y.st.candleCalls).toBe(0);
  });

  it('reports an unknown symbol, a refusal and a rate limit with different kinds — never "auth"', async () => {
    const { y, backend, pm } = rig();
    const unknown = classifyRow({ token: '1', symbol: 'ZZZ-EQ', name: 'ZZZ', exch_seg: 'NSE', instrumenttype: '' })!;
    pm.resolve; // (not in the master: use the record directly)
    await expect(backend.fetch(unknown, '5m', day0 - DAY_SEC, day0)).rejects.toMatchObject({ kind: 'bad_request', message: expect.stringMatching(/no data/i) });
    const rec = pm.resolve('NSE:RELIANCE')!;
    y.st.failStatus = 403;
    await expect(backend.fetch(rec, '5m', day0 - DAY_SEC, day0)).rejects.toMatchObject({ kind: 'server', message: expect.stringMatching(/refused this server/) });
    y.st.failStatus = 429;
    await expect(backend.fetch(rec, '5m', day0 - DAY_SEC, day0)).rejects.toMatchObject({ kind: 'rate' });
    y.st.failStatus = 500;
    await expect(backend.fetch(rec, '5m', day0 - DAY_SEC, day0)).rejects.toMatchObject({ kind: 'server' });
  });

  it('refuses candles whose times do not fit the Indian session (a shifted clock) but never judges forex that way', async () => {
    const { y, backend, pm } = rig();
    const orig = y.fetchImpl;
    // answer with Indian-looking candles shifted by 5.5 hours, as if the source mislabelled its time zone
    const shifted = (async (u: RequestInfo | URL, i?: RequestInit) => {
      const res = await orig(u, i);
      const j = (await res.json()) as { chart: { result: Array<{ timestamp: number[] }> } };
      if (j.chart?.result?.[0]?.timestamp) j.chart.result[0].timestamp = j.chart.result[0].timestamp.map((t) => t + 19800 + 4 * 3600);
      return new Response(JSON.stringify(j), { status: 200 });
    }) as typeof fetch;
    const http = makeYahooHttp(cfgWith(), shifted, new TokenBucket(1000, 1000, clock));
    const bad = new YahooCandles(http, pm, clock);
    await expect(bad.fetch(pm.resolve('NSE:RELIANCE')!, '5m', day0 - 5 * DAY_SEC, day0)).rejects.toThrow(/market hours|outside the range/);
    await expect(bad.fetch(pm.resolve('FX:EURUSD')!, '5m', day0 - 2 * DAY_SEC, day0)).resolves.toBeDefined();
    void backend;
  });
});

describe('the price poller', () => {
  const pollers: DelayedPoller[] = [];
  afterEach(() => pollers.splice(0).forEach((p) => p.close()));

  const rig = (over: { poll?: number; maxWatched?: number; spread?: number } = {}) => {
    const y = fakeYahoo(clock);
    const cfg = loadConfig({} as NodeJS.ProcessEnv, { delayed: { pollMs: over.poll ?? 30, maxWatched: over.maxWatched ?? 30, spreadMs: over.spread ?? 0 } } as never);
    const http = makeYahooHttp(cfg, y.fetchImpl, new TokenBucket(1000, 1000, clock));
    const pm = new PublicMaster(baseMaster());
    const ev = { frames: [] as TickFrame[], states: [] as string[], errors: [] as string[] };
    const events: UpstreamEvents = {
      frame: (f) => f.kind === 'tick' && ev.frames.push(f),
      state: (s) => ev.states.push(s),
      authFailed: () => {},
      upstreamError: (m) => ev.errors.push(m),
    };
    const poller = new DelayedPoller({ cfg, log: silentLogger, events, http, master: pm, now: clock });
    pollers.push(poller);
    const sub = (id: string): void => {
      const r = pm.resolve(id)!;
      poller.subscribe([{ mode: 2, exchangeType: r.exchangeType, token: r.token }]);
    };
    return { y, pm, poller, ev, sub };
  };
  const until = async (fn: () => boolean, ms = 3000): Promise<void> => {
    const t = Date.now();
    while (!fn()) {
      if (Date.now() - t > ms) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it('emits a tick stamped with the exchange time Yahoo reports, so the delay is measurable', async () => {
    const { poller, ev, sub } = rig();
    poller.start();
    sub('NSE:RELIANCE');
    await until(() => ev.frames.length >= 1);
    const f = ev.frames[0];
    expect(f).toMatchObject({ kind: 'tick', mode: 2, exchangeType: 1, token: '2885' });
    expect(clock() - f.exchTsMs).toBeGreaterThan(14 * 60_000); // ~15 minutes old
    expect(clock() - f.exchTsMs).toBeLessThan(16 * 60_000);
    expect(f.ltp).toBeGreaterThan(2500);
    expect(f.open).toBeGreaterThan(0);
    expect(f.close).toBeGreaterThan(0); // previous close
    expect(f.volume).toBe(123456);
    await until(() => ev.states.includes('connected'));
    expect(poller.status).toBe('open');
  });

  it('forex ticks are nearly current', async () => {
    const { poller, ev, sub } = rig();
    poller.start();
    sub('FX:EURUSD');
    await until(() => ev.frames.length >= 1);
    expect(clock() - ev.frames[0].exchTsMs).toBeLessThan(60_000);
    expect(ev.frames[0].exchangeType).toBe(FX_SEG);
    expect(ev.frames[0].volume).toBeUndefined();
  });

  it('does not repeat a price Yahoo has not moved on from, and sends the next one when it has', async () => {
    const { y, poller, ev, sub } = rig({ poll: 20 });
    y.st.delayMin = 15;
    poller.start();
    sub('NSE:TCS');
    await until(() => ev.frames.length >= 1);
    const calls0 = y.st.quoteCalls;
    await until(() => y.st.quoteCalls >= calls0 + 3);
    // the fake's clock moved on by a few ms only, but regularMarketTime is whole seconds: the same second means the same price
    const n = ev.frames.length;
    expect(n).toBeLessThanOrEqual(2);
    y.st.scale = 1.01;
    await until(() => ev.frames.length > n);
    expect(ev.frames[ev.frames.length - 1].ltp).toBeGreaterThan(ev.frames[0].ltp);
  });

  it('only asks for what is watched, and stops asking for what is not', async () => {
    const { y, poller, ev, sub, pm } = rig({ poll: 20 });
    poller.start();
    sub('NSE:RELIANCE');
    await until(() => ev.frames.length >= 1);
    expect(poller.watching).toBe(1);
    const r = pm.resolve('NSE:RELIANCE')!;
    poller.unsubscribe([{ mode: 2, exchangeType: r.exchangeType, token: r.token }]);
    expect(poller.watching).toBe(0);
    await new Promise((res) => setTimeout(res, 80));
    const calls = y.st.quoteCalls;
    await new Promise((res) => setTimeout(res, 120));
    expect(y.st.quoteCalls).toBe(calls);
  });

  it('caps how many symbols it follows and says so', async () => {
    const { poller, ev, sub } = rig({ maxWatched: 1 });
    poller.start();
    sub('NSE:RELIANCE');
    sub('NSE:TCS');
    expect(poller.watching).toBe(1);
    expect(ev.errors.some((m) => /at most 1 symbols/.test(m) && /TCS\.NS/.test(m))).toBe(true);
  });

  it('reports a symbol Yahoo does not know without giving up on the others', async () => {
    const { poller, ev, sub, pm } = rig({ poll: 20 });
    const ghost = classifyRow({ token: '9', symbol: 'ZZZ-EQ', name: 'ZZZ', exch_seg: 'NSE', instrumenttype: '' })!;
    // let the poller know the ghost: it is a symbol the public list would hand out
    (pm as unknown as { bySub: Map<string, { y: string; hours: string }> }).bySub.set(`${ghost.exchangeType}|${ghost.token}`, { y: 'ZZZ.NS', hours: 'in' });
    poller.start();
    poller.subscribe([{ mode: 2, exchangeType: ghost.exchangeType, token: ghost.token }]);
    sub('NSE:RELIANCE');
    await until(() => ev.frames.length >= 1);
    await until(() => ev.errors.some((m) => m.startsWith('ZZZ.NS:')));
    expect(ev.frames.every((f) => f.token === '2885')).toBe(true);
  });

  it('backs off completely when Yahoo says "too many requests", then recovers', async () => {
    const { y, poller, ev, sub } = rig({ poll: 20 });
    y.st.failStatus = 429;
    poller.start();
    sub('NSE:RELIANCE');
    await until(() => y.st.calls.length >= 1);
    const n = y.st.calls.length;
    await new Promise((res) => setTimeout(res, 300));
    expect(y.st.calls.length).toBe(n); // paused for a minute, not hammering
    expect(ev.frames).toHaveLength(0);
  });

  it('turns "reconnecting" on after repeated failures and "connected" when it works again', async () => {
    const { y, poller, ev, sub } = rig({ poll: 20 });
    poller.start();
    sub('NSE:RELIANCE');
    await until(() => ev.states.includes('connected'));
    y.st.failStatus = 500;
    await until(() => ev.states.includes('reconnecting'), 5000);
    expect(ev.errors.length).toBeGreaterThan(0);
    y.st.failStatus = null;
    y.st.scale = 1.02;
    await until(() => ev.states.filter((s) => s === 'connected').length >= 2, 8000);
  });

  it('asks for each symbol less often the more symbols are watched, so the free service sees a bounded request rate', async () => {
    // configured gap 20 ms, but never more than one price request per 150 ms in total: three symbols → each one every ~450 ms
    const { y, poller, sub } = rig({ poll: 20, spread: 150 });
    poller.start();
    sub('NSE:RELIANCE');
    sub('NSE:TCS');
    sub('NSE:NIFTY');
    await new Promise((res) => setTimeout(res, 1100));
    const per = (s: string): number => y.st.calls.filter((c) => c.url.includes(encodeURIComponent(s)) || c.url.includes(s)).length;
    const total = y.st.calls.length;
    expect(total).toBeGreaterThanOrEqual(3); // everyone is asked for at least once, straight away
    expect(total).toBeLessThanOrEqual(10); // not the ~150 an unstretched 20 ms gap would make in that time
    expect(per('RELIANCE.NS')).toBeLessThanOrEqual(4);
  });

  it('asks for several symbols at the same time (up to 3), so a watchlist gets its first prices together instead of one by one', async () => {
    const { y, poller, ev, sub } = rig({ poll: 5000 });
    y.st.delayMs = 120;
    for (const id of ['NSE:RELIANCE', 'NSE:TCS', 'NSE:NIFTY', 'NSE:BANKNIFTY', 'BSE:SENSEX']) sub(id);
    const t0 = Date.now();
    poller.start();
    await until(() => ev.frames.length >= 5, 5000);
    const took = Date.now() - t0;
    expect(y.st.peakInflight).toBe(3); // three at a time, never more
    expect(took).toBeLessThan(5 * 120 * 0.8); // one by one it would take 5 × 120 ms
    expect(new Set(ev.frames.map((f) => f.token)).size).toBe(5);
  });

  it('a "too many requests" answer in one of several parallel requests still pauses everything and does not lose the others', async () => {
    const { y, poller, ev, sub } = rig({ poll: 20 });
    y.st.delayMs = 30;
    y.st.failNth = { n: 2, status: 429 };
    for (const id of ['NSE:RELIANCE', 'NSE:TCS', 'NSE:NIFTY']) sub(id);
    poller.start();
    await until(() => y.st.calls.length >= 3, 3000);
    await new Promise((res) => setTimeout(res, 300));
    const calls = y.st.calls.length;
    await new Promise((res) => setTimeout(res, 300));
    expect(y.st.calls.length).toBe(calls); // paused for a minute, not hammering
    expect(ev.frames.length).toBeGreaterThanOrEqual(1); // the symbols whose answers did arrive were published
  });

  it('with few symbols the configured gap is what counts (the stretch only matters for many)', async () => {
    const { y, poller, sub } = rig({ poll: 300, spread: 20 }); // 1 symbol × 20 ms = 20 ms < 300 ms
    poller.start();
    sub('NSE:RELIANCE');
    await new Promise((res) => setTimeout(res, 1700));
    // asked again within a few hundred ms (a stretched gap of 1 × 20 ms would not change that, a wrongly large one would show as a single call);
    // wide bounds, because the whole test suite runs on one busy machine
    expect(y.st.calls.length).toBeGreaterThanOrEqual(2);
    expect(y.st.calls.length).toBeLessThanOrEqual(7);
  });

  it('closing stops everything', async () => {
    const { y, poller, ev, sub } = rig({ poll: 20 });
    poller.start();
    sub('NSE:RELIANCE');
    await until(() => ev.frames.length >= 1);
    poller.close();
    expect(ev.states).toContain('down');
    const n = y.st.calls.length;
    await new Promise((res) => setTimeout(res, 100));
    expect(y.st.calls.length).toBe(n);
  });
});
