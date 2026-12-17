import { describe, expect, it } from 'vitest';
import { providerIdOf } from '../data/registry';
import {
  MAX_LISTS,
  SYMBOL_RE,
  MAX_SYMBOLS,
  addSection,
  addSym,
  blockRange,
  cleanName,
  exportList,
  hasSym,
  importInto,
  moveBy,
  moveItem,
  moveSection,
  normalizeLists,
  parseImport,
  removeSection,
  removeSym,
  renameSection,
  setFlag,
  sortSymbols,
  symbolCount,
  symbolsOf,
  toggleSection,
  type WatchItem,
  type WatchList,
} from './watchlist';

const sym = (id: string, flag?: 'red' | 'blue'): WatchItem => (flag ? { kind: 'sym', id, flag } : { kind: 'sym', id });
const sec = (uid: string, name: string, collapsed = false): WatchItem => ({ kind: 'sec', uid, name, ...(collapsed ? { collapsed } : {}) });
const mk = (items: WatchItem[]): WatchList => ({ uid: 'L1', name: 'Test', items });
const ids = (l: WatchList): string[] => l.items.map((it) => (it.kind === 'sec' ? `#${it.name}` : it.id));

describe('normalizeLists — migration and repair', () => {
  it('turns the old single watchlist array into one list named "Watchlist"', () => {
    const r = normalizeLists(undefined, undefined, ['NSE:TCS', 'NSE:INFY', 5, 'bad id', 'NSE:TCS']);
    expect(r.lists).toHaveLength(1);
    expect(r.lists[0].name).toBe('Watchlist');
    expect(ids(r.lists[0])).toEqual(['NSE:TCS', 'NSE:INFY']);
    expect(r.activeList).toBe(r.lists[0].uid);
  });
  it('falls back to the default list when nothing usable is stored', () => {
    expect(normalizeLists(undefined, undefined, undefined).lists[0].items.length).toBeGreaterThan(5);
    expect(normalizeLists([], 'x', null).lists).toHaveLength(1);
    expect(normalizeLists('garbage', 5, 7).lists).toHaveLength(1);
  });
  it('keeps valid lists, repairs names/uids/flags, and points activeList at one that exists', () => {
    const r = normalizeLists(
      [
        { uid: 'a', name: '  My   stocks  ', items: [{ kind: 'sym', id: 'NSE:TCS', flag: 'red' }, { kind: 'sym', id: 'NSE:TCS' }, { kind: 'sym', id: 'NSE:INFY', flag: 'pink' }, { kind: 'sec', uid: 's', name: 'IT' }, 7, null] },
        { uid: 'a', name: '', items: 'nope' },
      ],
      'gone',
      undefined,
    );
    expect(r.lists.map((l) => l.name)).toEqual(['My stocks', 'Watchlist']);
    expect(new Set(r.lists.map((l) => l.uid)).size).toBe(2); // a duplicate uid was replaced
    expect(r.lists[0].items).toEqual([sym('NSE:TCS', 'red' as never), sym('NSE:INFY'), sec('s', 'IT')]);
    expect(r.lists[1].items).toEqual([]);
    expect(r.activeList).toBe(r.lists[0].uid);
  });
  it('caps lists, symbols per list and name length', () => {
    const many = Array.from({ length: MAX_LISTS + 5 }, (_, i) => ({ uid: `u${i}`, name: 'x'.repeat(200), items: [] }));
    const r = normalizeLists(many, undefined, undefined);
    expect(r.lists).toHaveLength(MAX_LISTS);
    expect(r.lists[0].name.length).toBeLessThanOrEqual(40);
    const big = normalizeLists([{ uid: 'a', name: 'big', items: Array.from({ length: 300 }, (_, i) => sym(`NSE:S${i}`)) }], 'a', undefined);
    expect(symbolCount(big.lists[0])).toBe(MAX_SYMBOLS);
  });
  it('cleanName strips control characters and falls back when empty', () => {
    expect(cleanName('a\u0000b\n c', 'F')).toBe('a b c');
    expect(cleanName('   ', 'F')).toBe('F');
    expect(cleanName(5, 'F')).toBe('F');
  });
});

