import { describe, expect, it } from 'vitest';
import {
  DerivativeBook,
  contractId,
  expiryCode,
  istDateOfEpoch,
  mergeSearch,
  parseContractId,
  parseExpiryText,
  strikeText,
  todayIst,
  type RawContract,
} from './derivatives';

const NOW = Date.parse('2025-01-10T06:00:00Z'); // 11:30 IST, Friday 10 Jan 2025

const c = (o: Partial<RawContract> & Pick<RawContract, 'underlying' | 'expiry' | 'kind'>): RawContract => ({ token: `${o.underlying}-${o.expiry}-${o.kind}-${o.strike ?? ''}`, tradingSymbol: 'X', lotSize: 25, tickSize: 0.05, ...o });

function sample(): DerivativeBook {
  const b = new DerivativeBook(() => NOW);
  for (const expiry of ['2025-01-16', '2025-01-23', '2025-01-30', '2025-02-27']) {
    for (const strike of [22000, 22500, 23000]) {
      b.add(c({ underlying: 'NIFTY', expiry, kind: 'CE', strike, index: true }));
      b.add(c({ underlying: 'NIFTY', expiry, kind: 'PE', strike, index: true }));
    }
  }
  b.add(c({ underlying: 'NIFTY', expiry: '2025-01-30', kind: 'FUT', index: true }));
  b.add(c({ underlying: 'NIFTY', expiry: '2025-02-27', kind: 'FUT', index: true }));
  b.add(c({ underlying: 'NIFTY', expiry: '2025-03-27', kind: 'FUT', index: true }));
  b.add(c({ underlying: 'NIFTY', expiry: '2025-04-24', kind: 'FUT', index: true }));
  b.add(c({ underlying: 'BANKNIFTY', expiry: '2025-01-30', kind: 'FUT', lotSize: 15 }));
  b.add(c({ underlying: 'BANKNIFTY', expiry: '2025-01-30', kind: 'CE', strike: 49000, lotSize: 15 }));
  b.add(c({ underlying: 'RELIANCE', expiry: '2025-01-30', kind: 'FUT', lotSize: 250 }));
  b.add(c({ underlying: 'RELIANCE', expiry: '2025-01-30', kind: 'CE', strike: 1250, lotSize: 250 }));
  b.add(c({ underlying: 'RELIANCE', expiry: '2025-01-30', kind: 'PE', strike: 1250, lotSize: 250 }));
  b.add(c({ underlying: 'RELIANCE', expiry: '2025-01-30', kind: 'CE', strike: 1252.5, lotSize: 250 }));
  b.add(c({ underlying: 'M&M', expiry: '2025-01-30', kind: 'FUT', lotSize: 700 }));
  b.add(c({ underlying: 'RELIANCE', expiry: '2024-12-26', kind: 'FUT', lotSize: 250 })); // already expired
  return b;
}

describe('dates', () => {
  it('reads the expiry spellings brokers use', () => {
    for (const t of ['30JAN2025', '30-Jan-2025', '30 JAN 25', '30JAN25', '2025-01-30', '30/01/2025', '20250130', '2025-01-30T00:00:00']) expect(parseExpiryText(t)).toBe('2025-01-30');
    for (const t of ['', 'soon', '31FEB2025', '2025-13-01', '0000-00-00', '30XYZ2025']) expect(parseExpiryText(t)).toBeUndefined();
  });
  it('turns a timestamp into the Indian calendar date, in seconds or milliseconds', () => {
    expect(istDateOfEpoch(Date.parse('2025-01-29T18:30:00Z'))).toBe('2025-01-30'); // IST midnight
    expect(istDateOfEpoch(Date.parse('2025-01-30T10:00:00Z') / 1000)).toBe('2025-01-30'); // 15:30 IST, in seconds
    expect(istDateOfEpoch(0)).toBeUndefined();
    expect(istDateOfEpoch(NaN)).toBeUndefined();
  });
  it('knows today in India', () => {
    expect(todayIst(Date.parse('2025-01-10T20:00:00Z'))).toBe('2025-01-11'); // already after midnight in Mumbai
    expect(todayIst(NOW)).toBe('2025-01-10');
  });
  it('formats ids', () => {
    expect(expiryCode('2025-01-30')).toBe('30JAN25');
    expect(strikeText(24000)).toBe('24000');
    expect(strikeText(152.5)).toBe('152.5');
    expect(strikeText(152.504)).toBe('152.5');
  });
});

