import { describe, expect, it } from 'vitest';
import type { CandleRow } from '../../shared/protocol';
import { BrokerError } from '../brokers/errors';
import type { CandleBackend } from '../brokers/types';
import { loadConfig } from '../config';
import { silentLogger } from '../util/log';
import { DAY_SEC } from '../util/time';
import { CandleService } from './candles';
import type { InstrumentRecord } from './instruments';

const rec = { id: 'NSE:RELIANCE', ticker: 'RELIANCE', exchange: 'NSE', kind: 'stock', token: '2885' } as unknown as InstrumentRecord;

// 2026-11-25 05:30 UTC — a Wednesday, 11:00 IST
let wall = Date.UTC(2026, 10, 25, 5, 30);
const clock = (): number => wall;
const nowSec = (): number => Math.floor(wall / 1000);

interface Call {
  base: string;
  from: number;
  to: number;
  startedAt: number;
}

/** a fake broker: one daily bar per UTC day inside [from, to] (a daily bar's time is its day's start), with a delay and an in-flight counter */
function fakeBackend(opts: { maxDays?: number; delayMs?: number; failWhen?: (c: Call, n: number) => boolean; native?: string[] } = {}): CandleBackend & { calls: Call[]; peak: number } {
  let inflight = 0;
  const b = {
    key: 'fake',
    native: opts.native ?? ['1m', '5m', '15m', '30m', '1h', '1d'],
    calls: [] as Call[],
    peak: 0,
    maxDays: () => opts.maxDays ?? 30,
    pace: async () => {},
    authFailed: () => {},
    async fetch(_r: InstrumentRecord, base: string, from: number, to: number): Promise<{ rows: CandleRow[]; dropped: number }> {
      const c: Call = { base, from, to, startedAt: Date.now() };
      b.calls.push(c);
      const n = b.calls.length;
      inflight++;
      b.peak = Math.max(b.peak, inflight);
      try {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        if (opts.failWhen?.(c, n)) throw new BrokerError('down', 'server');
        const rows: CandleRow[] = [];
        for (let t = Math.ceil(from / DAY_SEC) * DAY_SEC; t <= to; t += DAY_SEC) rows.push([t, 100, 101, 99, 100.5, 10]);
        return { rows, dropped: 0 };
      } finally {
        inflight--;
      }
    },
  };
  return b as unknown as CandleBackend & { calls: Call[]; peak: number };
}

const svc = (timing: Record<string, number> = {}): CandleService => new CandleService(loadConfig({} as NodeJS.ProcessEnv, { timing: { candleRetries: 0, candleRetryBaseMs: 1, ...timing } } as never), silentLogger, clock);
const times = (rows: CandleRow[]): number[] => rows.map((r) => r[0]);

