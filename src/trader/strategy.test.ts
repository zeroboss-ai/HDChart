import { describe, expect, it } from 'vitest';
import type { ChainRow } from '../../shared/protocol';
import { PAPER_START_CASH, PaperBook } from '../data/paper';
import { MemoryStorage } from '../ai/store';
import { closeRequest, planCost, planPayoffLegs, planRequests, planStrategy, type StrategyPlan } from './strategy';
import { summarise } from './payoff';

const EXP = 'DEC25';
const strikes = Array.from({ length: 21 }, (_, i) => 23500 + i * 50); // 23500 … 24500 every 50
const rows: ChainRow[] = strikes.map((strike) => ({
  strike,
  ce: { id: `NFO:NIFTY30${EXP}${strike}CE`, lot: 75, tick: 0.05 },
  pe: { id: `NFO:NIFTY30${EXP}${strike}PE`, lot: 75, tick: 0.05 },
}));
const atm = strikes.indexOf(24000); // 10
const must = (r: ReturnType<typeof planStrategy>): StrategyPlan => {
  if (!r.ok) throw new Error(r.message);
  return r.plan;
};

describe('planning a strategy', () => {
  it('straddle: the call and the put at the money strike, in the quantity asked', () => {
    const p = must(planStrategy('straddle', 'SELL', rows, atm, 2));
    expect(p.legs.map((l) => [l.sym, l.side, l.qty])).toEqual([
      ['NFO:NIFTY30DEC2524000CE', 'SELL', 150],
      ['NFO:NIFTY30DEC2524000PE', 'SELL', 150],
    ]);
    expect(p.label).toBe('Sell 24000 straddle');
    expect(must(planStrategy('straddle', 'BUY', rows, atm, 1, { expiry: '2025-12-30' })).label).toBe('Buy 24000 straddle 30 Dec 25');
  });

  it('strangle: the call two strikes above and the put two below', () => {
    const p = must(planStrategy('strangle', 'SELL', rows, atm, 1));
    expect(p.legs.map((l) => [l.right, l.strike])).toEqual([
      ['CE', 24100],
      ['PE', 23900],
    ]);
    expect(p.label).toBe('Sell 23900/24100 strangle');
  });

  it('iron fly: sold money straddle, bought wings about one straddle price away, sold legs listed first', () => {
    const p = must(planStrategy('ironfly', 'SELL', rows, atm, 1, { straddlePrice: 230 }));
    expect(p.legs.map((l) => [l.side, l.right, l.strike])).toEqual([
      ['SELL', 'CE', 24000],
      ['SELL', 'PE', 24000],
      ['BUY', 'CE', 24250], // 24000 + 230 → nearest strike 24250 (24200 is 30 away, 24250 is 20 away)
      ['BUY', 'PE', 23750],
    ]);
  });

  it('iron fly wings are never closer than two strikes, and use four strikes when the straddle has no price yet', () => {
    const near = must(planStrategy('ironfly', 'SELL', rows, atm, 1, { straddlePrice: 20 }));
    expect(near.legs.filter((l) => l.side === 'BUY').map((l) => l.strike).sort()).toEqual([23900, 24100]);
    const unknown = must(planStrategy('ironfly', 'SELL', rows, atm, 1));
    expect(unknown.legs.filter((l) => l.side === 'BUY').map((l) => l.strike).sort()).toEqual([23800, 24200]);
  });

  it('says why it cannot plan', () => {
    expect(planStrategy('straddle', 'SELL', rows, -1, 1)).toMatchObject({ ok: false, message: expect.stringMatching(/nearest the money/) });
    expect(planStrategy('straddle', 'SELL', rows, atm, 0)).toMatchObject({ ok: false, message: expect.stringMatching(/Lots/) });
    expect(planStrategy('straddle', 'SELL', rows, atm, 1.5)).toMatchObject({ ok: false });
    expect(planStrategy('straddle', 'SELL', rows, atm, 5000)).toMatchObject({ ok: false, message: expect.stringMatching(/limited to/) });
    expect(planStrategy('ironfly', 'BUY', rows, atm, 1)).toMatchObject({ ok: false, message: expect.stringMatching(/sold/) });
    expect(planStrategy('strangle', 'SELL', rows.slice(9, 12), 1, 1)).toMatchObject({ ok: false, message: expect.stringMatching(/far enough/) });
    expect(planStrategy('ironfly', 'SELL', rows.slice(9, 12), 1, 1, { straddlePrice: 230 })).toMatchObject({ ok: false, message: expect.stringMatching(/wings/) });
  });

  it('refuses a strike that has no call or no put', () => {
    const gap = rows.map((r, i) => (i === atm ? { strike: r.strike, ce: r.ce } : r));
    expect(planStrategy('straddle', 'SELL', gap, atm, 1)).toMatchObject({ ok: false, message: expect.stringMatching(/no put at 24000/) });
  });
});