describe('contract ids', () => {
  const cases = [
    { underlying: 'NIFTY', expiry: '2025-12-30', kind: 'FUT' as const, id: 'NFO:NIFTY30DEC25FUT' },
    { underlying: 'NIFTY', expiry: '2025-12-30', kind: 'CE' as const, strike: 24000, id: 'NFO:NIFTY30DEC2524000CE' },
    { underlying: 'M&M', expiry: '2025-03-27', kind: 'PE' as const, strike: 1450, id: 'NFO:M&M27MAR251450PE' },
    { underlying: 'BAJAJ-AUTO', expiry: '2025-01-30', kind: 'CE' as const, strike: 9000, id: 'NFO:BAJAJ-AUTO30JAN259000CE' },
    { underlying: 'RELIANCE', expiry: '2025-01-30', kind: 'CE' as const, strike: 1252.5, id: 'NFO:RELIANCE30JAN251252.5CE' },
  ];
  for (const k of cases) {
    it(`${k.id} builds and parses back`, () => {
      expect(contractId(k)).toBe(k.id);
      expect(parseContractId(k.id)).toEqual({ exchange: 'NFO', underlying: k.underlying, expiry: k.expiry, kind: k.kind, ...(k.strike ? { strike: k.strike } : {}) });
    });
  }
  it('supports BFO ids for SENSEX / BANKEX options and futures', () => {
    expect(contractId({ exchange: 'BFO', underlying: 'SENSEX', expiry: '2026-12-31', kind: 'CE', strike: 72700 })).toBe('BFO:SENSEX31DEC2672700CE');
    expect(parseContractId('BFO:SENSEX31DEC2672700CE')).toEqual({ exchange: 'BFO', underlying: 'SENSEX', expiry: '2026-12-31', kind: 'CE', strike: 72700 });
    expect(parseContractId('BFO:BANKEX31DEC26FUT')).toEqual({ exchange: 'BFO', underlying: 'BANKEX', expiry: '2026-12-31', kind: 'FUT' });
  });
  it('supports MCX commodity ids, ordering after indices, and attaches nearest live future when option expiry differs', () => {
    expect(contractId({ exchange: 'MCX', underlying: 'CRUDEOILM', expiry: '2027-01-15', kind: 'CE', strike: 8550 })).toBe('MCX:CRUDEOILM15JAN278550CE');
    expect(parseContractId('MCX:CRUDEOILM15JAN278550CE')).toEqual({ exchange: 'MCX', underlying: 'CRUDEOILM', expiry: '2027-01-15', kind: 'CE', strike: 8550 });
    const b = new DerivativeBook(() => Date.parse('2026-12-23T05:00:00Z'));
    b.add({ underlying: 'RELIANCE', expiry: '2026-12-29', kind: 'FUT', token: '1', tradingSymbol: 'RELIANCE26DECFUT', lotSize: 250, tickSize: 0.05 });
    b.add({ underlying: 'NIFTY', expiry: '2026-12-29', kind: 'FUT', token: '2', tradingSymbol: 'NIFTY26DECFUT', lotSize: 65, tickSize: 0.05, index: true });
    b.add({ underlying: 'CRUDEOILM', expiry: '2027-01-15', kind: 'CE', strike: 8550, token: '3', tradingSymbol: 'CRUDEOILM15JAN278550CE', lotSize: 10, tickSize: 0.05, exchange: 'MCX' });
    b.add({ underlying: 'CRUDEOILM', expiry: '2027-01-19', kind: 'FUT', token: '4', tradingSymbol: 'CRUDEOILM19JAN27FUT', lotSize: 10, tickSize: 1, exchange: 'MCX' });
    b.add({ underlying: 'GOLD', expiry: '2027-02-05', kind: 'FUT', token: '5', tradingSymbol: 'GOLD05FEB27FUT', lotSize: 1, tickSize: 1, exchange: 'MCX' });
    // Indices first, then MCX commodities (GOLD before CRUDEOILM), then shares
    expect(b.underlyings('', 10).map((u) => u.name)).toEqual(['NIFTY', 'GOLD', 'CRUDEOILM', 'RELIANCE']);
    // Option expiry (2027-01-15) gets the nearest live future (2027-01-19) attached for ATM centering
    const ch = b.chain('CRUDEOILM', '2027-01-15')!;
    expect(ch.fut?.id).toBe('MCX:CRUDEOILM19JAN27FUT');
    expect(ch.rows[0].ce?.id).toBe('MCX:CRUDEOILM15JAN278550CE');
    expect(b.resolve('MCX:CRUDEOILM15JAN278550CE')?.exchangeType).toBe(5);
  });
  it('rejects text that is not a contract', () => {
    for (const t of ['NSE:RELIANCE', 'NFO:NIFTY', 'NFO:NIFTY31FEB25FUT', 'NFO:NIFTY30DEC250CE', 'NFO:30DEC25FUT', '']) expect(parseContractId(t)).toBeNull();
  });
});

