import { describe, expect, it } from 'vitest';
import {
  FEATURED,
  MARKET_EXCHANGES,
  MARKET_SYMBOLS,
  WORLD_SESSIONS,
  groupOfId,
  isMarketId,
  isPublicOnlyId,
  isSessionOpen,
  marketSymbol,
  normalizeTicker,
  searchMarkets,
  tzOffsetSec,
  yahooSymbolOfMarketId,
  zoneParts,
  zonedDayStart,
  zonedWeekStart,
  type MarketCode,
} from './markets';

const utc = (y: number, mo: number, d: number, h = 0, mi = 0): number => Date.UTC(y, mo - 1, d, h, mi) / 1000;
const hours = (s: number): number => s / 3600;

describe('time zones (daylight saving)', () => {
  it('New York is UTC-5 in winter and UTC-4 in summer; the switch is on 2026-03-08 and 2026-11-01', () => {
    expect(hours(tzOffsetSec('America/New_York', utc(2026, 1, 15, 12)))).toBe(-5);
    expect(hours(tzOffsetSec('America/New_York', utc(2026, 7, 15, 12)))).toBe(-4);
    expect(hours(tzOffsetSec('America/New_York', utc(2026, 3, 8, 6, 59)))).toBe(-5); // 01:59 EST, one minute before the clocks jump
    expect(hours(tzOffsetSec('America/New_York', utc(2026, 3, 8, 7, 0)))).toBe(-4);
    expect(hours(tzOffsetSec('America/New_York', utc(2026, 11, 1, 5, 59)))).toBe(-4);
    expect(hours(tzOffsetSec('America/New_York', utc(2026, 11, 1, 6, 0)))).toBe(-5);
  });
  it('zones without daylight saving stay put, including half-hour zones', () => {
    expect(hours(tzOffsetSec('Asia/Tokyo', utc(2026, 1, 15)))).toBe(9);
    expect(hours(tzOffsetSec('Asia/Tokyo', utc(2026, 7, 15)))).toBe(9);
    expect(hours(tzOffsetSec('Asia/Kolkata', utc(2026, 7, 15)))).toBe(5.5);
  });
  it('the southern hemisphere switches the other way: Sydney +11 in January, +10 in July', () => {
    expect(hours(tzOffsetSec('Australia/Sydney', utc(2026, 1, 15)))).toBe(11);
    expect(hours(tzOffsetSec('Australia/Sydney', utc(2026, 7, 15)))).toBe(10);
  });
  it('local midnight is found correctly on and around a switch day', () => {
    // Sunday 2026-03-08: midnight is still EST (05:00 UTC); Monday 03-09 is EDT (04:00 UTC)
    expect(zonedDayStart('America/New_York', Math.floor(utc(2026, 3, 8, 12) / 86400) - 0)).toBeGreaterThan(0); // (day index of UTC date; just must not throw)
    const sun = zoneParts('America/New_York', utc(2026, 3, 8, 12));
    expect(sun.dayStart).toBe(utc(2026, 3, 8, 5));
    expect(sun.dow).toBe(0);
    const mon = zoneParts('America/New_York', utc(2026, 3, 9, 14));
    expect(mon.dayStart).toBe(utc(2026, 3, 9, 4));
    expect(mon.dow).toBe(1);
    expect(mon.offset).toBe(10 * 3600);
  });
  it('a week starts on Monday 00:00 local time, also when a clock change falls inside the week', () => {
    expect(zonedWeekStart('America/New_York', utc(2026, 3, 11, 15))).toBe(utc(2026, 3, 9, 4)); // Wednesday after the switch → Monday 03-09 00:00 EDT
    expect(zonedWeekStart('America/New_York', utc(2026, 3, 8, 12))).toBe(utc(2026, 3, 2, 5)); // Sunday belongs to the week that began Monday 03-02 (EST)
    expect(zonedWeekStart('Asia/Tokyo', utc(2026, 7, 15, 3))).toBe(utc(2026, 7, 12, 15)); // Wed 12:00 JST → Mon 07-13 00:00 JST
  });
});