describe('symbols', () => {
  it('adds at the end or at a position, never duplicates, rejects bad ids, and stops at the limit', () => {
    let l = mk([sym('A:1'), sym('A:2')]);
    expect(ids(addSym(l, 'A:3'))).toEqual(['A:1', 'A:2', 'A:3']);
    expect(ids(addSym(l, 'A:3', 0))).toEqual(['A:3', 'A:1', 'A:2']);
    expect(addSym(l, 'A:1')).toBe(l);
    expect(addSym(l, 'not valid')).toBe(l);
    l = mk(Array.from({ length: MAX_SYMBOLS }, (_, i) => sym(`A:${i}`)));
    expect(addSym(l, 'B:NEW')).toBe(l);
  });
  it('removes a symbol, and leaves the list alone when it is not there', () => {
    const l = mk([sym('A:1'), sec('s', 'S'), sym('A:2')]);
    expect(ids(removeSym(l, 'A:1'))).toEqual(['#S', 'A:2']);
    expect(removeSym(l, 'A:9')).toBe(l);
  });
  it('sets and clears a flag', () => {
    const l = mk([sym('A:1'), sym('A:2')]);
    const f = setFlag(l, 'A:2', 'blue');
    expect(f.items[1]).toEqual({ kind: 'sym', id: 'A:2', flag: 'blue' });
    expect(setFlag(f, 'A:2', undefined).items[1]).toEqual({ kind: 'sym', id: 'A:2' });
    expect(setFlag(l, 'A:9', 'red')).toBe(l);
  });
});

describe('moving', () => {
  const l = mk([sym('A:1'), sym('A:2'), sym('A:3'), sym('A:4')]);
  it('moves an item to an index, up or down', () => {
    expect(ids(moveItem(l, 3, 0))).toEqual(['A:4', 'A:1', 'A:2', 'A:3']);
    expect(ids(moveItem(l, 0, 3))).toEqual(['A:2', 'A:3', 'A:4', 'A:1']);
    expect(ids(moveBy(l, 1, -1))).toEqual(['A:2', 'A:1', 'A:3', 'A:4']);
    expect(ids(moveBy(l, 1, 1))).toEqual(['A:1', 'A:3', 'A:2', 'A:4']);
  });
  it('clamps at the ends and ignores bad indexes (same list back)', () => {
    expect(moveBy(l, 0, -1)).toBe(l);
    expect(moveBy(l, 3, 1)).toBe(l);
    expect(moveItem(l, 9, 0)).toBe(l);
    expect(moveItem(l, -1, 0)).toBe(l);
    expect(moveItem(l, 2, 2)).toBe(l);
    expect(ids(moveItem(l, 0, 99))).toEqual(['A:2', 'A:3', 'A:4', 'A:1']);
  });
  it('never changes the set of items', () => {
    const m = moveItem(moveItem(l, 3, 1), 0, 2);
    expect([...ids(m)].sort()).toEqual([...ids(l)].sort());
  });
});