describe('DerivativeBook', () => {
  it('stores contracts, ignores a second row for the same contract and counts the unusable ones', () => {
    const b = new DerivativeBook(() => NOW);
    expect(b.add(c({ underlying: 'NIFTY', expiry: '2025-01-30', kind: 'FUT' }))).toBe(true);
    expect(b.add(c({ underlying: 'NIFTY', expiry: '2025-01-30', kind: 'FUT', token: 'other' }))).toBe(false); // duplicate: first wins
    expect(b.resolve('NFO:NIFTY30JAN25FUT')?.token).toBe('NIFTY-2025-01-30-FUT-');
    expect(b.size).toBe(1);
    expect(b.skipped).toBe(0);
    expect(b.add(c({ underlying: 'NIFTY', expiry: '2025-01-30', kind: 'CE' }))).toBe(false); // option without a strike
    expect(b.add(c({ underlying: 'NIFTY', expiry: '30JAN2025', kind: 'FUT' }))).toBe(false); // expiry not normalised
    expect(b.add(c({ underlying: 'NIFTY', expiry: '2025-01-30', kind: 'FUT', token: '' }))).toBe(false);
    expect(b.add(c({ underlying: 'NIFTY', expiry: '2025-01-30', kind: 'FUT', lotSize: 0 }))).toBe(false);
    expect(b.add(c({ underlying: '', expiry: '2025-01-30', kind: 'FUT' }))).toBe(false);
    expect(b.skipped).toBe(5);
  });

  it('builds the record the hub, candles and streams use', () => {
    const b = sample();
    const fut = b.resolve('NFO:NIFTY30JAN25FUT')!;
    expect(fut).toMatchObject({ id: 'NFO:NIFTY30JAN25FUT', exchange: 'NFO', kind: 'future', exchangeType: 2, lotSize: 25, tickSize: 0.05, name: 'NIFTY 30 Jan 2025 FUT', deriv: { underlying: 'NIFTY', expiry: '2025-01-30' } });
    const opt = b.resolve('NFO:NIFTY30JAN2522500PE')!;
    expect(opt).toMatchObject({ kind: 'option', name: 'NIFTY 30 Jan 2025 22500 PE', deriv: { underlying: 'NIFTY', expiry: '2025-01-30', strike: 22500, right: 'PE' } });
    expect(b.resolve('NFO:RELIANCE30JAN251252.5CE')?.deriv?.strike).toBe(1252.5);
    expect(b.resolve('NFO:M&M30JAN25FUT')?.lotSize).toBe(700);
  });

  it('does not resolve what is unknown or already expired', () => {
    const b = sample();
    expect(b.resolve('NFO:NIFTY30JAN2599999CE')).toBeUndefined();
    expect(b.resolve('NFO:NOSUCH30JAN25FUT')).toBeUndefined();
    expect(b.resolve('NFO:RELIANCE26DEC24FUT')).toBeUndefined(); // stored, but past
    expect(b.resolve('NSE:RELIANCE')).toBeUndefined();
  });

  it('remembers opened contracts by stream key', () => {
    const b = sample();
    expect(b.bySeen(2, 'NIFTY-2025-01-30-FUT-')).toBeUndefined();
    const r = b.resolve('NFO:NIFTY30JAN25FUT')!;
    expect(b.bySeen(2, r.token)).toBe(r.id === 'NFO:NIFTY30JAN25FUT' ? b.bySeen(2, r.token) : undefined);
    expect(b.bySeen(2, r.token)?.id).toBe('NFO:NIFTY30JAN25FUT');
    expect(b.bySeen(1, r.token)).toBeUndefined();
  });

  it('resolves raw broker trading symbols (Kotak style) back to canonical ids and lot sizes', () => {
    const b = new DerivativeBook(() => Date.parse('2026-12-22T05:00:00Z'));
    b.add({
      underlying: 'NIFTY',
      expiry: '2026-12-29',
      kind: 'CE',
      strike: 26400,
      token: '51234',
      tradingSymbol: 'NIFTY26DEC26400CE',
      lotSize: 65,
      tickSize: 0.05,
      index: true,
    });
    b.add({
      underlying: 'RELIANCE',
      expiry: '2026-12-29',
      kind: 'FUT',
      token: '8888',
      tradingSymbol: 'RELIANCE26DECFUT',
      lotSize: 500,
      tickSize: 0.05,
      exchange: 'BFO',
    });
    // NFO supersedes BFO for the same underlying
    b.add({
      underlying: 'RELIANCE',
      expiry: '2026-12-29',
      kind: 'FUT',
      token: '9999',
      tradingSymbol: 'RELIANCE26DECFUT',
      lotSize: 500,
      tickSize: 0.05,
      exchange: 'NFO',
    });
    b.add({
      underlying: 'NIFTY',
      expiry: '2026-12-21',
      kind: 'PE',
      strike: 25000,
      token: '40000',
      tradingSymbol: 'NIFTY26D2125000PE',
      lotSize: 65,
      tickSize: 0.05,
      index: true,
    });

    const hit = b.byTradingSymbol('nifty26dec26400ce');
    expect(hit).toMatchObject({ id: 'NFO:NIFTY29DEC2626400CE', lotSize: 65, token: '51234', deriv: { expiry: '2026-12-29', strike: 26400, right: 'CE' } });
    expect(b.bySeen(2, '51234')?.id).toBe('NFO:NIFTY29DEC2626400CE');
    // Canonical ticker without NFO: prefix also resolves
    expect(b.byTradingSymbol('NIFTY29DEC2626400CE')?.id).toBe('NFO:NIFTY29DEC2626400CE');
    // Superseded BFO contract resolves to the NFO winner
    expect(b.byTradingSymbol('RELIANCE26DECFUT')).toMatchObject({ id: 'NFO:RELIANCE29DEC26FUT', token: '9999', exchange: 'NFO' });
    // Expired contract does not resolve
    expect(b.byTradingSymbol('NIFTY26D2125000PE')).toBeUndefined();
  });

  it('lists live expiries nearest first', () => {
    const b = sample();
    expect(b.expiries('NIFTY')).toEqual(['2025-01-16', '2025-01-23', '2025-01-30', '2025-02-27', '2025-03-27', '2025-04-24']);
    expect(b.expiries('RELIANCE')).toEqual(['2025-01-30']); // the December one is gone
    expect(b.expiries('NOPE')).toEqual([]);
  });

  it('builds a chain: nearest expiry by default, strikes ascending, the future of that expiry', () => {
    const b = sample();
    const ch = b.chain('NIFTY', undefined, (n) => (n === 'NIFTY' ? 'NSE:NIFTY' : undefined))!;
    expect(ch).toMatchObject({ underlying: 'NIFTY', kind: 'index', spot: 'NSE:NIFTY', expiry: '2025-01-16' });
    expect(ch.fut).toBeUndefined(); // a weekly expiry has no future
    expect(ch.rows.map((r) => r.strike)).toEqual([22000, 22500, 23000]);
    expect(ch.rows[1]).toEqual({ strike: 22500, ce: { id: 'NFO:NIFTY16JAN2522500CE', lot: 25, tick: 0.05 }, pe: { id: 'NFO:NIFTY16JAN2522500PE', lot: 25, tick: 0.05 } });
    const m = b.chain('nifty', '2025-01-30')!;
    expect(m.fut).toEqual({ id: 'NFO:NIFTY30JAN25FUT', lot: 25, tick: 0.05 });
    expect(m.expiries.length).toBe(6);
    expect(m.spot).toBeUndefined();
  });

  it('returns undefined for an unknown underlying, a past expiry or an expiry that is not listed', () => {
    const b = sample();
    expect(b.chain('NOPE', undefined)).toBeUndefined();
    expect(b.chain('RELIANCE', '2024-12-26')).toBeUndefined();
    expect(b.chain('NIFTY', '2025-01-17')).toBeUndefined();
  });

  it('a chain row can have only one side, and strikes with decimals sort in order', () => {
    const b = sample();
    const rows = b.chain('RELIANCE', undefined)!.rows;
    expect(rows.map((r) => r.strike)).toEqual([1250, 1252.5]);
    expect(rows[1].pe).toBeUndefined();
    expect(rows[1].ce?.id).toBe('NFO:RELIANCE30JAN251252.5CE');
  });

  it('lists the underlyings: indices first in market order, then shares A–Z; a filter narrows; expired-only ones are hidden', () => {
    const b = sample();
    b.add(c({ underlying: 'OLDCO', expiry: '2024-11-28', kind: 'FUT' }));
    expect(b.underlyings('', 50).map((u) => u.name)).toEqual(['NIFTY', 'BANKNIFTY', 'M&M', 'RELIANCE']);
    const n = b.underlyings('nifty', 50, (x) => `NSE:${x}`);
    expect(n.map((u) => u.name)).toEqual(['NIFTY', 'BANKNIFTY']);
    expect(n[0]).toMatchObject({ kind: 'index', spot: 'NSE:NIFTY', lotSize: 25, expiries: 6 });
    expect(b.underlyings('rel', 50)[0]).toMatchObject({ name: 'RELIANCE', kind: 'stock', lotSize: 250, expiries: 1 });
    expect(b.underlyings('', 2).length).toBe(2);
  });

  describe('search', () => {
    const ids = (b: DerivativeBook, q: string, lim = 20): string[] => b.search(q, lim).map((h) => h.id);
    it('a bare name lists its next three futures', () => {
      expect(ids(sample(), 'nifty')).toEqual(['NFO:NIFTY30JAN25FUT', 'NFO:NIFTY27FEB25FUT', 'NFO:NIFTY27MAR25FUT']); // three, not four
      expect(ids(sample(), 'nif')).toEqual(['NFO:NIFTY30JAN25FUT', 'NFO:NIFTY27FEB25FUT', 'NFO:NIFTY27MAR25FUT']); // a prefix works too (BANKNIFTY does not start with it)
      expect(ids(sample(), 'bank')).toEqual(['NFO:BANKNIFTY30JAN25FUT']);
      expect(ids(sample(), 'ifty')).toEqual([]); // names are matched from the start, like tickers
      expect(ids(sample(), 'reliance')).toEqual(['NFO:RELIANCE30JAN25FUT']);
    });
    it('a strike gives the CE and PE of the nearest expiry that lists it; one side narrows it', () => {
      expect(ids(sample(), 'nifty 22500')).toEqual(['NFO:NIFTY16JAN2522500CE', 'NFO:NIFTY16JAN2522500PE']);
      expect(ids(sample(), 'nifty 22500 pe')).toEqual(['NFO:NIFTY16JAN2522500PE']);
      expect(ids(sample(), 'NIFTY22500CE')).toEqual(['NFO:NIFTY16JAN2522500CE']);
      expect(ids(sample(), 'nifty 22500 put')).toEqual(['NFO:NIFTY16JAN2522500PE']);
      expect(ids(sample(), 'reliance 1252.5 call')).toEqual(['NFO:RELIANCE30JAN251252.5CE']);
    });
    it('a month narrows the expiry', () => {
      expect(ids(sample(), 'nifty feb 22500 ce')).toEqual(['NFO:NIFTY27FEB2522500CE']);
      expect(ids(sample(), 'nifty feb25 fut')).toEqual(['NFO:NIFTY27FEB25FUT']);
      expect(ids(sample(), 'nifty dec fut')).toEqual([]); // no December contract is listed
    });
    it('FUT with a strike still means futures', () => {
      expect(ids(sample(), 'nifty 22500 fut')[0]).toBe('NFO:NIFTY30JAN25FUT');
    });
    it('a side without a strike lists nothing (that is the chain\'s job)', () => {
      expect(ids(sample(), 'nifty ce')).toEqual([]);
    });
    it('finds a pasted id, with or without the NFO: prefix, and nothing for junk', () => {
      expect(ids(sample(), 'NIFTY30JAN2522500CE')).toEqual(['NFO:NIFTY30JAN2522500CE']);
      expect(ids(sample(), 'nfo:nifty30jan25fut')).toEqual(['NFO:NIFTY30JAN25FUT']);
      expect(ids(sample(), 'NFO:NIFTY30JAN2599999CE')).toEqual([]);
      expect(ids(sample(), 'zzz')).toEqual([]);
      expect(ids(sample(), '')).toEqual([]);
      expect(ids(sample(), 'x'.repeat(65))).toEqual([]);
      expect(ids(sample(), 'nifty bank 22500')).toEqual([]);
    });
    it('respects the limit and returns the public shape with the contract identity', () => {
      expect(ids(sample(), 'nifty', 2).length).toBe(2);
      const h = sample().search('nifty 22500 ce')[0];
      expect(h).toMatchObject({ exchange: 'NFO', kind: 'option', lotSize: 25, deriv: { underlying: 'NIFTY', strike: 22500, right: 'CE', expiry: '2025-01-16' } });
      expect(Object.keys(h).sort()).toEqual(['deriv', 'exchange', 'id', 'kind', 'lotSize', 'name', 'ticker', 'tickSize', 'token'].sort());
    });
  });
});