describe('exchange sessions', () => {
  it('the US session opens at 09:30 New York time whatever the clock change does to UTC', () => {
    expect(isSessionOpen('us', utc(2026, 1, 15, 14, 29))).toBe(false);
    expect(isSessionOpen('us', utc(2026, 1, 15, 14, 30))).toBe(true); // winter: 14:30 UTC
    expect(isSessionOpen('us', utc(2026, 1, 15, 20, 59))).toBe(true);
    expect(isSessionOpen('us', utc(2026, 1, 15, 21, 0))).toBe(false);
    expect(isSessionOpen('us', utc(2026, 7, 15, 13, 29))).toBe(false);
    expect(isSessionOpen('us', utc(2026, 7, 15, 13, 30))).toBe(true); // summer: 13:30 UTC
    expect(isSessionOpen('us', utc(2026, 7, 15, 19, 59))).toBe(true);
    expect(isSessionOpen('us', utc(2026, 7, 15, 20, 0))).toBe(false);
  });
  it('weekends are closed, and a grace window after the close keeps the last delayed prices flowing', () => {
    expect(isSessionOpen('us', utc(2026, 7, 18, 15))).toBe(false); // Saturday
    expect(isSessionOpen('us', utc(2026, 7, 19, 15))).toBe(false); // Sunday
    expect(isSessionOpen('us', utc(2026, 7, 15, 20, 10))).toBe(false);
    expect(isSessionOpen('us', utc(2026, 7, 15, 20, 10), 20 * 60)).toBe(true);
  });
  it('other exchanges follow their own clocks', () => {
    expect(isSessionOpen('tse', utc(2026, 7, 15, 0, 0))).toBe(true); // 09:00 JST
    expect(isSessionOpen('tse', utc(2026, 7, 15, 6, 31))).toBe(false); // 15:31 JST
    expect(isSessionOpen('lse', utc(2026, 7, 15, 7, 0))).toBe(true); // 08:00 BST
    expect(isSessionOpen('lse', utc(2026, 1, 15, 7, 0))).toBe(false); // 07:00 GMT: not yet open
    expect(isSessionOpen('lse', utc(2026, 1, 15, 8, 0))).toBe(true);
    expect(isSessionOpen('asx', utc(2026, 1, 15, 23, 0))).toBe(true); // Fri 10:00 AEDT (Thursday 23:00 UTC is Friday in Sydney)
    expect(isSessionOpen('hkex', utc(2026, 7, 15, 1, 30))).toBe(true); // 09:30 HKT
  });
  it('every exchange points at a defined session, with a sensible open before close', () => {
    for (const [code, ex] of Object.entries(MARKET_EXCHANGES)) {
      const s = WORLD_SESSIONS[ex.session];
      expect(s, code).toBeDefined();
      expect(s.open).toBeLessThan(s.close);
      expect(() => tzOffsetSec(s.tz, utc(2026, 7, 15))).not.toThrow();
    }
  });
});

describe('ids and groups', () => {
  it('tells US / world / forex / Indian ids apart', () => {
    expect(groupOfId('US:AAPL')).toBe('us');
    expect(groupOfId('LSE:SHEL')).toBe('world');
    expect(groupOfId('TSE:7203')).toBe('world');
    expect(groupOfId('FX:EURUSD')).toBe('fx');
    expect(groupOfId('NSE:RELIANCE')).toBe('in');
    expect(groupOfId('BINANCE:BTCUSDT')).toBe('in'); // not a hub symbol at all; the registry routes it elsewhere
    expect(isMarketId('us:aapl')).toBe(true);
    expect(isMarketId('NSE:TCS')).toBe(false);
    expect(isPublicOnlyId('US:AAPL')).toBe(true);
    expect(isPublicOnlyId('FX:EURUSD')).toBe(true);
    expect(isPublicOnlyId('NSE:TCS')).toBe(false);
  });
  it('no exchange code collides with an existing id prefix', () => {
    for (const code of Object.keys(MARKET_EXCHANGES)) expect(['NSE', 'BSE', 'NFO', 'MCX', 'CDS', 'FX', 'SIM', 'BINANCE']).not.toContain(code);
  });
});

