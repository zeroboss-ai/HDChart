import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Quote } from '../types';
import { makeQuoteCache, QUOTE_CACHE_KEY, QUOTE_CACHE_MAX, QUOTE_CACHE_SAVE_MS, QUOTE_CACHE_TTL_MS } from './quoteCache';

class MemStorage {
  data = new Map<string, string>();
  writes = 0;
  getItem(k: string): string | null { return this.data.get(k) ?? null; }
  setItem(k: string, v: string): void { this.writes++; this.data.set(k, v); }
  removeItem(k: string): void { this.data.delete(k); }
}

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0);
const q = (sym: string, last: number, extra: Partial<Quote> = {}): Quote => ({ sym, last, ts: NOW - 1000, rx: NOW, ...extra });

describe('quoteCache', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('remembers a price with its previous close, day range and precision', () => {
    const st = new MemStorage();
    const c = makeQuoteCache(st, () => NOW);
    c.put(q('NSE:TCS', 4100.25, { prevClose: 4080, open: 4090, high: 4120, low: 4070, volume: 12345 }), 2);
    expect(c.get('NSE:TCS')).toEqual({ sym: 'NSE:TCS', last: 4100.25, ts: NOW - 1000, rx: NOW, prevClose: 4080, open: 4090, high: 4120, low: 4070, volume: 12345, precision: 2 });
    expect(c.get('NSE:NOPE')).toBeUndefined();
  });

  it('saves a moment after a change, not on every price, and again only when something changed', () => {
    const st = new MemStorage();
    const c = makeQuoteCache(st, () => NOW);
    for (let i = 0; i < 50; i++) c.put(q('NSE:TCS', 4100 + i));
    expect(st.writes).toBe(0);
    vi.advanceTimersByTime(QUOTE_CACHE_SAVE_MS + 10);
    expect(st.writes).toBe(1);
    vi.advanceTimersByTime(10 * QUOTE_CACHE_SAVE_MS);
    expect(st.writes).toBe(1); // nothing new: nothing written
    c.put(q('NSE:TCS', 4200));
    c.flush(); // page hidden: written now
    expect(st.writes).toBe(2);
    vi.advanceTimersByTime(10 * QUOTE_CACHE_SAVE_MS);
    expect(st.writes).toBe(2);
  });

  it('comes back after a reload from the saved copy', () => {
    const st = new MemStorage();
    const a = makeQuoteCache(st, () => NOW);
    a.put(q('NSE:TCS', 4100, { prevClose: 4000 }), 2);
    a.put(q('FX:EURUSD', 1.0834), 4);
    a.flush();
    const b = makeQuoteCache(st, () => NOW + 3600_000);
    expect(b.get('NSE:TCS')?.last).toBe(4100);
    expect(b.get('NSE:TCS')?.prevClose).toBe(4000);
    expect(b.get('FX:EURUSD')?.precision).toBe(4);
    expect(b.size()).toBe(2);
  });

  it('forgets prices older than two weeks, and ones dated in the future (a wrong clock)', () => {
    const st = new MemStorage();
    const a = makeQuoteCache(st, () => NOW);
    a.put(q('NSE:OLD', 10, { rx: NOW - QUOTE_CACHE_TTL_MS - 1000 }));
    a.put(q('NSE:FUTURE', 10, { rx: NOW + 3 * 24 * 3600_000 }));
    a.put(q('NSE:OK', 10, { rx: NOW - 3600_000 }));
    a.flush();
    const b = makeQuoteCache(st, () => NOW);
    expect(b.get('NSE:OLD')).toBeUndefined();
    expect(b.get('NSE:FUTURE')).toBeUndefined();
    expect(b.get('NSE:OK')?.last).toBe(10);
  });

  it('keeps at most 300 symbols, dropping the least recently updated', () => {
    const c = makeQuoteCache(new MemStorage(), () => NOW);
    for (let i = 0; i < QUOTE_CACHE_MAX + 20; i++) c.put(q(`NSE:S${i}`, 10 + i));
    expect(c.size()).toBe(QUOTE_CACHE_MAX);
    expect(c.get('NSE:S0')).toBeUndefined();
    expect(c.get(`NSE:S${QUOTE_CACHE_MAX + 19}`)?.last).toBe(10 + QUOTE_CACHE_MAX + 19);
    // an update moves a symbol to the "recent" end
    c.put(q('NSE:S25', 999));
    for (let i = 0; i < 40; i++) c.put(q(`NSE:N${i}`, 1 + i));
    expect(c.get('NSE:S25')?.last).toBe(999);
  });

  it('never stores nonsense prices', () => {
    const c = makeQuoteCache(new MemStorage(), () => NOW);
    c.put(q('NSE:A', Number.NaN));
    c.put(q('NSE:B', 0));
    c.put(q('NSE:C', -5));
    c.put(q('NSE:D', Infinity));
    c.put({ ...q('NSE:E', 5), ts: 0 });
    c.put(q('', 5));
    expect(c.size()).toBe(0);
    c.put(q('NSE:F', 5, { prevClose: -1, open: Number.NaN }), 99);
    const g = c.get('NSE:F')!;
    expect(g.prevClose).toBeUndefined();
    expect(g.open).toBeUndefined();
    expect(g.precision).toBeUndefined();
  });

  it('survives damaged or hostile saved data', () => {
    for (const raw of ['not json', '[]', '{"v":2,"items":{}}', '{"v":1,"items":[]}', '{"v":1,"items":{"NSE:A":{"p":"x"},"NSE:B":null,"NSE:C":{"p":5,"t":1,"r":' + NOW + ',"c":"bad"},"NSE:D":{"p":5,"t":1,"r":' + NOW + ',"d":99}}}', 'null']) {
      const st = new MemStorage();
      st.data.set(QUOTE_CACHE_KEY, raw);
      const c = makeQuoteCache(st, () => NOW);
      expect(c.size()).toBe(0);
      c.put(q('NSE:OK', 5));
      expect(c.get('NSE:OK')?.last).toBe(5);
    }
  });

  it('keeps working from memory when storage is missing, full or throws', () => {
    const noStore = makeQuoteCache(undefined, () => NOW);
    noStore.put(q('NSE:TCS', 4100));
    noStore.flush();
    expect(noStore.get('NSE:TCS')?.last).toBe(4100);

    const throwing = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    const c = makeQuoteCache(throwing, () => NOW);
    expect(c.size()).toBe(0);
    c.put(q('NSE:TCS', 4100));
    expect(() => c.flush()).not.toThrow();
    expect(() => c.clear()).not.toThrow();
    expect(c.get('NSE:TCS')).toBeUndefined();
  });

  it('holds nothing secret', () => {
    const st = new MemStorage();
    const c = makeQuoteCache(st, () => NOW);
    c.put(q('NSE:TCS', 4100, { prevClose: 4000 }), 2);
    c.flush();
    const raw = st.data.get(QUOTE_CACHE_KEY)!;
    expect(raw).not.toMatch(/key|token|secret|password|pin|totp/i);
    expect(JSON.parse(raw).items['NSE:TCS']).toEqual({ p: 4100, t: NOW - 1000, r: NOW, c: 4000, d: 2 });
  });

  it('clear() forgets everything, including the saved copy', () => {
    const st = new MemStorage();
    const c = makeQuoteCache(st, () => NOW);
    c.put(q('NSE:TCS', 4100));
    c.flush();
    c.clear();
    expect(c.size()).toBe(0);
    expect(st.data.has(QUOTE_CACHE_KEY)).toBe(false);
  });
});