describe('sections', () => {
  const base = mk([sym('A:0'), sec('s1', 'One'), sym('A:1'), sym('A:2'), sec('s2', 'Two'), sym('A:3'), sec('s3', 'Three')]);
  it('adds, renames, collapses and expands', () => {
    const a = addSection(mk([sym('A:1')]), '  Indices  ');
    expect(ids(a)).toEqual(['A:1', '#Indices']);
    expect(ids(renameSection(base, 's2', 'Second'))).toContain('#Second');
    expect(renameSection(base, 'zzz', 'X')).toBe(base);
    const c = toggleSection(base, 's1');
    expect((c.items[1] as { collapsed?: boolean }).collapsed).toBe(true);
    expect((toggleSection(c, 's1').items[1] as { collapsed?: boolean }).collapsed).toBeUndefined();
  });
  it('deleting a section keeps its symbols', () => {
    expect(ids(removeSection(base, 's1'))).toEqual(['A:0', 'A:1', 'A:2', '#Two', 'A:3', '#Three']);
    expect(removeSection(base, 'zzz')).toBe(base);
  });
  it('finds a section block (header + symbols up to the next header)', () => {
    expect(blockRange(base, 's1')).toEqual([1, 4]);
    expect(blockRange(base, 's3')).toEqual([6, 7]);
    expect(blockRange(base, 'zzz')).toBeNull();
  });
  it('moves a whole section down and up past its neighbour, and does nothing at the ends', () => {
    expect(ids(moveSection(base, 's1', 1))).toEqual(['A:0', '#Two', 'A:3', '#One', 'A:1', 'A:2', '#Three']);
    expect(ids(moveSection(base, 's2', -1))).toEqual(['A:0', '#Two', 'A:3', '#One', 'A:1', 'A:2', '#Three']);
    expect(moveSection(base, 's1', -1)).toBe(base); // the unnamed top block cannot be jumped over
    expect(moveSection(base, 's3', 1)).toBe(base);
    expect(symbolCount(moveSection(base, 's1', 1))).toBe(symbolCount(base));
  });
});

describe('sorting', () => {
  const l = mk([sym('NSE:TCS'), sym('NSE:INFY'), sec('s', 'Crypto'), sym('BINANCE:SOLUSDT'), sym('BINANCE:BTCUSDT')]);
  it('sorts by name inside each section and never moves a symbol across a header', () => {
    expect(ids(sortSymbols(l, 'name', 'asc'))).toEqual(['NSE:INFY', 'NSE:TCS', '#Crypto', 'BINANCE:BTCUSDT', 'BINANCE:SOLUSDT']);
    expect(ids(sortSymbols(l, 'name', 'desc'))).toEqual(['NSE:TCS', 'NSE:INFY', '#Crypto', 'BINANCE:SOLUSDT', 'BINANCE:BTCUSDT']);
  });
  it('sorts by change, with unknown values last whichever way', () => {
    const pct = (id: string): number | undefined => ({ 'NSE:TCS': 1.5, 'NSE:INFY': -2 })[id];
    expect(ids(sortSymbols(l, 'change', 'desc', pct)).slice(0, 2)).toEqual(['NSE:TCS', 'NSE:INFY']);
    expect(ids(sortSymbols(l, 'change', 'asc', pct)).slice(0, 2)).toEqual(['NSE:INFY', 'NSE:TCS']);
    const flat = mk([sym('A:X'), sym('A:Y'), sym('A:Z')]);
    const p2 = (id: string): number | undefined => (id === 'A:Z' ? 3 : undefined);
    expect(ids(sortSymbols(flat, 'change', 'desc', p2))[0]).toBe('A:Z');
    expect(ids(sortSymbols(flat, 'change', 'asc', p2))[0]).toBe('A:Z');
  });
  it('puts flagged symbols first', () => {
    const f = mk([sym('A:1'), sym('A:2', 'blue'), sym('A:3', 'red')]);
    expect(ids(sortSymbols(f, 'flag', 'asc'))).toEqual(['A:3', 'A:2', 'A:1']); // red before blue, unflagged last
  });
  it('returns the same list when already in order', () => {
    const sorted = sortSymbols(l, 'name', 'asc');
    expect(sortSymbols(sorted, 'name', 'asc')).toBe(sorted);
  });
  it('sorts numbers naturally and ignores case', () => {
    const n = mk([sym('A:S10'), sym('A:s2'), sym('A:S1')]);
    expect(ids(sortSymbols(n, 'name', 'asc'))).toEqual(['A:S1', 'A:s2', 'A:S10']);
  });
});