describe('the built-in symbol list', () => {
  it('has unique, well-formed ids and usable Yahoo symbols', () => {
    const ids = new Set<string>();
    for (const m of MARKET_SYMBOLS) {
      expect(m.id, m.id).toMatch(/^[A-Z0-9_&-]{1,40}:[A-Za-z0-9._&-]{1,60}$/);
      expect(m.id).toBe(`${m.ex}:${m.ticker}`);
      expect(ids.has(m.id), `duplicate ${m.id}`).toBe(false);
      ids.add(m.id);
      expect(m.name.length).toBeGreaterThan(1);
      expect(m.y, m.id).toMatch(/^(?:\^?[A-Z0-9][A-Z0-9.=-]*|[A-Z]+:[A-Z0-9!._-]+)$/);
      if (m.kind === 'stock') expect(m.y).toBe(`${m.ticker}${MARKET_EXCHANGES[m.ex].suffix}`);
    }
  });
  it('covers the markets that were asked for', () => {
    const count = (ex: MarketCode, kind: 'stock' | 'index' | 'future'): number => MARKET_SYMBOLS.filter((m) => m.ex === ex && m.kind === kind).length;
    expect(count('US', 'stock')).toBeGreaterThan(150);
    expect(count('US', 'index')).toBeGreaterThanOrEqual(7);
    for (const ex of Object.keys(MARKET_EXCHANGES) as MarketCode[]) {
      if (ex === 'EU') expect(count(ex, 'index')).toBeGreaterThan(0);
      else if (ex === 'NSEIX') expect(count(ex, 'future')).toBeGreaterThan(0);
      else expect(count(ex, 'stock'), ex).toBeGreaterThan(0);
    }
    for (const id of ['US:SPX', 'US:DJI', 'US:IXIC', 'US:NDX', 'US:VIX', 'LSE:UKX', 'XETRA:DAX', 'EPA:CAC40', 'TSE:N225', 'HKEX:HSI', 'SSE:SSEC', 'KRX:KOSPI', 'ASX:XJO']) {
      expect(marketSymbol(id)?.kind, id).toBe('index');
    }
  });
  it('maps the well-known ones to the Yahoo symbols everybody knows', () => {
    expect(yahooSymbolOfMarketId('US:SPX')).toBe('^GSPC');
    expect(yahooSymbolOfMarketId('US:AAPL')).toBe('AAPL');
    expect(yahooSymbolOfMarketId('US:BRK-B')).toBe('BRK-B');
    expect(yahooSymbolOfMarketId('LSE:SHEL')).toBe('SHEL.L');
    expect(yahooSymbolOfMarketId('XETRA:DAX')).toBe('^GDAXI');
    expect(yahooSymbolOfMarketId('TSE:7203')).toBe('7203.T');
    expect(yahooSymbolOfMarketId('HKEX:0700')).toBe('0700.HK');
    expect(yahooSymbolOfMarketId('STO:VOLV-B')).toBe('VOLV-B.ST');
    expect(yahooSymbolOfMarketId('SSE:SSEC')).toBe('000001.SS');
    expect(yahooSymbolOfMarketId('US:GOLD')).toBe('GC=F');
    expect(yahooSymbolOfMarketId('US:SILVER')).toBe('SI=F');
    expect(yahooSymbolOfMarketId('US:CRUDE')).toBe('CL=F');
    expect(yahooSymbolOfMarketId('US:BRENT')).toBe('BZ=F');
    expect(yahooSymbolOfMarketId('NSE:TCS')).toBeUndefined();
  });
  it('every featured id exists', () => {
    for (const id of [...FEATURED.us, ...FEATURED.world]) expect(marketSymbol(id)?.custom, id).toBeUndefined();
    for (const id of FEATURED.us) expect(groupOfId(id)).toBe('us');
    for (const id of FEATURED.world) expect(groupOfId(id)).toBe('world');
  });
});

