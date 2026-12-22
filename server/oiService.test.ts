import { describe, expect, it } from 'vitest';
import type { FnoChain, OiLeg } from '../shared/protocol';
import type { InstrumentRecord } from './angel/instruments';
import type { OiRequest, OiSource, SymbolMaster } from './brokers/types';
import { OiEmptyError, OiService, centreRow, strikeWindow } from './oiService';

const strikes = Array.from({ length: 41 }, (_, i) => 24000 + i * 50); // 24000 … 26000
const leg = (id: string): { id: string; lot: number; tick: number } => ({ id, lot: 75, tick: 0.05 });
const chain: FnoChain = {
  underlying: 'NIFTY',
  kind: 'index',
  spot: 'NSE:NIFTY',
  expiry: '2026-12-31',
  expiries: ['2026-12-31'],
  fut: leg('NFO:NIFTY31DEC26FUT'),
  rows: strikes.map((k) => ({ strike: k, ce: leg(`NFO:NIFTY31DEC26${k}CE`), pe: leg(`NFO:NIFTY31DEC26${k}PE`) })),
};
const rec = (id: string): InstrumentRecord => ({ id, ticker: id, exchange: id.startsWith('NFO') ? 'NFO' : 'NSE', exchangeType: id.startsWith('NFO') ? 2 : 1, token: `T-${id}`, tradingSymbol: id.split(':')[1] }) as unknown as InstrumentRecord;
const master: SymbolMaster = { resolve: (id) => rec(id), search: () => [] };

function source(maxContracts: number, answer: (r: OiRequest) => Map<string, OiLeg>, delayMs = 0): OiSource & { calls: OiRequest[] } {
  const calls: OiRequest[] = [];
  return {
    maxContracts,
    calls,
    async read(r) {
      calls.push(r);
      if (delayMs) await new Promise((x) => setTimeout(x, delayMs));
      return answer(r);
    },
  };
}
const everything = (r: OiRequest): Map<string, OiLeg> => new Map(r.recs.map((x, i) => [x.id, { oi: 1000 + i, prev: 900 + i }]));

describe('centreRow and strikeWindow', () => {
  it('finds the row nearest the price, the middle one without a price', () => {
    expect(strikes[centreRow(chain.rows, 24980)]).toBe(25000);
    expect(strikes[centreRow(chain.rows, 24974)]).toBe(24950);
    expect(centreRow(chain.rows, undefined)).toBe(20);
    expect(centreRow(chain.rows, -5)).toBe(20);
    expect(centreRow([], 100)).toBe(-1);
  });
  it('takes the asked strikes each side, fewer when the broker cannot hold them, clamped at the ends', () => {
    expect(strikeWindow(41, 20, 5, 600, true)).toEqual({ from: 15, to: 25 });
    expect(strikeWindow(41, 20, 100, 600, true)).toEqual({ from: 0, to: 40 });
    // 31 contracts = the future + 15 strikes × 2 → 7 each side of the centre
    expect(strikeWindow(41, 20, 40, 31, true)).toEqual({ from: 13, to: 27 });
    expect(strikeWindow(41, 2, 10, 600, true)).toEqual({ from: 0, to: 12 });
    expect(strikeWindow(0, -1, 10, 600, true).to).toBeLessThan(0);
    expect(strikeWindow(41, 20, 40, 1, false)).toEqual({ from: 20, to: 20 }); // never less than the centre strike itself
  });
});

