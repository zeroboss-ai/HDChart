import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BarUpdate, Candle, FeedStatus, HistoryRequest, Interval, MarketProvider, Quote, SymbolInfo } from '../types';
import { DataHub, type SeriesEvent } from './hub';
import { SimProvider } from './sim';
import { HubClient, IndiaProvider, computeIndiaStatus, fmtAge } from './india';
import { ConnectError } from './connect';

const SYM: SymbolInfo = {
  id: 'TEST:X', provider: 'sim', ticker: 'X', name: 'X', exchange: 'T', kind: 'sim', currency: 'USD', tickSize: 0.01, precision: 2,
  session: 'sim24x7', tz: 'UTC', hasTrades: false, hasDepth: false,
};
const c = (t: number, o: number, h: number, l: number, cl: number, v = 10): Candle => ({ t, o, h, l, c: cl, v });

class FakeProvider implements MarketProvider {
  readonly id = 'sim' as const;
  exactBars: boolean;
  hist: Candle[] = [];
  histCalls: HistoryRequest[] = [];
  cb: ((u: BarUpdate) => void) | null = null;
  statusCb: ((s: FeedStatus) => void) | null = null;
  constructor(exact: boolean) {
    this.exactBars = exact;
  }
  async search() { return []; }
  async resolve() { return null; }
  async history(_s: SymbolInfo, _i: Interval, req: HistoryRequest): Promise<Candle[]> {
    this.histCalls.push(req);
    let h = this.hist;
    if (req.before !== undefined) h = h.filter((x) => x.t < req.before!);
    return h.slice(-req.limit).map((x) => ({ ...x }));
  }
  subscribeBars(_s: SymbolInfo, _i: Interval, cb: (u: BarUpdate) => void) { this.cb = cb; return () => { this.cb = null; }; }
  subscribeQuote(_s: SymbolInfo, _cb: (q: Quote) => void) { return () => {}; }
  onStatus(cb: (s: FeedStatus) => void) { this.statusCb = cb; cb({ state: 'live', detail: '', lastTickAt: 0 }); return () => { this.statusCb = null; }; }
  status(): FeedStatus { return { state: 'live', detail: '', lastTickAt: 0 }; }
}

