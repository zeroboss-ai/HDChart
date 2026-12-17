import { describe, expect, it } from 'vitest';
import { legPnl, legsFromPositions, payoffPoints, payoffRange, summarise, totalPnl, type PayoffLeg } from './payoff';

const L = (right: 'CE' | 'PE', strike: number, qty: number, entry: number): PayoffLeg => ({ right, strike, qty, entry });

describe('one leg at expiry', () => {
  it('a long call: loses the premium below the strike, gains point for point above it', () => {
    const c = L('CE', 24000, 75, 100);
    expect(legPnl(c, 23000)).toBe(-7500);
    expect(legPnl(c, 24000)).toBe(-7500);
    expect(legPnl(c, 24100)).toBe(0);
    expect(legPnl(c, 24300)).toBe(15000);
  });
  it('a short put mirrors it: keeps the premium above the strike, loses point for point below', () => {
    const p = L('PE', 24000, -75, 80);
    expect(legPnl(p, 25000)).toBe(6000);
    expect(legPnl(p, 23920)).toBe(0);
    expect(legPnl(p, 23000)).toBe(-75 * (1000 - 80));
  });
});

describe('summary: maximum, minimum, breakevens', () => {
  it('long call: loss limited to the premium, profit unlimited, one breakeven', () => {
    const s = summarise([L('CE', 24000, 75, 100)]);
    expect(s).toEqual({ maxProfit: null, maxLoss: -7500, breakevens: [24100] });
  });
  it('short call: profit limited to the premium, loss unlimited', () => {
    const s = summarise([L('CE', 24000, -75, 100)]);
    expect(s).toEqual({ maxProfit: 7500, maxLoss: null, breakevens: [24100] });
  });
  it('long put: profit is bounded because the price cannot go below zero', () => {
    const s = summarise([L('PE', 24000, 75, 100)]);
    expect(s.maxLoss).toBe(-7500);
    expect(s.maxProfit).toBe(75 * (24000 - 100));
    expect(s.breakevens).toEqual([23900]);
  });
  it('short straddle: capped profit at the strike, two breakevens, unlimited loss', () => {
    const s = summarise([L('CE', 24000, -75, 120), L('PE', 24000, -75, 110)]);
    expect(s.maxProfit).toBe(75 * 230);
    expect(s.maxLoss).toBeNull();
    expect(s.breakevens).toEqual([23770, 24230]);
  });
  it('long straddle: unlimited profit, loss limited to what was paid', () => {
    const s = summarise([L('CE', 24000, 75, 120), L('PE', 24000, 75, 110)]);
    expect(s.maxProfit).toBeNull();
    expect(s.maxLoss).toBe(-75 * 230);
    expect(s.breakevens).toEqual([23770, 24230]);
  });
  it('short iron fly: both ends are limited', () => {
    const fly = [L('CE', 24000, -75, 120), L('PE', 24000, -75, 110), L('CE', 24200, 75, 40), L('PE', 23800, 75, 35)];
    const s = summarise(fly);
    // net credit per unit = 120 + 110 − 40 − 35 = 155
    expect(s.maxProfit).toBeCloseTo(75 * 155, 6);
    expect(s.maxLoss).toBeCloseTo(-75 * (200 - 155), 6);
    expect(s.breakevens[0]).toBeCloseTo(23845, 6);
    expect(s.breakevens[1]).toBeCloseTo(24155, 6);
  });
  it('a bull call spread: both ends limited, one breakeven', () => {
    const s = summarise([L('CE', 24000, 75, 120), L('CE', 24200, -75, 50)]);
    expect(s.maxProfit).toBeCloseTo(75 * 130, 6);
    expect(s.maxLoss).toBeCloseTo(-75 * 70, 6);
    expect(s.breakevens).toEqual([24070]);
  });
  it('legs that cancel out leave nothing', () => {
    expect(summarise([L('CE', 24000, 75, 100), L('CE', 24000, -75, 100)])).toEqual({ maxProfit: 0, maxLoss: 0, breakevens: [] });
    expect(summarise([])).toEqual({ maxProfit: 0, maxLoss: 0, breakevens: [] });
  });
  it('a breakeven exactly on a strike is found once', () => {
    // a call bought at 0.5 on a strike, sold at 0.5 on another → zero everywhere left of the strikes, flat money at the bend
    const s = summarise([L('CE', 100, 10, 5), L('CE', 105, -10, 0)]);
    expect(new Set(s.breakevens).size).toBe(s.breakevens.length);
  });
  it('agrees with a brute-force scan of the curve', () => {
    const legs = [L('CE', 24000, -75, 120), L('PE', 24000, -150, 110), L('CE', 24300, 75, 20), L('PE', 23700, 75, 30)];
    const s = summarise(legs);
    let hi = -Infinity;
    let lo = Infinity;
    for (let x = 0; x <= 60000; x += 5) {
      const y = totalPnl(legs, x);
      hi = Math.max(hi, y);
      lo = Math.min(lo, y);
    }
    // one call short and one long above 24300 cancel, so both ends are limited and the scan finds the same extremes
    expect(s.maxLoss).toBeCloseTo(lo, 6);
    expect(s.maxProfit).toBeCloseTo(hi, 6);
    for (const b of s.breakevens) expect(Math.abs(totalPnl(legs, b))).toBeLessThan(1e-6);
  });
});

describe('the curve to draw', () => {
  const legs = [L('CE', 24000, -75, 120), L('PE', 24000, -75, 110)];
  it('is the result at both ends and at every strike inside the range', () => {
    const pts = payoffPoints(legs, 23000, 25000);
    expect(pts.map((p) => p.x)).toEqual([23000, 24000, 25000]);
    expect(pts[1].y).toBe(75 * 230);
    expect(payoffPoints(legs, 24100, 25000).map((p) => p.x)).toEqual([24100, 25000]);
  });
  it('picks a range with room around the price, every strike and every breakeven', () => {
    const s = summarise(legs);
    const r = payoffRange(legs, 24050, s.breakevens);
    expect(r.lo).toBeLessThan(23770);
    expect(r.hi).toBeGreaterThan(24230);
    expect(r.lo).toBeGreaterThanOrEqual(0);
    expect(payoffRange([], undefined)).toEqual({ lo: 0, hi: 1 });
  });
});

describe('positions → legs', () => {
  const pos = [
    { sym: 'NFO:NIFTY30DEC2524000CE', qty: -75, avg: 120 },
    { sym: 'NFO:NIFTY30DEC2524000PE', qty: -75, avg: 110 },
    { sym: 'NFO:NIFTY30DEC2524200CE', qty: 75, avg: 40 },
    { sym: 'NFO:NIFTY06JAN2624000CE', qty: -75, avg: 200 }, // another expiry
    { sym: 'NFO:BANKNIFTY30DEC2552000CE', qty: -30, avg: 300 }, // another underlying
    { sym: 'NSE:NIFTY', qty: 1, avg: 1 }, // not an option
    { sym: 'NFO:NIFTY30DEC25FUT', qty: 75, avg: 24000 }, // a future
  ];
  it('keeps one underlying and one expiry, calls before puts at a strike, low strikes first', () => {
    const legs = legsFromPositions(pos, 'NIFTY', '2025-12-30');
    expect(legs).toEqual([L('CE', 24000, -75, 120), L('PE', 24000, -75, 110), L('CE', 24200, 75, 40)]);
    expect(legsFromPositions(pos, 'nifty', '2026-01-06')).toEqual([L('CE', 24000, -75, 200)]);
    expect(legsFromPositions(pos, 'FINNIFTY', '2025-12-30')).toEqual([]);
  });
});
