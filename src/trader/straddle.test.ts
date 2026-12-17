import { describe, expect, it } from 'vitest';
import type { ChainRow } from '../../shared/protocol';
import type { Candle } from '../types';
import { atmStraddlePrice, expectedMove, lastSession, seriesStats, straddleSeries, withLive } from './straddle';

const c = (t: number, close: number): Candle => ({ t, o: close, h: close, l: close, c: close, v: 1 });
// 2025-12-29 03:45 UTC = 09:15 IST
const DAY1 = Date.UTC(2025, 11, 29, 3, 45) / 1000;
const DAY2 = Date.UTC(2025, 11, 30, 3, 45) / 1000;

describe('straddle series', () => {
  it('adds the two closes bar by bar, only where both legs traded', () => {
    const ce = [c(DAY1, 120), c(DAY1 + 300, 118), c(DAY1 + 600, 125)];
    const pe = [c(DAY1, 110), c(DAY1 + 600, 100), c(DAY1 + 900, 90)];
    expect(straddleSeries(ce, pe)).toEqual([
      { t: DAY1, v: 230 },
      { t: DAY1 + 600, v: 225 },
    ]);
  });
  it('rounds to paise, ignores bad bars and sorts by time', () => {
    const s = straddleSeries([c(DAY1 + 300, 100.123), c(DAY1, 99.9), c(DAY1 + 600, NaN)], [c(DAY1, 0.1), c(DAY1 + 300, 0.2), c(DAY1 + 600, 5)]);
    expect(s).toEqual([
      { t: DAY1, v: 100 },
      { t: DAY1 + 300, v: 100.32 },
    ]);
    expect(straddleSeries([], [c(DAY1, 1)])).toEqual([]);
  });
  it('keeps only the latest trading day (Indian time)', () => {
    const pts = [
      { t: DAY1, v: 1 },
      { t: DAY1 + 300, v: 2 },
      { t: DAY2, v: 3 },
      { t: DAY2 + 300, v: 4 },
    ];
    expect(lastSession(pts)).toEqual([pts[2], pts[3]]);
    expect(lastSession([])).toEqual([]);
  });
  it('a bar just before and just after midnight IST belong to different days', () => {
    const lateIst = Date.UTC(2025, 11, 29, 18, 29) / 1000; // 23:59 IST on the 29th
    const earlyIst = Date.UTC(2025, 11, 29, 18, 31) / 1000; // 00:01 IST on the 30th
    expect(lastSession([{ t: lateIst, v: 1 }, { t: earlyIst, v: 2 }])).toEqual([{ t: earlyIst, v: 2 }]);
  });
});

describe('the live point', () => {
  const base = [
    { t: DAY1, v: 230 },
    { t: DAY1 + 300, v: 228 },
  ];
  it('replaces the open bar, adds a new one, ignores the past and a missing price', () => {
    expect(withLive(base, 231.456, DAY1 + 330, 300)).toEqual([base[0], { t: DAY1 + 300, v: 231.46 }]);
    expect(withLive(base, 231, DAY1 + 650, 300)).toEqual([...base, { t: DAY1 + 600, v: 231 }]);
    expect(withLive(base, 231, DAY1 + 100, 300)).toEqual(base);
    expect(withLive(base, undefined, DAY1 + 650, 300)).toEqual(base);
    expect(withLive(base, NaN, DAY1 + 650, 300)).toEqual(base);
    expect(withLive([], 231, DAY1 + 10, 300)).toEqual([{ t: DAY1, v: 231 }]);
  });
  it('does not change the list it was given', () => {
    const copy = JSON.stringify(base);
    withLive(base, 300, DAY1 + 330, 300);
    expect(JSON.stringify(base)).toBe(copy);
  });
  it('a new day starts the line again', () => {
    expect(withLive(base, 240, DAY2 + 10, 300)).toEqual([{ t: DAY2, v: 240 }]);
  });
});

describe('numbers about the line', () => {
  it('open, last, change, high and low', () => {
    const s = seriesStats([{ t: 1, v: 200 }, { t: 2, v: 230 }, { t: 3, v: 190 }, { t: 4, v: 210 }]);
    expect(s).toEqual({ open: 200, last: 210, change: 10, changePct: 5, high: 230, low: 190 });
    expect(seriesStats([])).toBeNull();
  });
});

describe('the money straddle and the expected move', () => {
  const rows: ChainRow[] = [23900, 24000, 24100].map((strike) => ({ strike, ce: { id: `C${strike}`, lot: 75, tick: 0.05 }, pe: { id: `P${strike}`, lot: 75, tick: 0.05 } }));
  const px = (s: string): number | undefined => ({ C24000: 120, P24000: 110.5 })[s];
  it('is the call plus the put, once both have a price', () => {
    expect(atmStraddlePrice(rows, 1, px)).toBe(230.5);
    expect(atmStraddlePrice(rows, 0, px)).toBeUndefined();
    expect(atmStraddlePrice(rows, -1, px)).toBeUndefined();
    expect(atmStraddlePrice(rows, 9, px)).toBeUndefined();
  });
  it('the expected move is that price, in points and as a share of the price', () => {
    expect(expectedMove(230.5, 24000)).toEqual({ pts: 230.5, pct: 0.96 });
    expect(expectedMove(undefined, 24000)).toBeUndefined();
    expect(expectedMove(230, 0)).toBeUndefined();
  });
});
