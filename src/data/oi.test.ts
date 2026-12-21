import { describe, expect, it } from 'vitest';
import type { FnoOi, OiRow } from '../../shared/protocol';
import { barMax, barShare, buildup, byStrike, clockLabel, daysToExpiry, filterStrikeRange, fmtOi, inUnit, maxPain, nearestStrike, niceTicks, oiChange, pcr, peakStrike, totals, windowAround } from './oi';

const rows: OiRow[] = [
  { strike: 100, ce: { oi: 100, prev: 80 }, pe: { oi: 900, prev: 1000 } },
  { strike: 110, ce: { oi: 400, prev: 300 }, pe: { oi: 600, prev: 500 } },
  { strike: 120, ce: { oi: 700, prev: 700 }, pe: { oi: 200, prev: 100 } },
  { strike: 130, ce: { oi: 900, prev: 600 }, pe: { oi: 50 } },
];

describe('fmtOi', () => {
  it('writes lakhs and crores the Indian way', () => {
    expect(fmtOi(0)).toBe('0');
    expect(fmtOi(950)).toBe('950');
    expect(fmtOi(8300)).toBe('8.3 K');
    expect(fmtOi(12_345)).toBe('12.3 K');
    expect(fmtOi(100_000)).toBe('1 L');
    expect(fmtOi(1_240_000)).toBe('12.4 L');
    expect(fmtOi(12_400_000)).toBe('1.24 Cr');
    expect(fmtOi(1_250_000_000)).toBe('125 Cr');
  });
  it('signs changes and handles negatives and junk', () => {
    expect(fmtOi(120_000, true)).toBe('+1.2 L');
    expect(fmtOi(-120_000, true)).toBe('−1.2 L');
    expect(fmtOi(-120_000)).toBe('−1.2 L');
    expect(fmtOi(0, true)).toBe('0');
    expect(fmtOi(undefined)).toBe('—');
    expect(fmtOi(Number.NaN)).toBe('—');
  });
});

describe('oiChange, inUnit', () => {
  it('is oi minus the previous close, or unknown without it', () => {
    expect(oiChange({ oi: 150, prev: 100 })).toBe(50);
    expect(oiChange({ oi: 90, prev: 100 })).toBe(-10);
    expect(oiChange({ oi: 90 })).toBeUndefined();
    expect(oiChange(undefined)).toBeUndefined();
  });
  it('turns shares into lots only when asked and when the lot is known', () => {
    expect(inUnit(7500, 'lots', 75)).toBe(100);
    expect(inUnit(7500, 'qty', 75)).toBe(7500);
    expect(inUnit(7500, 'lots', undefined)).toBe(7500);
    expect(inUnit(7500, 'lots', 0)).toBe(7500);
  });
});

describe('pcr and totals', () => {
  it('is puts ÷ calls', () => {
    expect(pcr(rows)).toBeCloseTo(1750 / 2100, 10);
    expect(pcr([{ strike: 1, pe: { oi: 5 } }])).toBeUndefined();
    expect(pcr([])).toBeUndefined();
  });
  it('adds both sides and their changes (only where a change is known)', () => {
    const t = totals(rows);
    expect(t.ce).toBe(2100);
    expect(t.pe).toBe(1750);
    expect(t.ceChg).toBe(20 + 100 + 0 + 300);
    expect(t.peChg).toBe(-100 + 100 + 100); // the 130 put has no previous figure: left out, not counted as its whole OI
    expect(totals([{ strike: 1, ce: { oi: 3 } }]).ceChg).toBeUndefined();
  });
});

describe('maxPain', () => {
  it('finds the settlement price where option buyers lose the most', () => {
    // by hand — pay(K) = Σ ce.oi·max(0,K−S) + Σ pe.oi·max(0,S−K)
    // K=100: puts 600·10+200·20+50·30 = 11500                                   → 11500
    // K=110: calls 100·10 =1000; puts 200·10+50·20 = 3000                       → 4000
    // K=120: calls 100·20+400·10 = 6000; puts 50·10 = 500                       → 6500
    // K=130: calls 100·30+400·20+700·10 = 18000; puts 0                         → 18000
    expect(maxPain(rows)).toBe(110);
  });
  it('is the lower strike on a tie, and unknown without any open interest', () => {
    expect(maxPain([{ strike: 100, ce: { oi: 10 } }, { strike: 200, pe: { oi: 10 } }])).toBe(100);
    expect(maxPain([{ strike: 100, ce: { oi: 0 } }])).toBeUndefined();
    expect(maxPain([])).toBeUndefined();
  });
  it('a single strike with open interest is its own max pain', () => {
    expect(maxPain([{ strike: 50, ce: { oi: 5 }, pe: { oi: 5 } }])).toBe(50);
  });
});

describe('peakStrike', () => {
  it('names the strike with the most open interest, or the biggest build-up of it', () => {
    expect(peakStrike(rows, 'ce')).toBe(130);
    expect(peakStrike(rows, 'pe')).toBe(100);
    expect(peakStrike(rows, 'ce', 'change')).toBe(130);
    expect(peakStrike(rows, 'pe', 'change')).toBe(110); // first of the two that added 100
  });
  it('is undefined when nothing is open', () => {
    expect(peakStrike([{ strike: 1 }], 'ce')).toBeUndefined();
    expect(peakStrike([{ strike: 1, pe: { oi: 5, prev: 9 } }], 'pe', 'change')).toBeUndefined(); // only shrinking
  });
});