describe('DataHub / ManagedSeries', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('loads history, shares one series between consumers, ref-counts and disposes after a grace period', async () => {
    const p = new FakeProvider(true);
    p.hist = [c(60, 1, 2, 1, 2), c(120, 2, 3, 2, 3)];
    const hub = new DataHub(() => p);
    const a = hub.acquire(SYM, '1m');
    const b = hub.acquire(SYM, '1m');
    expect(a).toBe(b);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.candles.map((x) => x.t)).toEqual([60, 120]);
    expect(p.histCalls.length).toBe(1);
    hub.release(a);
    hub.release(b);
    expect(hub.activeSeriesCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(hub.activeSeriesCount()).toBe(0);
    expect(p.cb).toBeNull();
  });

  it('applies exact bars (replace) and opens new bars', async () => {
    const p = new FakeProvider(true);
    p.hist = [c(60, 1, 2, 1, 2, 5)];
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    const events: SeriesEvent[] = [];
    await vi.advanceTimersByTimeAsync(0);
    s.on((e) => events.push(e));
    p.cb!({ candle: c(60, 1, 4, 0.5, 3, 9), isNew: false });
    expect(s.candles[0]).toMatchObject({ h: 4, l: 0.5, c: 3, v: 9 });
    p.cb!({ candle: c(120, 3, 3, 3, 3, 1), isNew: true });
    expect(s.candles.length).toBe(2);
    expect(events.map((e) => e.type)).toEqual(['bar', 'bar']);
    expect((events[1] as { isNew: boolean }).isNew).toBe(true);
  });

  it('merges PARTIAL tick-built bars into a history bar: keeps the historical open, widens h/l, adds volume', async () => {
    const p = new FakeProvider(false);
    p.hist = [c(60, 10, 12, 9, 11, 100)];
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    await vi.advanceTimersByTimeAsync(0);
    p.cb!({ candle: c(60, 11.5, 11.5, 11.5, 11.5, 4), isNew: true, partial: true });
    expect(s.candles[0]).toMatchObject({ o: 10, h: 12, l: 9, c: 11.5, v: 104 });
    p.cb!({ candle: c(60, 11.5, 13, 11, 12.5, 10), isNew: false, partial: true });
    expect(s.candles[0]).toMatchObject({ o: 10, h: 13, l: 9, c: 12.5, v: 110 });
  });

  it('buffers updates that arrive while history is loading and applies them afterwards', async () => {
    const p = new FakeProvider(true);
    p.hist = [c(60, 1, 2, 1, 2)];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const orig = p.history.bind(p);
    p.history = async (...a) => { await gate; return orig(...a); };
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    p.cb!({ candle: c(120, 2, 2.5, 2, 2.2), isNew: true }); // arrives before history
    expect(s.candles.length).toBe(0);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.candles.map((x) => x.t)).toEqual([60, 120]);
  });

  it('reconciles closed bars with REST after a new bar opens (tick-built providers)', async () => {
    const p = new FakeProvider(false);
    p.hist = [c(60, 10, 11, 9, 10.5, 50)];
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    await vi.advanceTimersByTimeAsync(0);
    p.cb!({ candle: c(60, 10.5, 10.9, 10.4, 10.9, 3), isNew: false, partial: true });
    p.cb!({ candle: c(120, 11, 11, 11, 11, 1), isNew: true, partial: true });
    const events: SeriesEvent[] = [];
    s.on((e) => events.push(e));
    // REST now has the authoritative closed bar 60 (higher high than we saw) and the forming bar 120
    p.hist = [c(60, 10, 11.4, 9, 10.9, 61), c(120, 11, 11, 11, 11, 2)];
    await vi.advanceTimersByTimeAsync(4100);
    expect(s.candles[0]).toMatchObject({ h: 11.4, v: 61 });
    expect(events.some((e) => e.type === 'patch')).toBe(true);
  });

  it('loadMore prepends older bars and marks history exhausted when none come back', async () => {
    const p = new FakeProvider(true);
    p.hist = [c(60, 1, 1, 1, 1), c(120, 1, 1, 1, 1), c(180, 1, 1, 1, 1)];
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    await vi.advanceTimersByTimeAsync(0);
    s.candles = s.candles.slice(1); // pretend only the newest two are loaded
    const n = await s.loadMore(10);
    expect(n).toBe(1);
    expect(s.candles.map((x) => x.t)).toEqual([60, 120, 180]);
    expect(await s.loadMore(10)).toBe(0);
    expect(s.exhausted).toBe(true);
  });

  describe('a slow feed paints the newest bars first (provider.firstBars)', () => {
    const many = (n: number): Candle[] => Array.from({ length: n }, (_, i) => c(60 * (i + 1), 1, 2, 1, 1.5));
    const slow = (hist: Candle[], firstBars = 400): FakeProvider => {
      const p = new FakeProvider(false) as FakeProvider & { firstBars?: number };
      p.hist = hist;
      p.firstBars = firstBars;
      return p;
    };

    it('asks for the first few hundred bars, draws them, then tops up with the older ones behind the picture', async () => {
      const p = slow(many(1500));
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      const events: SeriesEvent[] = [];
      s.on((e) => events.push(e));
      await vi.advanceTimersByTimeAsync(0);
      expect(p.histCalls).toEqual([{ limit: 400 }]);
      expect(s.candles.length).toBe(400);
      expect(s.loading.value).toBe(false); // the chart is shown now
      expect(events.map((e) => e.type)).toEqual(['reset']);
      await vi.advanceTimersByTimeAsync(300);
      expect(p.histCalls[1]).toMatchObject({ limit: 1100, before: s.candles[1100].t }); // everything older than what is drawn
      expect(s.candles.length).toBe(1500);
      expect(s.candles.map((x) => x.t)).toEqual(many(1500).map((x) => x.t)); // ascending, no gap, no duplicate at the seam
      expect(events.map((e) => e.type)).toEqual(['reset', 'prepend']);
      expect((events[1] as { count: number }).count).toBe(1100);
    });

    it('does not top up when the feed gave fewer bars than asked for (there is nothing older)', async () => {
      const p = slow(many(120));
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      await vi.advanceTimersByTimeAsync(1000);
      expect(p.histCalls.length).toBe(1);
      expect(s.candles.length).toBe(120);
    });

    it('a failed top-up is silent: the chart keeps working and no error is shown', async () => {
      const p = slow(many(1500));
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      await vi.advanceTimersByTimeAsync(0);
      const ok = p.history.bind(p);
      p.history = async (...a) => {
        if (a[2].before !== undefined) throw new Error('boom');
        return ok(...a);
      };
      await vi.advanceTimersByTimeAsync(300);
      expect(s.error.value).toBeNull();
      expect(s.candles.length).toBe(400);
      expect(s.exhausted).toBe(false); // and scrolling left can still try again
    });

    it('a failed scroll-left load still IS shown (only the background top-up is quiet)', async () => {
      const p = slow(many(1500));
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      await vi.advanceTimersByTimeAsync(300);
      p.history = async () => { throw new Error('offline'); };
      await s.loadMore(100);
      expect(s.error.value).toBe('offline');
    });

    it('disposing before the top-up cancels it', async () => {
      const p = slow(many(1500));
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      await vi.advanceTimersByTimeAsync(0);
      s.dispose();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(p.histCalls.length).toBe(1);
      expect(s.candles.length).toBe(400);
    });

    it('a chart that is only closed for a moment (inside the grace period) still gets its top-up', async () => {
      const p = slow(many(1500));
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      await vi.advanceTimersByTimeAsync(0);
      hub.release(s);
      await vi.advanceTimersByTimeAsync(500);
      expect(s.candles.length).toBe(1500);
    });

    it('a provider without firstBars loads everything at once, as before', async () => {
      const p = new FakeProvider(false);
      p.hist = many(1500);
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      await vi.advanceTimersByTimeAsync(1000);
      expect(p.histCalls).toEqual([{ limit: 1500 }]);
      expect(s.candles.length).toBe(1500);
    });

    it('live updates that arrive during the first load are still applied, and not lost by the top-up', async () => {
      const p = slow(many(1500));
      const hub = new DataHub(() => p);
      const s = hub.acquire(SYM, '1m');
      await vi.advanceTimersByTimeAsync(0);
      p.cb!({ candle: c(60 * 1501, 1, 2, 1, 1.7), isNew: true, partial: true });
      await vi.advanceTimersByTimeAsync(300);
      expect(s.candles.length).toBe(1501);
      expect(s.candles[s.candles.length - 1].t).toBe(60 * 1501);
    });
  });

  it('loads history again once the feed becomes usable after a failure (signed in from "login", or back from "offline")', async () => {
    const p = new FakeProvider(true);
    p.hist = [c(60, 1, 2, 1, 2), c(120, 2, 3, 2, 3)];
    let allow = false;
    const orig = p.history.bind(p);
    p.history = async (...a) => {
      if (!allow) throw new Error('Connect a broker account first.');
      return orig(...a);
    };
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    await vi.advanceTimersByTimeAsync(0);
    p.statusCb!({ state: 'login', detail: '', lastTickAt: 0 });
    expect(s.error.value).toMatch(/Connect a broker/);
    expect(s.candles.length).toBe(0);
    // still not signed in: repeated updates do not retry
    allow = true;
    p.statusCb!({ state: 'login', detail: '', lastTickAt: 0 });
    await vi.advanceTimersByTimeAsync(10);
    expect(p.histCalls.length).toBe(0);
    // signed in, market closed → the history appears without a reload by the user
    p.statusCb!({ state: 'closed', detail: '', lastTickAt: 0 });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.error.value).toBeNull();
    expect(s.candles.map((x) => x.t)).toEqual([60, 120]);
    // later status updates do not reload again
    const n = p.histCalls.length;
    p.statusCb!({ state: 'closed', detail: '', lastTickAt: 0 });
    await vi.advanceTimersByTimeAsync(10);
    expect(p.histCalls.length).toBe(n);
  });

  it('does not keep retrying a feed that is usable but refuses history', async () => {
    const p = new FakeProvider(true);
    let calls = 0;
    p.history = async () => {
      calls++;
      throw new Error('broker says no');
    };
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 5; i++) p.statusCb!({ state: 'live', detail: '', lastTickAt: i });
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toBe(1);
    expect(s.error.value).toMatch(/broker says no/);
  });

  it('repairs missed bars after the provider reports it was offline and is live again', async () => {
    const p = new FakeProvider(true);
    p.hist = [c(60, 1, 2, 1, 2)];
    const hub = new DataHub(() => p);
    const s = hub.acquire(SYM, '1m');
    await vi.advanceTimersByTimeAsync(0);
    p.statusCb!({ state: 'offline', detail: '', lastTickAt: 0 });
    p.hist = [c(60, 1, 2, 1, 2), c(120, 2, 3, 2, 3), c(180, 3, 4, 3, 4)];
    p.statusCb!({ state: 'live', detail: '', lastTickAt: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.candles.map((x) => x.t)).toEqual([60, 120, 180]);
  });
});

