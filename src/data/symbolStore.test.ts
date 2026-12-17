import { describe, expect, it } from 'vitest';
import type { HubSymbol } from '../../shared/protocol';
import { HubClient, IndiaProvider } from './india';
import { SYMBOL_STORE_MAX, SYMBOL_STORE_TTL_MS, makeSymbolStore } from './symbolStore';

const sym = (ticker: string, over: Partial<HubSymbol> = {}): HubSymbol => ({ id: `NSE:${ticker}`, ticker, name: ticker, exchange: 'NSE', kind: 'stock', token: '1', tickSize: 0.05, lotSize: 1, ...over });
const mem = (): { s: Record<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } => {
  const s: Record<string, string> = {};
  return { s, getItem: (k) => (k in s ? s[k] : null), setItem: (k, v) => void (s[k] = v) };
};

describe('the remembered symbols', () => {
  it('gives back what it was given, also in a new store on the same storage (the next visit)', () => {
    const st = mem();
    makeSymbolStore(st).put(sym('RELIANCE'));
    expect(makeSymbolStore(st).get('NSE:RELIANCE')).toEqual(sym('RELIANCE'));
    expect(makeSymbolStore(st).get('NSE:TCS')).toBeUndefined();
  });

  it('forgets a symbol after a week, and an entry stamped in the future', () => {
    const st = mem();
    let t = 1_000_000_000_000;
    const s = makeSymbolStore(st, () => t);
    s.put(sym('TCS'));
    t += SYMBOL_STORE_TTL_MS - 1000;
    expect(s.get('NSE:TCS')).toBeDefined();
    t += 2000;
    expect(s.get('NSE:TCS')).toBeUndefined();
    st.setItem('zt.hubsyms.v1', JSON.stringify({ v: 1, items: { 'NSE:X': { h: sym('X'), at: t + 10 * 3600 * 1000 } } }));
    expect(makeSymbolStore(st, () => t).get('NSE:X')).toBeUndefined();
  });

  it('never keeps futures or options, and refuses anything that does not look like the hub\'s own answer', () => {
    const st = mem();
    const s = makeSymbolStore(st);
    s.put(sym('NIFTY30DEC2524000CE', { id: 'NFO:NIFTY30DEC2524000CE', exchange: 'NFO', kind: 'option' }));
    s.put(sym('X', { tickSize: 0 }));
    s.put(sym('Y', { tickSize: NaN }));
    s.put({ ...sym('Z'), kind: 'weird' as never });
    s.put({ id: 'NSE:W' } as never);
    s.put(null as never);
    expect(Object.keys(JSON.parse(st.getItem('zt.hubsyms.v1') ?? '{"items":{}}').items)).toEqual([]);
  });

  it('throws away a damaged entry or a damaged store instead of using it', () => {
    const st = mem();
    st.setItem('zt.hubsyms.v1', JSON.stringify({ v: 1, items: { 'NSE:A': { h: { id: 'NSE:A', ticker: 'A' }, at: Date.now() }, 'NSE:B': { h: sym('B'), at: Date.now() } } }));
    const s = makeSymbolStore(st);
    expect(s.get('NSE:A')).toBeUndefined();
    expect(s.get('NSE:B')).toBeDefined();
    for (const bad of ['{not json', '[]', '{"v":2,"items":{}}', '{"v":1,"items":[]}', 'null']) {
      const b = mem();
      b.setItem('zt.hubsyms.v1', bad);
      const t = makeSymbolStore(b);
      expect(t.get('NSE:B')).toBeUndefined();
      t.put(sym('B')); // and it recovers
      expect(t.get('NSE:B')).toBeDefined();
    }
  });

  it('a entry under another symbol\'s name is not used for it', () => {
    const st = mem();
    st.setItem('zt.hubsyms.v1', JSON.stringify({ v: 1, items: { 'NSE:TCS': { h: sym('INFY'), at: Date.now() } } }));
    expect(makeSymbolStore(st).get('NSE:TCS')).toBeUndefined();
  });

  it('keeps at most SYMBOL_STORE_MAX, dropping the oldest looked-up', () => {
    const st = mem();
    let t = 1_000_000_000_000;
    const s = makeSymbolStore(st, () => (t += 1000));
    for (let i = 0; i < SYMBOL_STORE_MAX + 20; i++) s.put(sym(`S${i}`));
    expect(Object.keys(JSON.parse(st.s['zt.hubsyms.v1']).items).length).toBe(SYMBOL_STORE_MAX);
    expect(s.get('NSE:S0')).toBeUndefined();
    expect(s.get(`NSE:S${SYMBOL_STORE_MAX + 19}`)).toBeDefined();
  });

  it('does not rewrite storage for an unchanged, recently stored symbol', () => {
    const st = mem();
    let writes = 0;
    const counting = { getItem: st.getItem, setItem: (k: string, v: string) => (writes++, st.setItem(k, v)) };
    const s = makeSymbolStore(counting);
    s.put(sym('INFY'));
    s.put(sym('INFY'));
    s.put(sym('INFY'));
    expect(writes).toBe(1);
    s.put(sym('INFY', { tickSize: 0.1 })); // the hub says something new: stored
    expect(writes).toBe(2);
    expect(s.get('NSE:INFY')?.tickSize).toBe(0.1);
  });

  it('does nothing, and does not throw, when storage is missing, full or blocked', () => {
    const none = makeSymbolStore(undefined);
    none.put(sym('A'));
    expect(none.get('NSE:A')).toBeDefined(); // the in-memory copy serves this visit
    const full = makeSymbolStore({ getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } });
    expect(() => full.put(sym('B'))).not.toThrow();
    const blocked = makeSymbolStore({ getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('SecurityError'); } });
    expect(() => blocked.put(sym('C'))).not.toThrow();
    expect(blocked.get('NSE:C')).toBeDefined();
  });
});