describe('OiService', () => {
  it('asks for the future and the strikes around the money, nearest first, and answers in strike order', async () => {
    const src = source(600, everything);
    const svc = new OiService(15_000);
    const r = await svc.get({ broker: 'upstox', source: src, master, chain, centre: 25000, strikes: 3 });
    expect(src.calls).toHaveLength(1);
    const asked = src.calls[0];
    expect(asked.recs[0].id).toBe('NFO:NIFTY31DEC26FUT');
    expect(asked.recs.slice(1, 3).map((x) => x.id)).toEqual(['NFO:NIFTY31DEC2625000CE', 'NFO:NIFTY31DEC2625000PE']); // the money strike first
    expect(asked.recs).toHaveLength(1 + 7 * 2);
    expect(asked.spot?.id).toBe('NSE:NIFTY');
    expect(asked.underlying).toBe('NIFTY');
    expect(asked.expiry).toBe('2026-12-31');
    expect(r.rows.map((x) => x.strike)).toEqual([24850, 24900, 24950, 25000, 25050, 25100, 25150]);
    expect(r.fut?.oi).toBe(1000);
    expect(r.partial).toBe(true);
    expect(r.hasPrev).toBe(true);
    expect(r.broker).toBe('upstox');
    expect(r.underlying).toBe('NIFTY');
  });

  it('is not partial when every strike was asked for', async () => {
    const r = await new OiService(1000).get({ broker: 'angel', source: source(600, everything), master, chain, centre: 25000, strikes: 150 });
    expect(r.partial).toBeUndefined();
    expect(r.rows).toHaveLength(41);
  });

  it('a small broker limit shrinks the window (Groww: one contract per request)', async () => {
    const src = source(31, everything);
    const r = await new OiService(1000).get({ broker: 'groww', source: src, master, chain, centre: 25000, strikes: 40 });
    expect(src.calls[0].recs).toHaveLength(31);
    expect(r.rows).toHaveLength(15);
    expect(r.partial).toBe(true);
  });

  it('leaves out strikes the broker did not answer for, keeps the rest', async () => {
    const src = source(600, (r) => new Map(r.recs.filter((x) => x.id.endsWith('25000CE') || x.id.endsWith('25050PE')).map((x) => [x.id, { oi: 5 }])));
    const r = await new OiService(1000).get({ broker: 'kotak', source: src, master, chain, centre: 25000, strikes: 5 });
    expect(r.rows).toEqual([
      { strike: 25000, ce: { oi: 5 } },
      { strike: 25050, pe: { oi: 5 } },
    ]);
    expect(r.fut).toBeUndefined();
    expect(r.hasPrev).toBe(false);
  });

  it('says so when the broker had nothing at all', async () => {
    const svc = new OiService(1000);
    await expect(svc.get({ broker: 'angel', source: source(600, () => new Map()), master, chain, centre: 25000, strikes: 5 })).rejects.toBeInstanceOf(OiEmptyError);
    await expect(svc.get({ broker: 'angel', source: source(600, everything), master, chain: { ...chain, rows: [] }, strikes: 5 })).rejects.toBeInstanceOf(OiEmptyError);
  });

  it('reuses an answer for a few seconds, then asks again', async () => {
    let t = 1_000_000;
    const src = source(600, everything);
    const svc = new OiService(15_000, () => t);
    const ask = { broker: 'angel' as const, source: src, master, chain, centre: 25000, strikes: 4 };
    await svc.get(ask);
    t += 14_000;
    await svc.get(ask);
    expect(src.calls).toHaveLength(1);
    t += 2_000;
    await svc.get(ask);
    expect(src.calls).toHaveLength(2);
  });

  it('visitors who ask at the same moment share one broker call; other chains, brokers and windows do not share', async () => {
    const src = source(600, everything, 20);
    const svc = new OiService(15_000);
    const ask = { broker: 'upstox' as const, source: src, master, chain, centre: 25000, strikes: 4 };
    await Promise.all([svc.get(ask), svc.get(ask), svc.get(ask)]);
    expect(src.calls).toHaveLength(1);
    await svc.get({ ...ask, broker: 'groww' });
    await svc.get({ ...ask, strikes: 6 });
    await svc.get({ ...ask, chain: { ...chain, expiry: '2027-01-28' } });
    expect(src.calls).toHaveLength(4);
  });

  it('a failed call is not cached and does not stay "in flight"', async () => {
    let fail = true;
    const src = source(600, (r) => {
      if (fail) throw new Error('down');
      return everything(r);
    });
    const svc = new OiService(15_000);
    const ask = { broker: 'angel' as const, source: src, master, chain, centre: 25000, strikes: 4 };
    await expect(svc.get(ask)).rejects.toThrow('down');
    fail = false;
    expect((await svc.get(ask)).rows.length).toBeGreaterThan(0);
  });

  it('works for a chain with no future and no spot', async () => {
    const src = source(600, everything);
    const bare: FnoChain = { ...chain, fut: undefined, spot: undefined };
    const r = await new OiService(1000).get({ broker: 'angel', source: src, master, chain: bare, strikes: 2 });
    expect(src.calls[0].spot).toBeUndefined();
    expect(src.calls[0].recs.every((x) => x.id.endsWith('CE') || x.id.endsWith('PE'))).toBe(true);
    expect(r.fut).toBeUndefined();
    expect(r.rows).toHaveLength(5);
  });

  it('never fakes a mid-day baseline for Angel One when previous-close OI is still loading, and reports broker prevSource once available', async () => {
    let t = Date.UTC(2026, 11, 21, 5, 30); // 11:00 IST
    let withPrev = false;
    const src = source(600, (r) => new Map(r.recs.map((x) => [x.id, withPrev ? { oi: 1250, prev: 1000 } : { oi: 1000 }])));
    const svc = new OiService(10_000, () => t);
    const ask = { broker: 'angel' as const, source: src, master, chain, centre: 25000, strikes: 1 };

    // Without broker previous-close OI, Angel stays honest (hasPrev: false) and caches only briefly (3s)
    const r1 = await svc.get(ask);
    expect(r1.hasPrev).toBe(false);
    expect(r1.prevSource).toBeUndefined();

    // Once real broker previous-close OI arrives after 3s, returns full-day change immediately
    t += 4_000;
    withPrev = true;
    const r2 = await svc.get(ask);
    expect(r2.hasPrev).toBe(true);
    expect(r2.prevSource).toBe('broker');
    expect(r2.prevPartial).toBeUndefined();
    expect(r2.rows[1].ce).toEqual({ oi: 1250, prev: 1000 });
  });

  it('marks Angel One OI as prevPartial and keeps short 3s cache until all strikes have previous-close OI', async () => {
    let t = Date.UTC(2026, 11, 21, 5, 30);
    let fillAll = false;
    const src = source(600, (r) =>
      new Map(r.recs.map((x, i) => [x.id, fillAll || i === 0 ? { oi: 1250, prev: 1000 } : { oi: 1000 }])),
    );
    const svc = new OiService(10_000, () => t);
    const ask = { broker: 'angel' as const, source: src, master, chain, centre: 25000, strikes: 1 };

    const r1 = await svc.get(ask);
    expect(r1.hasPrev).toBe(true);
    expect(r1.prevSource).toBe('broker');
    expect(r1.prevPartial).toBe(true);

    // After 4s (>3s warming TTL, <10s full TTL), refreshes and clears prevPartial once all legs are synced
    t += 4_000;
    fillAll = true;
    const r2 = await svc.get(ask);
    expect(r2.hasPrev).toBe(true);
    expect(r2.prevPartial).toBeUndefined();
  });

  it('tracks an intraday session baseline for Kotak Neo when quotes omit previous-close OI and resets on a new IST day', async () => {
    let t = Date.UTC(2026, 11, 21, 5, 30); // 11:00 IST
    let oiVal = 1000;
    const src = source(600, (r) => new Map(r.recs.map((x) => [x.id, { oi: oiVal }])));
    const svc = new OiService(10_000, () => t);
    const ask = { broker: 'kotak' as const, source: src, master, chain, centre: 25000, strikes: 1 };

    const r1 = await svc.get(ask);
    expect(r1.hasPrev).toBe(false);

    t += 15_000;
    oiVal = 1250;
    const r2 = await svc.get(ask);
    expect(r2.hasPrev).toBe(true);
    expect(r2.prevSource).toBe('session');
    expect(r2.baselineAt).toBe(Date.UTC(2026, 11, 21, 5, 30));
    expect(r2.rows[1].ce).toEqual({ oi: 1250, prev: 1000 });

    t = Date.UTC(2026, 11, 22, 4, 0); // next IST day
    oiVal = 2000;
    const r3 = await svc.get(ask);
    expect(r3.hasPrev).toBe(false);
    expect(r3.prevSource).toBeUndefined();
  });
});