describe('SimProvider', () => {
  it('produces consistent, ascending, sane history for every interval and labels itself simulated', async () => {
    const sim = new SimProvider();
    const sym = (await sim.resolve('SIM:DEMO'))!;
    expect(sim.status().state).toBe('simulated');
    for (const iv of ['1m', '5m', '1h', '4h', '1d', '1w'] as const) {
      const h = await sim.history(sym, iv, { limit: 300 });
      expect(h.length).toBeGreaterThan(5);
      for (let i = 0; i < h.length; i++) {
        const x = h[i];
        expect(x.h).toBeGreaterThanOrEqual(Math.max(x.o, x.c));
        expect(x.l).toBeLessThanOrEqual(Math.min(x.o, x.c));
        if (i) expect(h[i].t).toBeGreaterThan(h[i - 1].t);
      }
    }
  });
  it('is deterministic for the same minute range and supports paging back', async () => {
    const sim = new SimProvider();
    const sym = (await sim.resolve('SIM:VOLATILE'))!;
    const a = await sim.history(sym, '5m', { limit: 100 });
    const older = await sim.history(sym, '5m', { before: a[0].t, limit: 100 });
    expect(older.length).toBe(100);
    expect(older[older.length - 1].t).toBeLessThan(a[0].t);
    const again = await new SimProvider().history(sym, '5m', { before: a[0].t, limit: 100 });
    expect(again).toEqual(older);
  });
});