describe('IndiaProvider.resolve with remembered symbols', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const make = (store: ReturnType<typeof makeSymbolStore> | null) => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.includes('/api/in/search')) {
        return json([
          sym('RELIANCE'),
          { id: 'FX:EURUSD', ticker: 'EURUSD', name: 'Euro / US Dollar', exchange: 'FX', kind: 'forex', token: 'EURUSD=X', tickSize: 0.00001, lotSize: 1 },
          sym('NIFTY30DEC2524000CE', { id: 'NFO:NIFTY30DEC2524000CE', exchange: 'NFO', kind: 'option' }),
        ]);
      }
      return json({});
    }) as unknown as typeof fetch;
    const client = new HubClient({ fetchImpl, location: { protocol: 'http:', host: 'x.test' } });
    return { urls, india: new IndiaProvider({ client, symbolStore: store }), fx: new IndiaProvider({ client, variant: 'fx', symbolStore: store }) };
  };
  const searches = (urls: string[]): number => urls.filter((u) => u.includes('/api/in/search')).length;

  it('the first visit asks the hub and remembers; the next visit (a new provider) does not ask at all', async () => {
    const st = mem();
    const a = make(makeSymbolStore(st));
    const info = await a.india.resolve('NSE:RELIANCE');
    expect(info).toMatchObject({ id: 'NSE:RELIANCE', exchange: 'NSE', tickSize: 0.05, currency: 'INR' });
    expect(searches(a.urls)).toBe(1);
    const b = make(makeSymbolStore(st)); // a reload
    const again = await b.india.resolve('NSE:RELIANCE');
    expect(again).toMatchObject({ id: 'NSE:RELIANCE', exchange: 'NSE', tickSize: 0.05, currency: 'INR', session: 'nse' });
    expect(searches(b.urls)).toBe(0);
  });

  it('forex is remembered too, and only by the forex view', async () => {
    const st = mem();
    const a = make(makeSymbolStore(st));
    expect((await a.fx.resolve('FX:EURUSD'))?.kind).toBe('forex');
    const b = make(makeSymbolStore(st));
    expect((await b.fx.resolve('FX:EURUSD'))?.kind).toBe('forex');
    expect(searches(b.urls)).toBe(0);
    expect(await b.india.resolve('FX:EURUSD')).toBeNull(); // the Indian view never hands out a forex pair
  });

  it('a contract is never remembered (it is looked up every time)', async () => {
    const st = mem();
    const a = make(makeSymbolStore(st));
    expect(await a.india.resolve('NFO:NIFTY30DEC2524000CE')).not.toBeNull();
    const b = make(makeSymbolStore(st));
    await b.india.resolve('NFO:NIFTY30DEC2524000CE');
    expect(searches(b.urls)).toBe(1);
  });

  it('an unknown symbol is not remembered and resolves to null', async () => {
    const st = mem();
    const a = make(makeSymbolStore(st));
    expect(await a.india.resolve('NSE:NOSUCH')).toBeNull();
    expect(st.getItem('zt.hubsyms.v1')).toBeNull();
  });

  it('works without any store', async () => {
    const a = make(null);
    expect((await a.india.resolve('NSE:RELIANCE'))?.id).toBe('NSE:RELIANCE');
    await make(null).india.resolve('NSE:RELIANCE');
  });

  it('whether the depth heatmap is offered still follows the CURRENT source, not the one when it was remembered', async () => {
    const st = mem();
    const a = make(makeSymbolStore(st));
    await a.india.resolve('NSE:RELIANCE');
    const b = make(makeSymbolStore(st));
    (b.india as unknown as { client: HubClient }).client.session = { mode: 'none', feed: 'ready', needsCode: false, marketOpen: true, serverTime: 0, personalLogin: true, source: 'public' } as never;
    expect((await b.india.resolve('NSE:RELIANCE'))?.hasDepth).toBe(false);
  });
});