describe('CandleService: chunks, cache and parallel fetching', () => {
  it('returns exactly the requested range, ascending and without duplicates, across several chunks', async () => {
    const s = svc();
    const be = fakeBackend({ maxDays: 10 });
    const from = nowSec() - 60 * DAY_SEC;
    const r = await s.get(be, rec, '1d', from, nowSec());
    expect(r.partial).toBeUndefined();
    const t = times(r.candles);
    expect(t).toEqual([...new Set(t)].sort((a, b) => a - b));
    expect(t[0]).toBeGreaterThanOrEqual(from);
    expect(t[t.length - 1]).toBeLessThanOrEqual(nowSec());
    expect(t.length).toBe(60); // one per day, none missing at a chunk boundary
    expect(be.calls.length).toBeGreaterThanOrEqual(7); // 60 days / 9-day chunks
  });

  it('a second request for the same chart a few seconds later only asks for the newest chunk again', async () => {
    const s = svc();
    const be = fakeBackend({ maxDays: 10 });
    const first = await s.get(be, rec, '1d', nowSec() - 60 * DAY_SEC, nowSec());
    const callsFirst = be.calls.length;
    wall += 7_000; // the second visit is seven seconds later: a different "now", a different `from`
    const second = await s.get(be, rec, '1d', nowSec() - 60 * DAY_SEC, nowSec());
    expect(be.calls.length - callsFirst).toBe(1); // only the live chunk (the cache for it is a few seconds)
    expect(s.cacheHits).toBeGreaterThanOrEqual(callsFirst - 1);
    expect(times(second.candles).slice(0, 55)).toEqual(times(first.candles).slice(0, 55).map((t) => t)); // same history (the window moved by 0 days here)
  });

  it('shares chunks between a 1h chart and the 4h chart made from them', async () => {
    const s = svc();
    const be = fakeBackend({ maxDays: 20 });
    await s.get(be, rec, '1h', nowSec() - 100 * DAY_SEC, nowSec());
    const n = be.calls.length;
    await s.get(be, rec, '4h', nowSec() - 100 * DAY_SEC, nowSec());
    expect(be.calls.length - n).toBeLessThanOrEqual(1); // at most the live chunk again
    expect(be.calls.every((c) => c.base === '1h')).toBe(true);
  });

  it('keeps the newest chunk fresh: once its few seconds are up it is asked for again, old chunks are not', async () => {
    const s = svc();
    const be = fakeBackend({ maxDays: 10 });
    await s.get(be, rec, '1d', nowSec() - 30 * DAY_SEC, nowSec());
    const n = be.calls.length;
    wall += 6_000;
    await s.get(be, rec, '1d', nowSec() - 30 * DAY_SEC, nowSec());
    expect(be.calls.length - n).toBe(1);
    wall += 2 * 3_600_000; // two hours on: still only the live chunk
    const m = be.calls.length;
    await s.get(be, rec, '1d', nowSec() - 30 * DAY_SEC, nowSec());
    expect(be.calls.length - m).toBe(1);
  });

  it('never cache-mixes two symbols or two brokers', async () => {
    const s = svc();
    const a = fakeBackend({ maxDays: 10 });
    const b = { ...fakeBackend({ maxDays: 10 }), key: 'other' } as unknown as ReturnType<typeof fakeBackend>;
    const other = { ...rec, id: 'NSE:TCS' } as InstrumentRecord;
    await s.get(a, rec, '1d', nowSec() - 30 * DAY_SEC, nowSec());
    const na = a.calls.length;
    await s.get(a, other, '1d', nowSec() - 30 * DAY_SEC, nowSec());
    expect(a.calls.length - na).toBe(na); // all over again for another symbol
    await s.get(b, rec, '1d', nowSec() - 30 * DAY_SEC, nowSec());
    expect(b.calls.length).toBe(na); // and for another broker
  });

  it('fetches several chunks at the same time, never more than candleConcurrency, and stays faster than one by one', async () => {
    const s = svc({ candleConcurrency: 3 });
    const be = fakeBackend({ maxDays: 10, delayMs: 60 });
    const t0 = Date.now();
    const r = await s.get(be, rec, '1d', nowSec() - 80 * DAY_SEC, nowSec());
    const took = Date.now() - t0;
    expect(r.candles.length).toBe(80);
    expect(be.peak).toBe(3);
    expect(took).toBeLessThan(be.calls.length * 60 * 0.7); // one by one would need calls × 60 ms
  });

  it('with candleConcurrency 1 it goes one chunk at a time, newest first', async () => {
    const s = svc({ candleConcurrency: 1 });
    const be = fakeBackend({ maxDays: 10, delayMs: 5 });
    await s.get(be, rec, '1d', nowSec() - 50 * DAY_SEC, nowSec());
    expect(be.peak).toBe(1);
    const starts = be.calls.map((c) => c.from);
    expect(starts).toEqual([...starts].sort((a, b) => b - a));
  });

  it('two requests at once for the same chart share one call per chunk', async () => {
    const s = svc();
    const be = fakeBackend({ maxDays: 10, delayMs: 30 });
    const [x, y] = await Promise.all([s.get(be, rec, '1d', nowSec() - 40 * DAY_SEC, nowSec()), s.get(be, rec, '1d', nowSec() - 40 * DAY_SEC, nowSec())]);
    expect(times(x.candles)).toEqual(times(y.candles));
    const distinct = new Set(be.calls.map((c) => `${c.from}|${c.to}`));
    expect(be.calls.length).toBe(distinct.size);
  });

  it('a chunk that fails makes the answer partial (never a guess), is not cached, and works next time', async () => {
    const s = svc();
    let failing = true;
    const be = fakeBackend({ maxDays: 10, failWhen: (c) => failing && c.to > nowSec() - 25 * DAY_SEC && c.to <= nowSec() - 12 * DAY_SEC });
    const r = await s.get(be, rec, '1d', nowSec() - 60 * DAY_SEC, nowSec());
    expect(r.partial).toBe(true);
    expect(r.candles.length).toBeGreaterThan(20); // the chunks that did arrive are returned
    expect(r.candles.length).toBeLessThan(60);
    failing = false;
    const r2 = await s.get(be, rec, '1d', nowSec() - 60 * DAY_SEC, nowSec());
    expect(r2.partial).toBeUndefined();
    expect(r2.candles.length).toBe(60);
  });

  it('stops asking when the broker keeps failing (two failures in a row), and says partial', async () => {
    const s = svc({ candleConcurrency: 1 });
    const be = fakeBackend({ maxDays: 5, failWhen: () => true });
    const r = await s.get(be, rec, '1d', nowSec() - 100 * DAY_SEC, nowSec());
    expect(r.partial).toBe(true);
    expect(r.candles).toEqual([]);
    expect(be.calls.length).toBe(2);
  });

  it('respects maxCandleChunks', async () => {
    const s = svc({ candleConcurrency: 2, maxCandleChunks: 4 });
    const be = fakeBackend({ maxDays: 3 });
    const r = await s.get(be, rec, '1d', nowSec() - 100 * DAY_SEC, nowSec());
    expect(be.calls.length).toBe(4);
    expect(r.partial).toBe(true);
  });

  it('answers an empty or backwards range without asking the broker', async () => {
    const s = svc();
    const be = fakeBackend();
    expect((await s.get(be, rec, '1d', nowSec() + 100, nowSec() + 200)).candles).toEqual([]);
    expect(be.calls.length).toBe(0);
  });

  it('every chunk call stays inside what the broker allows in one request', async () => {
    const s = svc();
    const be = fakeBackend({ maxDays: 7 });
    await s.get(be, rec, '1d', nowSec() - 90 * DAY_SEC, nowSec());
    for (const c of be.calls) expect(c.to - c.from).toBeLessThanOrEqual(7 * DAY_SEC);
  });
});