describe('computeIndiaStatus', () => {
  const base = { socket: 'open' as const, now: Date.UTC(2024, 0, 15, 5, 0, 0), lastTickAt: 0, subs: 1, session24: 'nse' as const, sessionError: false };
  const sess = (feed: 'ready' | 'login_required' | 'unlock_required' | 'error' | 'not_configured', extra = {}) => ({
    mode: 'owner' as const, feed, needsCode: false, marketOpen: true, serverTime: 0, ...extra,
  });
  it('maps session problems to honest states', () => {
    expect(computeIndiaStatus({ ...base, session: null, sessionError: true }).state).toBe('offline');
    expect(computeIndiaStatus({ ...base, session: sess('not_configured') }).state).toBe('offline');
    expect(computeIndiaStatus({ ...base, session: sess('unlock_required') }).state).toBe('login');
    expect(computeIndiaStatus({ ...base, session: sess('login_required') }).state).toBe('login');
    expect(computeIndiaStatus({ ...base, session: sess('ready', { mock: true }) }).state).toBe('simulated');
  });
  it('is live only with a fresh tick during market hours; degrades with age; closed outside hours', () => {
    const s = sess('ready');
    const open = base.now; // 10:30 IST Monday
    expect(computeIndiaStatus({ ...base, session: s, lastTickAt: open - 2000 }).state).toBe('live');
    expect(computeIndiaStatus({ ...base, session: s, lastTickAt: open - 30000 }).state).toBe('delayed');
    expect(computeIndiaStatus({ ...base, session: s, lastTickAt: open - 120000 }).state).toBe('stale');
    expect(computeIndiaStatus({ ...base, session: s, lastTickAt: 0 }).state).toBe('connecting');
    const night = Date.UTC(2024, 0, 15, 14, 0, 0); // 19:30 IST
    expect(computeIndiaStatus({ ...base, now: night, session: s, lastTickAt: night - 1000 }).state).toBe('closed');
    expect(computeIndiaStatus({ ...base, session: s, socket: 'closed' }).state).toBe('offline');
  });
});

describe('computeIndiaStatus with your own broker', () => {
  const base = { socket: 'open' as const, now: Date.UTC(2024, 0, 15, 5, 0, 0), lastTickAt: 0, subs: 1, session24: 'nse' as const, sessionError: false };
  const sess = (extra = {}) => ({ mode: 'none' as const, feed: 'ready' as const, needsCode: false, marketOpen: true, serverTime: 0, personalLogin: true, ...extra });
  it('names the connected broker, and says so when prices are polled (near-live) rather than streamed', () => {
    const t = base.now - 1000;
    const streamed = computeIndiaStatus({ ...base, lastTickAt: t, session: sess({ connected: { broker: 'upstox', name: 'Upstox', label: 'x', feed: 'stream' } }) });
    expect(streamed.state).toBe('live');
    expect(streamed.detail).toContain('Upstox');
    expect(streamed.detail).not.toMatch(/polled/);
    const polled = computeIndiaStatus({ ...base, lastTickAt: t, session: sess({ connected: { broker: 'groww', name: 'Groww', label: 'x', feed: 'polled' } }) });
    expect(polled.state).toBe('live');
    expect(polled.detail).toContain('Groww');
    expect(polled.detail).toMatch(/near-live/);
  });
  it('asks the visitor to connect a broker (not "Angel One") when the hub lets people bring their own', () => {
    const r = computeIndiaStatus({ ...base, session: sess({ feed: 'login_required' }) });
    expect(r.state).toBe('login');
    expect(r.detail).toMatch(/broker/i);
    expect(r.detail).not.toMatch(/Angel/);
  });
});

