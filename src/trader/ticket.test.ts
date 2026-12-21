import { describe, expect, it } from 'vitest';
import type { ChainRow } from '../../shared/protocol';
import { combinedPremium, missingPick, planTicket, WING_ROWS, wingsAllowed, type TicketInput } from './ticket';
import { planCost, planPayoffLegs, type StrategyPlan } from './strategy';
import { summarise } from './payoff';

const id = (k: number, r: 'CE' | 'PE'): string => `NFO:NIFTY30DEC25${k}${r}`;
const strikes = Array.from({ length: 21 }, (_, i) => 23500 + i * 50);
const rows: ChainRow[] = strikes.map((strike) => ({ strike, ce: { id: id(strike, 'CE'), lot: 75, tick: 0.05 }, pe: { id: id(strike, 'PE'), lot: 75, tick: 0.05 } }));
const base: TicketInput = { mode: 'straddle', side: 'SELL', lots: 2, rows, picks: { strike: 24000 }, wings: false, expiry: '2025-12-30' };
const must = (i: Partial<TicketInput>): StrategyPlan => {
  const r = planTicket({ ...base, ...i });
  if (!r.ok) throw new Error(r.message);
  return r.plan;
};
const shape = (p: StrategyPlan): string[] => p.legs.map((l) => `${l.side} ${l.qty} ${l.strike}${l.right}`);

describe('what the ticket still needs', () => {
  it('asks for the picks in plain words', () => {
    expect(missingPick('single', {})).toMatch(/call or put/);
    expect(missingPick('single', { single: { strike: 24000, right: 'CE' } })).toBeNull();
    expect(missingPick('straddle', {})).toMatch(/straddle/);
    expect(missingPick('strangle', {})).toMatch(/call price and a put price/);
    expect(missingPick('strangle', { call: 24200 })).toMatch(/put/);
    expect(missingPick('strangle', { put: 23800 })).toMatch(/call/);
    expect(missingPick('strangle', { call: 24200, put: 23800 })).toBeNull();
  });
  it('wings are for selling a straddle or a strangle only', () => {
    expect(wingsAllowed('straddle', 'SELL')).toBe(true);
    expect(wingsAllowed('strangle', 'SELL')).toBe(true);
    expect(wingsAllowed('straddle', 'BUY')).toBe(false);
    expect(wingsAllowed('single', 'SELL')).toBe(false);
  });
});

describe('plans', () => {
  it('single: the one contract, in lots × lot size', () => {
    const p = must({ mode: 'single', side: 'BUY', picks: { single: { strike: 24100, right: 'PE' } } });
    expect(shape(p)).toEqual(['BUY 150 24100PE']);
    expect(p.label).toBe('Buy 24100 PE 30 Dec 25');
    expect(p.kind).toBe('single');
  });

  it('straddle: the call and the put at the picked strike — not the money strike', () => {
    expect(shape(must({ picks: { strike: 24200 } }))).toEqual(['SELL 150 24200CE', 'SELL 150 24200PE']);
    expect(must({ side: 'BUY' }).label).toBe('Buy 24000 straddle 30 Dec 25');
  });

  it('strangle: the picked call and the picked put', () => {
    const p = must({ mode: 'strangle', picks: { call: 24300, put: 23700 } });
    expect(shape(p)).toEqual(['SELL 150 24300CE', 'SELL 150 23700PE']);
    expect(p.label).toBe('Sell 23700/24300 strangle 30 Dec 25');
  });

  it('a strangle needs the put below the call', () => {
    expect(planTicket({ ...base, mode: 'strangle', picks: { call: 24000, put: 24000 } })).toMatchObject({ ok: false });
    expect(planTicket({ ...base, mode: 'strangle', picks: { call: 23900, put: 24100 } })).toMatchObject({ ok: false });
  });

  it('wings: a bought call WING_ROWS above and a bought put WING_ROWS below, sold legs first', () => {
    expect(WING_ROWS).toBe(3);
    const p = must({ wings: true });
    expect(shape(p)).toEqual(['SELL 150 24000CE', 'SELL 150 24000PE', 'BUY 150 24150CE', 'BUY 150 23850PE']);
    expect(p.label).toBe('Sell 24000 straddle + wings 30 Dec 25');
    const s = must({ mode: 'strangle', picks: { call: 24200, put: 23800 }, wings: true });
    expect(shape(s)).toEqual(['SELL 150 24200CE', 'SELL 150 23800PE', 'BUY 150 24350CE', 'BUY 150 23650PE']);
  });

  it('wings are ignored when buying or on a single contract', () => {
    expect(must({ side: 'BUY', wings: true }).legs).toHaveLength(2);
    expect(must({ mode: 'single', picks: { single: { strike: 24000, right: 'CE' } }, wings: true }).legs).toHaveLength(1);
  });

  it('wings that do not fit in the chain are refused with a reason, not silently dropped', () => {
    const r = planTicket({ ...base, picks: { strike: 24400 }, wings: true });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/does not reach 3 strikes above 24400/) });
    expect(planTicket({ ...base, picks: { strike: 23500 }, wings: true })).toMatchObject({ ok: false, message: expect.stringMatching(/below 23500/) });
  });

  it('refuses bad lots, a strike that is not in the chain, and an incomplete pick', () => {
    expect(planTicket({ ...base, lots: 0 })).toMatchObject({ ok: false });
    expect(planTicket({ ...base, lots: 1.5 })).toMatchObject({ ok: false });
    expect(planTicket({ ...base, lots: 101 })).toMatchObject({ ok: false });
    expect(planTicket({ ...base, picks: { strike: 24025 } })).toMatchObject({ ok: false, message: expect.stringMatching(/no call at 24025/) });
    expect(planTicket({ ...base, picks: {} })).toMatchObject({ ok: false });
  });

  it('a sold straddle with wings has a limited loss; without them it is unlimited — the review shows which', () => {
    const price = (s: string): number | undefined => ({ [id(24000, 'CE')]: 150, [id(24000, 'PE')]: 140, [id(24150, 'CE')]: 80, [id(23850, 'PE')]: 75 }[s]);
    const naked = summarise(planPayoffLegs(must({}), price)!);
    expect(naked.maxLoss).toBeNull();
    const hedged = summarise(planPayoffLegs(must({ wings: true }), price)!);
    expect(hedged.maxLoss).not.toBeNull();
    const c = planCost(must({ wings: true }), price);
    expect(c.net).toBeCloseTo((150 + 140 - 80 - 75) * 150, 6);
  });

  it('net premium per unit, signed by direction', () => {
    const price = (s: string): number | undefined => ({ [id(24000, 'CE')]: 150, [id(24000, 'PE')]: 140 }[s]);
    expect(combinedPremium(must({}).legs, price)).toBe(290);
    expect(combinedPremium(must({ side: 'BUY' }).legs, price)).toBe(-290);
    expect(combinedPremium(must({}).legs, () => undefined)).toBeUndefined();
  });
});