describe('export and import', () => {
  const l = mk([sym('NSE:TCS'), sec('s', 'Crypto coins'), sym('BINANCE:BTCUSDT')]);
  it('exports sections as ###Name and symbols by id — and reads its own output back', () => {
    const text = exportList(l);
    expect(text).toBe('NSE:TCS,\n###Crypto coins,\nBINANCE:BTCUSDT');
    const back = parseImport(text);
    expect(back.skipped).toEqual([]);
    expect(back.items.map((it) => (it.kind === 'sec' ? `#${it.name}` : it.id))).toEqual(['NSE:TCS', '#Crypto coins', 'BINANCE:BTCUSDT']);
  });
  it('accepts commas, new lines and spaces, any case, and reports what it could not use', () => {
    const r = parseImport('nse:reliance, bse:sensex\nNSE:M&M  junk, NASDAQ:AAPL ,,   ', (id) => id.startsWith('NSE:') || id.startsWith('BSE:'));
    expect(r.items.map((it) => (it.kind === 'sym' ? it.id : ''))).toEqual(['NSE:RELIANCE', 'BSE:SENSEX', 'NSE:M&M']);
    expect(r.skipped).toEqual(['junk', 'NASDAQ:AAPL']);
  });
  it('appends without duplicating, counts what happened, and respects the limit', () => {
    const items = parseImport('NSE:TCS,NSE:NEW1,###New,NSE:NEW2').items;
    const r = importInto(l, items);
    expect(r.addedSymbols).toBe(2);
    expect(r.addedSections).toBe(1);
    expect(r.duplicates).toBe(1);
    expect(hasSym(r.list, 'NSE:NEW2')).toBe(true);
    const full = mk(Array.from({ length: MAX_SYMBOLS }, (_, i) => sym(`A:${i}`)));
    const f = importInto(full, parseImport('B:1,B:2').items);
    expect(f.addedSymbols).toBe(0);
    expect(f.overLimit).toBe(2);
    expect(symbolsOf(f.list)).toHaveLength(MAX_SYMBOLS);
  });
  it('ignores absurdly long input instead of choking', () => {
    const r = parseImport('NSE:A,'.repeat(50_000));
    expect(r.items.length).toBeLessThan(4000);
  });
});

describe('US and world symbol ids', () => {
  it('accepts exchange codes with digits (B3:PETR4) and Yahoo-style tickers (US:BRK-B), and still refuses nonsense', () => {
    for (const id of ['US:AAPL', 'US:BRK-B', 'LSE:VOD', 'B3:PETR4', 'TSE:7203', 'HKEX:0700', 'XETRA:DAX', 'EU:SX5E']) expect(SYMBOL_RE.test(id), id).toBe(true);
    for (const id of ['AAPL', '3M:MMM', 'US:', ':AAPL', 'US:A B', 'US:AAPL;DROP']) expect(SYMBOL_RE.test(id), id).toBe(false);
  });
  it('imports them from a pasted list when the app knows the exchange', () => {
    const r = parseImport('US:AAPL, tse:7203\nB3:PETR4 nonsense', (id) => providerIdOf(id) !== null);
    expect(r.items.map((i) => (i.kind === 'sym' ? i.id : ''))).toEqual(['US:AAPL', 'TSE:7203', 'B3:PETR4']);
    expect(r.skipped).toEqual(['nonsense']);
  });
  it('routes every exchange to the US or the world provider', () => {
    expect(providerIdOf('US:AAPL')).toBe('us');
    for (const id of ['LSE:VOD', 'XETRA:SAP', 'TSE:7203', 'HKEX:0700', 'B3:PETR4', 'TSX:RY', 'ASX:BHP', 'EU:SX5E', 'SSE:600519', 'SZSE:000001', 'KRX:005930', 'TWSE:2330', 'SGX:D05']) expect(providerIdOf(id), id).toBe('world');
    expect(providerIdOf('NSE:RELIANCE')).toBe('india');
    expect(providerIdOf('FX:EURUSD')).toBe('fx');
    expect(providerIdOf('NOPE:X')).toBeNull();
  });
});
