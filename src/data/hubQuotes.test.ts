import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketProvider, Quote, SymbolInfo } from '../types';
import { DataHub, QUOTE_LINGER_MS } from './hub';
import { makeQuoteCache } from './quoteCache';

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0);
const sym = (id: string, provider: SymbolInfo['provider'] = 'india', precision = 2): SymbolInfo => ({
  id, provider, ticker: id.split(':')[1], name: id, exchange: 'NSE', kind: 'stock', currency: 'INR', tickSize: 0.05, precision,
  session: 'nse', tz: 'Asia/Kolkata', hasTrades: false, hasDepth: false,
});
const quote = (id: string, last: number): Quote => ({ sym: id, last, ts: NOW - 1000, rx: NOW, prevClose: last - 5 });

/** a provider that remembers who is subscribed, so a test can push prices and see feeds being closed */
function fakeProvider() {
  const subs = new Map<string, Set<(q: Quote) => void>>();
  let opened = 0;
  let closed = 0;
  const p = {
    id: 'india',
    subscribeQuote(s: SymbolInfo, cb: (q: Quote) => void) {
      opened++;
      let set = subs.get(s.id);
      if (!set) subs.set(s.id, (set = new Set()));
      set.add(cb);
      return () => { closed++; set!.delete(cb); };
    },
  } as unknown as MarketProvider;
  return {
    p,
    push: (id: string, last: number) => subs.get(id)?.forEach((cb) => cb(quote(id, last))),
    listening: (id: string) => subs.get(id)?.size ?? 0,
    get opened() { return opened; },
    get closed() { return closed; },
  };
}

describe('DataHub price feeds kept for the watchlist', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps a symbol\'s feed (and its last price) running for a while after the last watcher leaves', () => {
    const f = fakeProvider();
    const hub = new DataHub(() => f.p, { quoteCache: null });
    const s = sym('NSE:TCS');
    const a = hub.watchQuote(s);
    f.push('NSE:TCS', 4100);
    expect(a.quote.value?.last).toBe(4100);
    a.release();
    expect(f.closed).toBe(0); // still listening
    f.push('NSE:TCS', 4101); // …and still hearing prices while nobody looks
    vi.advanceTimersByTime(QUOTE_LINGER_MS - 1000);
    expect(f.closed).toBe(0);
    // the watchlist comes back: the SAME feed, with the newest price already in it
    const b = hub.watchQuote(s);
    expect(f.opened).toBe(1);
    expect(b.quote.value?.last).toBe(4101);
    vi.advanceTimersByTime(QUOTE_LINGER_MS * 2);
    expect(f.closed).toBe(0); // a watcher is back: the old countdown must not close it
    b.release();
    vi.advanceTimersByTime(QUOTE_LINGER_MS + 1);
    expect(f.closed).toBe(1);
    expect(f.listening('NSE:TCS')).toBe(0);
  });

  it('closes the feed after the linger time, and a later watcher starts a fresh one', () => {
    const f = fakeProvider();
    const hub = new DataHub(() => f.p, { quoteCache: null });
    const s = sym('NSE:INFY');
    hub.watchQuote(s).release();
    vi.advanceTimersByTime(QUOTE_LINGER_MS + 1);
    expect(f.closed).toBe(1);
    const again = hub.watchQuote(s);
    expect(f.opened).toBe(2);
    expect(again.quote.value).toBeUndefined();
  });

  it('with two watchers the feed stays until both left, and releasing twice counts once', () => {
    const f = fakeProvider();
    const hub = new DataHub(() => f.p, { quoteCache: null, quoteLingerMs: 100 });
    const s = sym('NSE:SBIN');
    const a = hub.watchQuote(s);
    const b = hub.watchQuote(s);
    a.release();
    a.release(); // a second release of the same handle must not steal b's place
    vi.advanceTimersByTime(500);
    expect(f.closed).toBe(0);
    b.release();
    vi.advanceTimersByTime(99);
    expect(f.closed).toBe(0);
    vi.advanceTimersByTime(2);
    expect(f.closed).toBe(1);
  });

  it('a zero linger closes at once (the old behaviour)', () => {
    const f = fakeProvider();
    const hub = new DataHub(() => f.p, { quoteCache: null, quoteLingerMs: 0 });
    hub.watchQuote(sym('NSE:TCS')).release();
    expect(f.closed).toBe(1);
  });

  it('lastQuote: a live price while a feed runs, a saved one otherwise, nothing for an unknown symbol', () => {
    const f = fakeProvider();
    const cache = makeQuoteCache(undefined, () => NOW);
    cache.put(quote('NSE:TCS', 4000), 2);
    const hub = new DataHub(() => f.p, { quoteCache: cache, quoteLingerMs: 50 });
    const saved = hub.lastQuote('NSE:TCS');
    expect(saved?.fresh).toBe(false);
    expect(saved?.quote.last).toBe(4000);
    expect(saved?.precision).toBe(2);
    expect(hub.lastQuote('NSE:NOPE')).toBeUndefined();
    const h = hub.watchQuote(sym('NSE:TCS'));
    expect(hub.lastQuote('NSE:TCS')?.fresh).toBe(false); // feed running but no price yet: the saved one still fills the gap
    f.push('NSE:TCS', 4123);
    const live = hub.lastQuote('NSE:TCS');
    expect(live?.fresh).toBe(true);
    expect(live?.quote.last).toBe(4123);
    h.release();
    expect(hub.lastQuote('NSE:TCS')?.quote.last).toBe(4123); // lingering: still the live one
  });

  it('remembers every price that arrives, with the symbol\'s precision — but never a simulated one', () => {
    const f = fakeProvider();
    const cache = makeQuoteCache(undefined, () => NOW);
    const hub = new DataHub(() => f.p, { quoteCache: cache });
    hub.watchQuote(sym('FX:EURUSD', 'fx', 4));
    hub.watchQuote(sym('SIM:DEMO', 'sim'));
    f.push('FX:EURUSD', 1.0834);
    f.push('SIM:DEMO', 100);
    expect(cache.get('FX:EURUSD')?.last).toBe(1.0834);
    expect(cache.get('FX:EURUSD')?.precision).toBe(4);
    expect(cache.get('SIM:DEMO')).toBeUndefined();
  });

  it('a hub without a cache just has no saved prices', () => {
    const f = fakeProvider();
    const hub = new DataHub(() => f.p, { quoteCache: null });
    expect(hub.lastQuote('NSE:TCS')).toBeUndefined();
    hub.watchQuote(sym('NSE:TCS'));
    f.push('NSE:TCS', 1);
    expect(hub.lastQuote('NSE:TCS')?.fresh).toBe(true);
  });
});