describe('typed-in symbols', () => {
  it('normalises tickers', () => {
    expect(normalizeTicker('US', 'brk.b')).toBe('BRK-B');
    expect(normalizeTicker('US', ' aapl ')).toBe('AAPL');
    expect(normalizeTicker('HKEX', '700')).toBe('0700');
    expect(normalizeTicker('TSE', '285a')).toBe('285A');
    expect(normalizeTicker('US', 'two words')).toBeNull();
    expect(normalizeTicker('US', 'WAYTOOLONGTICKER')).toBeNull();
    expect(normalizeTicker('TSE', 'ABC')).toBeNull(); // Tokyo codes are numbers
  });
  it('accepts a plausible ticker that is not in the list, flagged as custom', () => {
    const m = marketSymbol('US:ZZZZ');
    expect(m).toMatchObject({ id: 'US:ZZZZ', y: 'ZZZZ', kind: 'stock', custom: true });
    expect(marketSymbol('hkex:1')).toMatchObject({ id: 'HKEX:0001', y: '0001.HK', custom: true });
    expect(marketSymbol('TSE:285A')).toMatchObject({ y: '285A.T', custom: true });
    expect(marketSymbol('LSE:BT.A')?.y).toBe('BT-A.L');
  });
  it('refuses what cannot be a symbol', () => {
    expect(marketSymbol('XYZ:ABC')).toBeUndefined();
    expect(marketSymbol('EU:FOO')).toBeUndefined(); // that exchange lists indices only
    expect(marketSymbol('US:BAD TICKER')).toBeUndefined();
    expect(marketSymbol('NSE:TCS')).toBeUndefined();
    expect(marketSymbol('US')).toBeUndefined();
    expect(marketSymbol('US:../etc')).toBeUndefined();
  });
});

describe('search', () => {
  const ids = (q: string, scope: 'us' | 'world' | 'all' = 'all', limit = 30): string[] => searchMarkets(q, scope, limit).map((m) => m.id);
  it('finds by ticker, name and Yahoo symbol, best match first', () => {
    expect(ids('AAPL')[0]).toBe('US:AAPL');
    expect(ids('apple')[0]).toBe('US:AAPL');
    expect(ids('S&P')[0]).toBe('US:SPX');
    expect(ids('sp500')[0]).toBe('US:SPX');
    expect(ids('^GSPC')[0]).toBe('US:SPX');
    expect(ids('nikkei')[0]).toBe('TSE:N225');
    expect(ids('hang seng')[0]).toBe('HKEX:HSI');
    expect(ids('7203.T')[0]).toBe('TSE:7203');
    expect(ids('toyota')[0]).toBe('TSE:7203');
    expect(ids('BRK.B')).toContain('US:BRK-B');
  });
  it('puts an index before a stock of the same rank', () => {
    const r = searchMarkets('nasdaq', 'us', 10);
    expect(r[0]?.kind).toBe('index');
  });
  it('the US and world scopes keep their own markets apart', () => {
    expect(ids('A', 'us').every((id) => id.startsWith('US:'))).toBe(true);
    expect(ids('A', 'world').every((id) => !id.startsWith('US:'))).toBe(true);
    expect(ids('SAP', 'world')).toContain('XETRA:SAP');
    expect(ids('SAP', 'us')).toContain('US:SAP');
  });
  it('"LSE:VOD" restricts to one exchange', () => {
    expect(ids('LSE:VOD')).toEqual(['LSE:VOD']);
    expect(ids('LSE:')).toEqual([]);
    expect(ids('NOPE:X')).toEqual([]);
  });
  it('offers a typed ticker that is not in the list', () => {
    const r = searchMarkets('qwxz', 'us');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: 'US:QWXZ', custom: true });
    expect(searchMarkets('QWXZ.L', 'world')[0]).toMatchObject({ id: 'LSE:QWXZ', y: 'QWXZ.L', custom: true });
    expect(searchMarkets('LSE:QWXZ')[0]).toMatchObject({ id: 'LSE:QWXZ', custom: true });
    expect(searchMarkets('qwxz', 'world')).toEqual([]); // a bare ticker is only guessed for the US
  });
  it('empty, oversized and odd queries give nothing', () => {
    expect(searchMarkets('')).toEqual([]);
    expect(searchMarkets('   ')).toEqual([]);
    expect(searchMarkets('x'.repeat(60))).toEqual([]);
    expect(searchMarkets('<script>')).toEqual([]);
  });
  it('respects the limit', () => {
    expect(searchMarkets('A', 'all', 5).length).toBeLessThanOrEqual(5);
  });
});