describe('what a plan costs', () => {
  const prices: Record<string, number> = {
    'NFO:NIFTY30DEC2524000CE': 120,
    'NFO:NIFTY30DEC2524000PE': 110,
    'NFO:NIFTY30DEC2524250CE': 40,
    'NFO:NIFTY30DEC2523750PE': 35,
  };
  const px = (s: string): number | undefined => prices[s];

  it('a sold straddle brings in both premiums and blocks margin for both legs', () => {
    const c = planCost(must(planStrategy('straddle', 'SELL', rows, atm, 1)), px);
    expect(c).toEqual({ net: 75 * 230, complete: true, margin: Math.round(2 * 75 * 24000 * 0.12) });
  });
  it('an iron fly nets the wings off', () => {
    const c = planCost(must(planStrategy('ironfly', 'SELL', rows, atm, 1, { straddlePrice: 230 })), px);
    expect(c.net).toBe(75 * (230 - 75));
    expect(c.complete).toBe(true);
  });
  it('is not complete while a price is missing', () => {
    const c = planCost(must(planStrategy('straddle', 'BUY', rows, atm, 1)), (s) => (s.endsWith('CE') ? 120 : undefined));
    expect(c.net).toBeUndefined();
    expect(c.complete).toBe(false);
  });
  it('previews its payoff, whose numbers match the prices', () => {
    const legs = planPayoffLegs(must(planStrategy('ironfly', 'SELL', rows, atm, 1, { straddlePrice: 230 })), px)!;
    const s = summarise(legs);
    expect(s.maxProfit).toBeCloseTo(75 * 155, 6);
    expect(s.maxLoss).toBeCloseTo(-75 * 95, 6); // the wing is 250 wide: 250 − 155 credit
    expect(planPayoffLegs(must(planStrategy('straddle', 'SELL', rows, atm, 1)), () => undefined)).toBeNull();
  });
});

describe('placing a plan on the paper book', () => {
  const prices: Record<string, number> = {
    'NFO:NIFTY30DEC2524000CE': 120,
    'NFO:NIFTY30DEC2524000PE': 110,
    'NFO:NIFTY30DEC2524250CE': 40,
    'NFO:NIFTY30DEC2523750PE': 35,
  };
  const px = (s: string): number | undefined => prices[s];
  const book = (): PaperBook => new PaperBook(new MemoryStorage(), () => 1_000);

  it('all legs fill at the last prices, as one batch', () => {
    const b = book();
    let calls = 0;
    b.onChange(() => calls++);
    const plan = must(planStrategy('ironfly', 'SELL', rows, atm, 1, { straddlePrice: 230 }));
    const r = b.placeMany(planRequests(plan, px));
    expect(r).toMatchObject({ ok: true });
    expect(calls).toBe(1); // one announcement, not four
    expect(b.state.positions.map((p) => [p.sym, p.qty, p.avg])).toEqual([
      ['NFO:NIFTY30DEC2524000CE', -75, 120],
      ['NFO:NIFTY30DEC2524000PE', -75, 110],
      ['NFO:NIFTY30DEC2524250CE', 75, 40],
      ['NFO:NIFTY30DEC2523750PE', 75, 35],
    ]);
    expect(b.state.cash).toBe(PAPER_START_CASH + 75 * 155);
  });

  it('either every leg goes in or none does: a refusal leaves the book as it was', () => {
    const b = book();
    const before = JSON.stringify(b.state);
    let calls = 0;
    b.onChange(() => calls++);
    // 14 lots short on two legs needs far more margin than ten lakh
    const plan = must(planStrategy('straddle', 'SELL', rows, atm, 14));
    const r = b.placeMany(planRequests(plan, px));
    expect(r).toMatchObject({ ok: false, index: expect.any(Number), message: expect.stringMatching(/^Leg \d of 2 was refused: Not enough paper margin/) });
    expect(JSON.stringify(b.state)).toBe(before);
    expect(calls).toBe(0);
  });

  it('a refusal on a later leg undoes the legs before it', () => {
    const b = book();
    const plan = must(planStrategy('straddle', 'SELL', rows, atm, 1));
    const items = planRequests(plan, px);
    items[1] = { ...items[1], last: undefined }; // the put has no price: a market order cannot fill
    const before = JSON.stringify(b.state);
    const r = b.placeMany(items);
    expect(r).toMatchObject({ ok: false, index: 1, message: expect.stringMatching(/Leg 2 of 2/) });
    expect(JSON.stringify(b.state)).toBe(before);
    expect(b.state.positions).toHaveLength(0);
    // and the book still works afterwards
    expect(b.placeMany(planRequests(plan, px))).toMatchObject({ ok: true });
  });

  it('is saved once, and nothing is placed for an empty list', () => {
    const storage = new MemoryStorage();
    const b = new PaperBook(storage, () => 1);
    b.placeMany(planRequests(must(planStrategy('straddle', 'SELL', rows, atm, 1)), px));
    expect(new PaperBook(storage).state.positions).toHaveLength(2);
    expect(b.placeMany([])).toMatchObject({ ok: false });
  });

  it('closing is the opposite market order for the same units', () => {
    const b = book();
    b.placeMany(planRequests(must(planStrategy('straddle', 'SELL', rows, atm, 1)), px));
    for (const p of [...b.state.positions]) expect(b.place(closeRequest(p), 100)).toMatchObject({ ok: true, order: { state: 'filled' } });
    expect(b.state.positions).toHaveLength(0);
    expect(closeRequest({ sym: 'NFO:X', qty: -75, lot: 75, mpx: 24000 })).toMatchObject({ side: 'BUY', qty: 75, lot: 75, mpx: 24000 });
    expect(closeRequest({ sym: 'NFO:X', qty: 150 })).toMatchObject({ side: 'SELL', qty: 150 });
  });
});