describe('mergeSearch', () => {
  const cash = ['NSE:A', 'NSE:B', 'NSE:C', 'NSE:D'].map((id) => ({ id }) as never);
  const der = ['NFO:A1', 'NFO:A2', 'NFO:A3', 'NFO:A4'].map((id) => ({ id }) as never);
  const ids = (l: Array<{ id: string }>): string[] => l.map((x) => x.id);
  it('keeps shares first for a plain name and adds at most three contracts', () => {
    expect(ids(mergeSearch(cash, der, 'nif', 6))).toEqual(['NSE:A', 'NSE:B', 'NSE:C', 'NFO:A1', 'NFO:A2', 'NFO:A3']);
    expect(ids(mergeSearch(cash, der, 'nif', 20))).toEqual(['NSE:A', 'NSE:B', 'NSE:C', 'NSE:D', 'NFO:A1', 'NFO:A2', 'NFO:A3']);
  });
  it('puts contracts first for a query that looks like one', () => {
    for (const q of ['nifty 22500', 'nifty ce', 'NFO:NIFTY', 'nifty fut', 'NIFTY22500CE']) expect(ids(mergeSearch(cash, der, q, 5))[0]).toBe('NFO:A1');
  });
  it('is the cash list untouched when there are no contracts', () => {
    expect(mergeSearch(cash, [], 'x', 3)).toBe(cash);
  });
});