describe('buildup', () => {
  it('reads the four standard cases', () => {
    expect(buildup(1, 1)).toBe('long-buildup');
    expect(buildup(-1, 1)).toBe('short-buildup');
    expect(buildup(-1, -1)).toBe('long-unwinding');
    expect(buildup(1, -1)).toBe('short-covering');
  });
  it('says nothing for a flat price, flat OI or missing numbers', () => {
    expect(buildup(0, 5)).toBeUndefined();
    expect(buildup(5, 0)).toBeUndefined();
    expect(buildup(undefined, 5)).toBeUndefined();
    expect(buildup(5, undefined)).toBeUndefined();
    expect(buildup(Number.NaN, 5)).toBeUndefined();
  });
});

describe('windowAround', () => {
  const many: OiRow[] = Array.from({ length: 21 }, (_, i) => ({ strike: 100 + i * 10 }));
  it('takes n strikes each side of the nearest one', () => {
    const w = windowAround(many, 203, 3);
    expect(w.map((r) => r.strike)).toEqual([170, 180, 190, 200, 210, 220, 230]);
  });
  it('is clamped at the ends and returns everything without a price or with n = 0', () => {
    expect(windowAround(many, 100, 2).map((r) => r.strike)).toEqual([100, 110, 120]);
    expect(windowAround(many, 300, 2).map((r) => r.strike)).toEqual([280, 290, 300]);
    expect(windowAround(many, undefined, 2)).toHaveLength(21);
    expect(windowAround(many, 200, 0)).toHaveLength(21);
    expect(windowAround([], 200, 2)).toEqual([]);
  });
});

describe('bars', () => {
  it('scales to the biggest value shown, by OI or by change', () => {
    expect(barMax(rows, 'oi')).toBe(900);
    expect(barMax(rows, 'change')).toBe(300);
    expect(barMax([], 'oi')).toBe(1);
  });
  it('gives a hairline to small real values and nothing to zero', () => {
    expect(barShare(450, 900)).toBe(0.5);
    expect(barShare(-450, 900)).toBe(0.5);
    expect(barShare(1, 1_000_000)).toBe(0.01);
    expect(barShare(0, 900)).toBe(0);
    expect(barShare(5, 0)).toBe(0);
    expect(barShare(2000, 900)).toBe(1);
  });
});

describe('byStrike, clockLabel', () => {
  it('looks rows up by strike', () => {
    const oi = { rows } as unknown as FnoOi;
    expect(byStrike(oi).get(110)?.ce?.oi).toBe(400);
    expect(byStrike(null).size).toBe(0);
  });
  it('writes the Indian clock time whatever the browser zone', () => {
    expect(clockLabel(Date.UTC(2026, 10, 25, 5, 30, 7))).toBe('11:00:07 am'); // 11:00 IST
    expect(clockLabel(Date.UTC(2026, 10, 25, 10, 5, 0))).toBe('3:35:00 pm');
    expect(clockLabel(Date.UTC(2026, 10, 25, 18, 30, 0))).toBe('12:00:00 am');
  });
});

describe('niceTicks', () => {
  it('runs from 0 to at least the biggest value in round steps', () => {
    expect(niceTicks(100)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(9_000_000)).toEqual([0, 2_500_000, 5_000_000, 7_500_000, 10_000_000]);
    const t = niceTicks(37);
    expect(t[0]).toBe(0);
    expect(t[t.length - 1]).toBeGreaterThanOrEqual(37);
    expect(t.length).toBeLessThanOrEqual(7);
  });
  it('copes with nothing to draw', () => {
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(Number.NaN)).toEqual([0, 1]);
    expect(niceTicks(-5)).toEqual([0, 1]);
  });
  it('never misses the top whatever the size', () => {
    for (const m of [1, 7, 99, 1234, 5.5e6, 3.3e9]) {
      const t = niceTicks(m);
      expect(t[t.length - 1], String(m)).toBeGreaterThanOrEqual(m);
      for (let i = 1; i < t.length; i++) expect(t[i]).toBeGreaterThan(t[i - 1]);
    }
  });
});

describe('nearestStrike', () => {
  it('picks the strike closest to spot, keeps the lower on a tie, falls back to the middle without spot', () => {
    expect(nearestStrike(rows, 118)).toBe(120);
    expect(nearestStrike(rows, 115)).toBe(110);
    expect(nearestStrike(rows, 90)).toBe(100);
    expect(nearestStrike(rows, 200)).toBe(130);
    expect(nearestStrike(rows, undefined)).toBe(120);
    expect(nearestStrike(rows, 0)).toBe(120);
    expect(nearestStrike([], 110)).toBeUndefined();
  });
});

describe('filterStrikeRange and daysToExpiry', () => {
  it('filters inclusively by min and max strike bounds', () => {
    expect(filterStrikeRange(rows, null, null).map((r) => r.strike)).toEqual([100, 110, 120, 130]);
    expect(filterStrikeRange(rows, 110, 120).map((r) => r.strike)).toEqual([110, 120]);
    expect(filterStrikeRange(rows, 120, null).map((r) => r.strike)).toEqual([120, 130]);
    expect(filterStrikeRange(rows, null, 110).map((r) => r.strike)).toEqual([100, 110]);
  });
  it('counts IST days remaining until expiry', () => {
    expect(daysToExpiry('2026-12-22', Date.UTC(2026, 11, 21, 5, 30))).toBe(1);
    expect(daysToExpiry('2026-12-21', Date.UTC(2026, 11, 21, 5, 30))).toBe(0);
    expect(daysToExpiry('2026-12-20', Date.UTC(2026, 11, 21, 5, 30))).toBe(0);
    expect(daysToExpiry('bad')).toBeUndefined();
  });
});
