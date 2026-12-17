import { describe, expect, it } from 'vitest';
import { alignCompare, compareChangePct, rebaseCompare } from './compare';

const H = 3600;
const bars = (ts: number[], f = (i: number) => 100 + i) => ts.map((t, i) => ({ t, c: f(i) }));

describe('alignCompare', () => {
  it('matches identical times one-to-one', () => {
    const main = [0, H, 2 * H, 3 * H];
    expect(alignCompare(main, bars(main), H)).toEqual([100, 101, 102, 103]);
  });

  it('leaves a main bar empty when the compare symbol has no bar there', () => {
    const main = [0, H, 2 * H, 3 * H];
    expect(alignCompare(main, bars([0, 2 * H, 3 * H]), H)).toEqual([100, null, 101, 102]);
  });

  it('matches a bar that starts 15 minutes off (NSE :15 vs crypto :00) but not one a whole bar away', () => {
    const main = [0, H, 2 * H];
    const cmp = [{ t: 900, c: 5 }, { t: H + 900, c: 6 }, { t: 2 * H + 900, c: 7 }];
    expect(alignCompare(main, cmp, H)).toEqual([5, 6, 7]);
    // 0.75 bar late is nearer to the next bar than to its own → it belongs to the next one
    expect(alignCompare([0, H], [{ t: 2700, c: 9 }], H)).toEqual([null, 9]);
  });

  it('drops compare bars further than half a bar from any main bar', () => {
    // main only has 0 and 3h; a compare bar at 1h30m+1s is >½h from both… the nearest is 3h, 1h29m59s away
    expect(alignCompare([0, 3 * H], [{ t: 5400 + 1, c: 1 }], H)).toEqual([null, null]);
  });

  it('keeps the later bar when two land on the same main bar', () => {
    const main = [0, H];
    const cmp = [{ t: 0, c: 1 }, { t: 600, c: 2 }, { t: H, c: 3 }];
    expect(alignCompare(main, cmp, H)).toEqual([2, 3]);
  });

  it('never shows the future: bars after the last main bar are ignored (bar replay)', () => {
    const main = [0, H];
    const cmp = [{ t: 0, c: 1 }, { t: H, c: 2 }, { t: 2 * H, c: 3 }, { t: 3 * H, c: 4 }];
    expect(alignCompare(main, cmp, H)).toEqual([1, 2]);
  });

  it('handles empty inputs, bad interval and non-finite closes', () => {
    expect(alignCompare([], bars([0]), H)).toEqual([]);
    expect(alignCompare([0, H], [], H)).toEqual([null, null]);
    expect(alignCompare([0, H], bars([0]), 0)).toEqual([null, null]);
    expect(alignCompare([0], [{ t: 0, c: NaN }], H)).toEqual([null]);
  });

  it('is fast on a long series', () => {
    const n = 20000;
    const main = Array.from({ length: n }, (_, i) => i * 60);
    const t0 = performance.now();
    const out = alignCompare(main, bars(main, (i) => i + 1), 60);
    expect(out[n - 1]).toBe(n);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('rebaseCompare', () => {
  it('scales the compare line so it starts at the main price at the first visible bar', () => {
    // compare trades around 2000, main around 50; main closes 50 at the first visible bar (index 1)
    const r = rebaseCompare([1900, 2000, 2200, 1800], 1, 50);
    expect(r.baseIndex).toBe(1);
    expect(r.factor).toBeCloseTo(0.025, 10);
    expect(r.values[1]).toBeCloseTo(50, 10);
    expect(r.values[2]).toBeCloseTo(55, 10); // +10 % like the compare symbol itself
    expect(r.values[3]).toBeCloseTo(45, 10); // −10 %
  });

  it('percent change of the rebased line equals the compare symbol\'s own percent change', () => {
    const closes = [10, 12, 15, 9];
    const mainBase = 400;
    const r = rebaseCompare(closes, 0, mainBase);
    for (let i = 0; i < closes.length; i++) {
      const rebasedPct = ((r.values[i] as number) / mainBase - 1) * 100;
      const ownPct = (closes[i] / closes[0] - 1) * 100;
      expect(rebasedPct).toBeCloseTo(ownPct, 9);
    }
  });

  it('skips empty bars to find the base, then falls back to the first bar the symbol has', () => {
    expect(rebaseCompare([null, null, 10, 20], 1, 100).baseIndex).toBe(2);
    // nothing at or after the first visible bar → use the earlier one
    expect(rebaseCompare([10, 20, null, null], 3, 100).baseIndex).toBe(0);
  });

  it('returns no line when there is nothing sensible to draw', () => {
    expect(rebaseCompare([null, null], 0, 100).factor).toBeNull();
    expect(rebaseCompare([1, 2], 0, undefined).factor).toBeNull();
    expect(rebaseCompare([1, 2], 0, 0).factor).toBeNull();
    expect(rebaseCompare([1, 2], 0, NaN).factor).toBeNull();
    expect(rebaseCompare([0, 2], 0, 10).factor).toBeNull(); // a zero base would divide by nothing
    expect(rebaseCompare([1, 2], 0, undefined).values).toEqual([null, null]);
  });

  it('clamps a negative first-visible index (chart scrolled left of the data)', () => {
    expect(rebaseCompare([5, 6], -7, 10).baseIndex).toBe(0);
  });
});

describe('compareChangePct', () => {
  it('is last vs base', () => {
    expect(compareChangePct([100, null, 110, 121], 0)).toBeCloseTo(21, 10);
    expect(compareChangePct([100, 90, null], 0)).toBeCloseTo(-10, 10);
  });
  it('is null without a usable base', () => {
    expect(compareChangePct([1, 2], -1)).toBeNull();
    expect(compareChangePct([null, null], 0)).toBeNull();
    expect(compareChangePct([0, 5], 0)).toBeNull();
  });
});