describe('computeIndiaStatus on the free delayed feed', () => {
  const MIN = 60_000;
  const base = { socket: 'open' as const, now: Date.UTC(2024, 0, 15, 5, 0, 0), lastTickAt: 0, subs: 1, session24: 'nse' as const, sessionError: false }; // Mon 10:30 IST
  const pub = { id: 'yahoo' as const, name: 'Yahoo Finance', unofficial: true as const, note: 'x' };
  const sess = (extra = {}) => ({ mode: 'none' as const, feed: 'ready' as const, needsCode: false, marketOpen: true, serverTime: 0, personalLogin: true, public: pub, source: 'public' as const, live: 'login_required' as const, ...extra });

  it('says DELAYED with the measured age of the price — never LIVE, even for a fresh tick', () => {
    const r = computeIndiaStatus({ ...base, session: sess(), lastTickAt: base.now - 1000, lastTickTs: base.now - 15 * MIN });
    expect(r.state).toBe('delayed');
    expect(r.detail).toMatch(/Yahoo Finance \(unofficial\)/);
    expect(r.detail).toMatch(/15 min behind/);
    expect(r.detail).toMatch(/not live/);
    expect(r.detail).toMatch(/connect a broker for live prices/);
    // older price, same honesty
    expect(computeIndiaStatus({ ...base, session: sess(), lastTickAt: base.now - 1000, lastTickTs: base.now - 17 * MIN }).detail).toMatch(/17 min behind/);
  });

  it('turns stale when the newest price is far older than the normal delay, or when the hub says Yahoo stopped answering', () => {
    expect(computeIndiaStatus({ ...base, session: sess(), lastTickAt: base.now - 1000, lastTickTs: base.now - 40 * MIN }).state).toBe('stale');
    const down = computeIndiaStatus({ ...base, session: sess(), lastTickAt: base.now - 1000, lastTickTs: base.now - 15 * MIN, hubFeed: 'reconnecting' });
    expect(down.state).toBe('stale');
    expect(down.detail).toMatch(/not answering/);
    expect(computeIndiaStatus({ ...base, session: sess(), lastTickAt: 0 }).state).toBe('connecting');
  });

  it('keeps showing the market as open while the delayed prices catch up after the bell, and closed after that', () => {
    const t1545 = Date.UTC(2024, 0, 15, 10, 15, 0); // 15:45 IST
    expect(computeIndiaStatus({ ...base, now: t1545, session: sess(), lastTickAt: t1545 - 1000, lastTickTs: t1545 - 15 * MIN }).state).toBe('delayed');
    const t1700 = Date.UTC(2024, 0, 15, 11, 30, 0);
    const closed = computeIndiaStatus({ ...base, now: t1700, session: sess(), lastTickAt: t1700 - 1000, lastTickTs: t1700 - 80 * MIN });
    expect(closed.state).toBe('closed');
    expect(closed.detail).toMatch(/Yahoo Finance/);
    expect(computeIndiaStatus({ ...base, session: sess(), subs: 0 }).state).toBe('connecting');
  });

  it('suggests the access code (not a broker) when that is what unlocks live data', () => {
    const r = computeIndiaStatus({ ...base, session: sess({ live: 'unlock_required' }), lastTickAt: base.now, lastTickTs: base.now - 15 * MIN });
    expect(r.detail).toMatch(/access code/);
  });

  it('a connected broker is not described as the free feed, and the mock flag never applies to it', () => {
    const own = computeIndiaStatus({ ...base, lastTickAt: base.now - 1000, session: sess({ source: undefined, live: undefined, connected: { broker: 'groww', name: 'Groww', label: 'x' } }) });
    expect(own.state).toBe('live');
    expect(own.detail).not.toMatch(/Yahoo/);
  });

  describe('forex', () => {
    const fx = { ...base, group: 'fx' as const };
    const wed = Date.UTC(2024, 0, 17, 12, 0, 0);
    it('is DELAYED with seconds-level age, regardless of the Indian market hours or a connected broker', () => {
      const night = Date.UTC(2024, 0, 17, 20, 0, 0); // 01:30 IST Thursday — Indian market closed, forex trading
      const r = computeIndiaStatus({ ...fx, now: night, session: sess({ source: undefined, live: undefined, connected: { broker: 'groww', name: 'Groww', label: 'x' } }), lastTickAt: night - 500, lastTickTs: night - 8000 });
      expect(r.state).toBe('delayed');
      expect(r.detail).toMatch(/8 s behind/);
      expect(computeIndiaStatus({ ...fx, now: wed, session: sess(), lastTickAt: wed - 500, lastTickTs: wed - 20 * MIN }).state).toBe('stale');
    });
    it('is closed on the weekend, and offline when the server has the free feed switched off', () => {
      const sat = Date.UTC(2024, 0, 20, 12, 0, 0);
      expect(computeIndiaStatus({ ...fx, now: sat, session: sess(), lastTickAt: 0 }).state).toBe('closed');
      const off = computeIndiaStatus({ ...fx, now: wed, session: sess({ public: undefined, source: undefined }), lastTickAt: 0 });
      expect(off.state).toBe('offline');
      expect(off.detail).toMatch(/switched off/);
    });
    it('does not inherit the Indian feed\'s login state', () => {
      const r = computeIndiaStatus({ ...fx, now: wed, session: sess({ feed: 'login_required', source: undefined }), lastTickAt: wed - 100, lastTickTs: wed - 3000 });
      expect(r.state).toBe('delayed');
    });
  });

  it('fmtAge reads naturally', () => {
    expect(fmtAge(8000)).toBe('8 s');
    expect(fmtAge(15 * MIN)).toBe('15 min');
    expect(fmtAge(125 * MIN)).toBe('2 h 5 min');
    expect(fmtAge(-5)).toBe('0 s');
  });
});

describe('the forex view of the hub connection', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const make = () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.includes('/api/in/search')) {
        return json([
          { id: 'FX:EURUSD', ticker: 'EURUSD', name: 'Euro / US Dollar', exchange: 'FX', kind: 'forex', token: 'EURUSD=X', tickSize: 0.00001, lotSize: 1 },
          { id: 'NSE:RELIANCE', ticker: 'RELIANCE', name: 'RELIANCE', exchange: 'NSE', kind: 'stock', token: '2885', tickSize: 0.05, lotSize: 1 },
        ]);
      }
      return json({});
    }) as unknown as typeof fetch;
    const client = new HubClient({ fetchImpl, location: { protocol: 'http:', host: 'x.test' } });
    return { urls, client, india: new IndiaProvider({ client }), fx: new IndiaProvider({ client, variant: 'fx' }) };
  };

  it('asks only for its own kind and shows forex as a 24-hour UTC market quoted in the second currency', async () => {
    const { urls, india, fx } = make();
    const f = await fx.search('eur');
    expect(urls[0]).toContain('scope=fx');
    expect(f.map((x) => x.id)).toEqual(['FX:EURUSD']);
    expect(f[0]).toMatchObject({ provider: 'fx', kind: 'forex', exchange: 'FX', currency: 'USD', session: 'fx24x5', tz: 'UTC', hasDepth: false, hasTrades: false, precision: 5 });
    expect(f[0].tradesApprox).toBe(false); // no volume in forex: nothing to estimate from
    const i = await india.search('reli');
    expect(urls[1]).toContain('scope=in');
    expect(i.map((x) => x.id)).toEqual(['NSE:RELIANCE']);
    expect(i[0]).toMatchObject({ provider: 'india', currency: 'INR', session: 'nse' });
  });

  it('offers the depth heatmap only when a broker is the source — the free delayed feed has no order book', async () => {
    const { client, india } = make();
    client.session = { mode: 'none', feed: 'ready', needsCode: false, marketOpen: true, serverTime: 0, personalLogin: true, source: 'public', live: 'login_required' } as never;
    expect((await india.search('reli'))[0].hasDepth).toBe(false); // free feed
    client.session = { mode: 'none', feed: 'ready', needsCode: false, marketOpen: true, serverTime: 0, personalLogin: true } as never;
    expect((await india.search('reli'))[0].hasDepth).toBe(true); // a broker's feed (NSE cash stock)
    client.session = { mode: 'none', feed: 'ready', needsCode: false, marketOpen: true, serverTime: 0, personalLogin: true, source: 'public' } as never;
    expect((await india.resolve('NSE:RELIANCE'))?.hasDepth).toBe(false); // …and back again after Disconnect
  });

  it('has its own status, separate from the Indian one', () => {
    const { india, fx } = make();
    expect(india.id).toBe('india');
    expect(fx.id).toBe('fx');
    expect(fx.status().detail).toMatch(/Forex/);
  });
});

describe('HubClient: brokers / connect / disconnect', () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const session = { mode: 'none', feed: 'login_required', needsCode: false, marketOpen: true, serverTime: 0, personalLogin: true };
  function make(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }) as unknown as typeof fetch;
    const client = new HubClient({ fetchImpl, location: { protocol: 'http:', host: 'x.test' } });
    return { client, calls };
  }

  it('POSTs the fields as JSON, then refreshes the session; returns the secret-free info', async () => {
    const { client, calls } = make((url) => {
      if (url.endsWith('/api/in/connect')) return json(200, { connected: { broker: 'groww', name: 'Groww', label: 'Groww · API key', feed: 'polled' } });
      if (url.endsWith('/api/in/session')) return json(200, { ...session, feed: 'ready', connected: { broker: 'groww', name: 'Groww', label: 'x' } });
      return json(404, {});
    });
    const c = await client.connect('groww', { apiKey: 'k', totp: '123456' });
    expect(c.name).toBe('Groww');
    const post = calls[0];
    expect(post.url).toBe('/api/in/connect');
    expect(post.init?.method).toBe('POST');
    expect(JSON.parse(String(post.init?.body))).toEqual({ broker: 'groww', fields: { apiKey: 'k', totp: '123456' } });
    expect(calls.some((x) => x.url.endsWith('/api/in/session'))).toBe(true);
    expect(client.session?.connected?.broker).toBe('groww');
  });

  it('turns the hub\'s refusal into a ConnectError with its own words and code', async () => {
    const { client } = make(() => json(401, { error: 'login_rejected', message: 'Kotak did not accept these details.' }));
    const err = await client.connect('kotak', {}).catch((e) => e);
    expect(err).toBeInstanceOf(ConnectError);
    expect(err.rejected).toBe(true);
    expect(err.message).toBe('Kotak did not accept these details.');
    expect(err.status).toBe(401);
  });

  it('reports an unreachable server as a retryable network error, and a non-JSON failure sensibly', async () => {
    const down = new HubClient({ fetchImpl: (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch, location: { protocol: 'http:', host: 'x.test' } });
    const e1 = await down.connect('kotak', {}).catch((e) => e);
    expect(e1).toBeInstanceOf(ConnectError);
    expect(e1.retryable).toBe(true);
    const { client } = make(() => new Response('<html>bad gateway</html>', { status: 502 }));
    const e2 = await client.connect('kotak', {}).catch((e) => e);
    expect(e2).toBeInstanceOf(ConnectError);
    expect(e2.status).toBe(502);
    expect(e2.message).toMatch(/502/);
  });

  it('disconnect POSTs and refreshes; brokers() reads the list', async () => {
    const { client, calls } = make((url) => {
      if (url.endsWith('/api/in/brokers')) return json(200, { enabled: true, brokers: [] });
      if (url.endsWith('/api/in/session')) return json(200, session);
      return new Response(null, { status: 204 });
    });
    expect(await client.brokers()).toEqual({ enabled: true, brokers: [] });
    await client.disconnect();
    expect(calls.some((c) => c.url.endsWith('/api/in/disconnect') && c.init?.method === 'POST')).toBe(true);
    expect(client.session?.connected).toBeUndefined();
  });
});

describe('the US and world views of the hub connection', () => {
  const sessionOf = (extra = {}) => ({ mode: 'none' as const, feed: 'login_required' as const, needsCode: false, marketOpen: false, serverTime: 0, personalLogin: true, public: { id: 'yahoo' as const, name: 'Yahoo Finance', unofficial: true as const, note: '' }, ...extra });
  const make = () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const client = new HubClient({ fetchImpl, location: { protocol: 'http:', host: 'x.test' } });
    return { urls, client, us: new IndiaProvider({ client, variant: 'us' }), world: new IndiaProvider({ client, variant: 'world' }) };
  };

  it('searches the built-in list in the browser — no request to the server — and shows each market in its own currency, hours and time zone', async () => {
    const { urls, us, world } = make();
    const a = await us.search('apple');
    expect(a[0]).toMatchObject({ id: 'US:AAPL', provider: 'us', exchange: 'US', kind: 'stock', currency: 'USD', session: 'us', tz: 'America/New_York', hasDepth: false, tradesApprox: true });
    const spx = await us.search('S&P 500');
    expect(spx[0]).toMatchObject({ id: 'US:SPX', kind: 'index', tradesApprox: false }); // an index has no volume to estimate from
    const toyota = (await world.search('toyota')).find((x) => x.id === 'TSE:7203');
    expect(toyota).toMatchObject({ provider: 'world', exchange: 'TSE', currency: 'JPY', session: 'tse', tz: 'Asia/Tokyo' });
    const vod = (await world.search('VOD')).find((x) => x.exchange === 'LSE');
    expect(vod).toMatchObject({ provider: 'world', tz: 'Europe/London' });
    expect(urls).toEqual([]); // nothing was asked of the hub
    // the two views never offer each other's symbols
    expect((await us.search('toyota')).every((x) => x.provider === 'us')).toBe(true);
    expect((await world.search('apple')).every((x) => x.provider === 'world')).toBe(true);
  });

  it('opens a ticker typed in by hand, marked as such, and refuses nonsense', async () => {
    const { us, world } = make();
    const r = await us.resolve('US:ZZZQ');
    expect(r).toMatchObject({ id: 'US:ZZZQ', provider: 'us', name: 'ZZZQ · typed in', meta: { custom: 1 } });
    expect(await us.resolve('US:not a ticker')).toBeNull();
    expect(await us.resolve('TSE:7203')).toBeNull(); // a Tokyo id is the world view's
    expect((await world.resolve('TSE:7203'))?.name).toMatch(/Toyota/);
    expect((await world.resolve('hkex:700'))?.id).toBe('HKEX:0700'); // numbers are padded the way Hong Kong writes them
    expect(await world.resolve('NSE:RELIANCE')).toBeNull();
  });

  it('keeps each group’s ticks, subscription count and sessions apart', () => {
    const { client } = make();
    client.subscribeTicks('US:AAPL', () => {});
    client.subscribeTicks('LSE:VOD', () => {});
    client.subscribeTicks('TSE:7203', () => {});
    client.subscribeTicks('NSE:RELIANCE', () => {});
    client.subscribeTicks('FX:EURUSD', () => {});
    expect(client.subscriptionCountOf('us')).toBe(1);
    expect(client.subscriptionCountOf('world')).toBe(2);
    expect(client.subscriptionCountOf('in')).toBe(1);
    expect(client.subscriptionCountOf('fx')).toBe(1);
    expect(client.sessionsOf('world').sort()).toEqual(['lse', 'tse']);
    expect(client.sessionsOf('us')).toEqual(['us']);
    const on = (client as unknown as { onMessage(raw: string): void }).onMessage.bind(client);
    const ts = Date.now() - 15 * 60_000;
    on(JSON.stringify({ type: 'tick', sym: 'US:AAPL', ltp: 230, ts }));
    expect(client.ticks.us.ts).toBe(ts);
    expect(client.ticks.us.at).toBeGreaterThan(0);
    expect(client.ticks.world.at).toBe(0);
    expect(client.ticks.in.at).toBe(0);
    expect(client.ticks.fx.at).toBe(0);
    client.stop();
  });

  describe('feed status', () => {
    const NY_OPEN = Date.UTC(2026, 0, 15, 15, 0); // Thursday 10:00 New York (winter)
    const NY_NIGHT = Date.UTC(2026, 0, 16, 3, 0); // Thursday 22:00 New York
    const base = { socket: 'open' as const, subs: 1, session24: 'nse' as const, sessionError: false };
    it('US: DELAYED while the New York market is open, with the measured age — never LIVE and never the Indian login state', () => {
      const r = computeIndiaStatus({ ...base, group: 'us', sessions: ['us'], now: NY_OPEN, session: sessionOf(), lastTickAt: NY_OPEN - 1000, lastTickTs: NY_OPEN - 15 * 60_000 });
      expect(r.state).toBe('delayed');
      expect(r.detail).toMatch(/15 min behind/);
      expect(r.detail).not.toMatch(/Connect|broker/i);
      expect(computeIndiaStatus({ ...base, group: 'us', sessions: ['us'], now: NY_OPEN, session: sessionOf(), lastTickAt: NY_OPEN - 1000, lastTickTs: NY_OPEN - 40 * 60_000 }).state).toBe('stale');
    });
    it('US: CLOSED outside New York hours and at the weekend, whatever the Indian clock says', () => {
      const r = computeIndiaStatus({ ...base, group: 'us', sessions: ['us'], now: NY_NIGHT, session: sessionOf(), lastTickAt: 0 });
      expect(r.state).toBe('closed');
      expect(r.detail).toMatch(/US market closed/);
      expect(computeIndiaStatus({ ...base, group: 'us', sessions: ['us'], now: Date.UTC(2026, 0, 17, 15, 0), session: sessionOf(), lastTickAt: 0 }).state).toBe('closed'); // Saturday
    });
    it('US: a delayed price still arrives for ~15 minutes after the bell, so the badge is not CLOSED yet', () => {
      const t = Date.UTC(2026, 0, 15, 21, 10); // 16:10 New York
      expect(computeIndiaStatus({ ...base, group: 'us', sessions: ['us'], now: t, session: sessionOf(), lastTickAt: t - 500, lastTickTs: t - 12 * 60_000 }).state).toBe('delayed');
      expect(computeIndiaStatus({ ...base, group: 'us', sessions: ['us'], now: Date.UTC(2026, 0, 15, 21, 30), session: sessionOf(), lastTickAt: 0 }).state).toBe('closed');
    });
    it('World: open while ANY subscribed exchange is open; says which one when only one is subscribed', () => {
      const tokyoMorning = Date.UTC(2026, 0, 15, 1, 0); // 10:00 Tokyo, 01:00 London
      const open = computeIndiaStatus({ ...base, group: 'world', sessions: ['tse', 'lse'], now: tokyoMorning, session: sessionOf(), lastTickAt: tokyoMorning - 500, lastTickTs: tokyoMorning - 20 * 60_000 });
      expect(open.state).toBe('delayed');
      const lseOnly = computeIndiaStatus({ ...base, group: 'world', sessions: ['lse'], now: tokyoMorning, session: sessionOf(), lastTickAt: 0 });
      expect(lseOnly.state).toBe('closed');
      expect(lseOnly.detail).toMatch(/London market closed/);
      const none = computeIndiaStatus({ ...base, group: 'world', sessions: ['lse', 'tse'], now: Date.UTC(2026, 0, 15, 12, 0) + 8 * 3600_000, session: sessionOf(), lastTickAt: 0 });
      expect(none.state).toBe('closed');
      expect(none.detail).toMatch(/Markets closed/);
    });
    it('World: a long lunch break is not called STALE (it is not modelled), but the hub’s own “not answering” still shows', () => {
      const t = Date.UTC(2026, 0, 15, 3, 45); // 12:45 Tokyo — lunch
      expect(computeIndiaStatus({ ...base, group: 'world', sessions: ['tse'], now: t, session: sessionOf(), lastTickAt: t - 500, lastTickTs: t - 75 * 60_000 }).state).toBe('delayed');
      expect(computeIndiaStatus({ ...base, group: 'world', sessions: ['tse'], now: t, session: sessionOf(), lastTickAt: t - 500, lastTickTs: t - 75 * 60_000, hubFeed: 'down' }).state).toBe('stale');
    });
    it('is OFFLINE with a clear reason when the server has the free feed switched off, and idle with nothing subscribed', () => {
      const off = computeIndiaStatus({ ...base, group: 'us', sessions: ['us'], now: NY_OPEN, session: sessionOf({ public: undefined }), lastTickAt: 0 });
      expect(off.state).toBe('offline');
      expect(off.detail).toMatch(/US markets come from the free delayed feed.*switched off/);
      const idle = computeIndiaStatus({ ...base, group: 'world', subs: 0, sessions: [], now: NY_OPEN, session: sessionOf(), lastTickAt: 0 });
      expect(idle.state).toBe('connecting');
      expect(idle.detail).toMatch(/idle/);
    });
    it('each symbol has its own state: Tokyo CLOSED while London is DELAYED, from the same connection', async () => {
      const { client, world } = make();
      client.session = sessionOf() as never;
      (client as unknown as { socket: { state: string } }).socket = { state: 'open', start() {}, send() {}, close() {} } as never;
      client.subscribeTicks('TSE:7203', () => {});
      client.subscribeTicks('LSE:VOD', () => {});
      const toyota = (await world.resolve('TSE:7203'))!;
      const vod = (await world.resolve('LSE:VOD'))!;
      // Wednesday 15:30 UTC: London trades, Tokyo has been shut for hours
      const real = Date.now;
      const at = Date.UTC(2026, 10, 25, 15, 30);
      Date.now = () => at;
      try {
        const on = (client as unknown as { onMessage(raw: string): void }).onMessage.bind(client);
        on(JSON.stringify({ type: 'tick', sym: 'LSE:VOD', ltp: 70, ts: at - 15 * 60_000 }));
        on(JSON.stringify({ type: 'tick', sym: 'TSE:7203', ltp: 2800, ts: at - 9 * 3600_000 }));
        expect(world.statusFor(vod)).toMatchObject({ state: 'delayed' });
        const t = world.statusFor(toyota);
        expect(t.state).toBe('closed');
        expect(t.detail).toMatch(/Tokyo market closed/);
        // the aggregate (what the data hub watches) is open because London is
        expect(world.status().state).not.toBe('closed');
        // a symbol nobody is subscribed to is idle, not "delayed"
        expect(world.statusFor((await world.resolve('XETRA:SAP'))!).state).toBe('connecting'); // Frankfurt is open, but this one is not being watched
      } finally {
        Date.now = real;
        client.stop();
      }
    });
    it('the providers have their own labels and ids', () => {
      const { us, world } = make();
      expect([us.id, world.id]).toEqual(['us', 'world']);
      expect(us.status().detail).toMatch(/US markets/);
      expect(world.status().detail).toMatch(/World markets/);
    });
  });
});
