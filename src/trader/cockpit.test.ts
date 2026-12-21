import { describe, expect, it } from 'vitest';
import type { ChainRow } from '../../shared/protocol';
import { MemoryStorage } from '../ai/store';
import { PAPER_START_CASH, PaperBook } from '../data/paper';
import { addItems, coverGaps, exitItems, halfLots, legsOf, rollItems, rollOptions, scopeInfo, scopeLegs, summarize, type Leg } from './cockpit';

const EXP = '2025-12-30';
const id = (k: number, r: 'CE' | 'PE'): string => `NFO:NIFTY30DEC25${k}${r}`;
const strikes = Array.from({ length: 25 }, (_, i) => 23500 + i * 50);
const rows: ChainRow[] = strikes.map((strike) => ({ strike, ce: { id: id(strike, 'CE'), lot: 75, tick: 0.05 }, pe: { id: id(strike, 'PE'), lot: 75, tick: 0.05 } }));

/** an iron condor, 2 lots: sold 24200 PE and 24400 CE, bought 24050 PE and 24550 CE */
const book = (): ReturnType<typeof held> => held([
  { sym: id(24400, 'CE'), qty: -150, avg: 82.4 },
  { sym: id(24200, 'PE'), qty: -150, avg: 121 },
  { sym: id(24550, 'CE'), qty: 150, avg: 31.9 },
  { sym: id(24050, 'PE'), qty: 150, avg: 71.6 },
]);
const held = (ps: Array<{ sym: string; qty: number; avg: number }>) => ps.map((p) => ({ ...p, lot: 75 }));
const prices: Record<string, number> = { [id(24400, 'CE')]: 90, [id(24200, 'PE')]: 100, [id(24550, 'CE')]: 40, [id(24050, 'PE')]: 60, [id(24350, 'CE')]: 120, [id(24450, 'CE')]: 62, [id(24150, 'PE')]: 85, [id(24250, 'PE')]: 140 };
const px = (s: string): number | undefined => prices[s];
const legs = (): Leg[] => legsOf(book(), 'NIFTY', px);
const find = (ls: Leg[], strike: number, right: 'CE' | 'PE'): Leg => ls.find((l) => l.strike === strike && l.right === right) as Leg;

describe('legs', () => {
  it('lists sold legs first, calls before puts, with lots, price and profit', () => {
    const ls = legs();
    expect(ls.map((l) => `${l.strike}${l.right}${l.short ? 'S' : 'B'}`)).toEqual(['24400CES', '24200PES', '24550CEB', '24050PEB']);
    const s = find(ls, 24400, 'CE');
    expect(s).toMatchObject({ lots: 2, lot: 75, short: true, ltp: 90 });
    expect(s.pnl).toBeCloseTo((90 - 82.4) * -150, 6); // the sold call is worth more now: a loss
    expect(find(ls, 24200, 'PE').pnl).toBeCloseTo((100 - 121) * -150, 6);
  });

  it('leaves out other underlyings and shares, and has no profit for a leg without a price', () => {
    const ls = legsOf([...book(), { sym: 'NFO:BANKNIFTY30DEC2551000CE', qty: -30, avg: 10, lot: 30 }, { sym: 'NSE:RELIANCE', qty: 5, avg: 1000 }], 'nifty', (s) => (s === id(24400, 'CE') ? undefined : px(s)));
    expect(ls).toHaveLength(4);
    expect(find(ls, 24400, 'CE')).toMatchObject({ ltp: undefined, pnl: undefined });
  });

  it('a position whose lot size is unknown shows 0 lots and cannot be exited from here', () => {
    const ls = legsOf([{ sym: id(24400, 'CE'), qty: -150, avg: 80 }], 'NIFTY', px);
    expect(ls[0]).toMatchObject({ lot: 0, lots: 0 });
    expect(exitItems([{ leg: ls[0], lots: 1 }], px)).toMatchObject({ ok: false });
  });
});

describe('exit groups', () => {
  it('picks the legs each group means', () => {
    const ls = legs();
    const names = (s: Parameters<typeof scopeLegs>[1]): string[] => scopeLegs(ls, s).map((l) => `${l.strike}${l.right}`).sort();
    expect(names('all')).toHaveLength(4);
    expect(names('calls')).toEqual(['24400CE', '24550CE']);
    expect(names('puts')).toEqual(['24050PE', '24200PE']);
    expect(names('sold')).toEqual(['24200PE', '24400CE']);
    expect(names('bought')).toEqual(['24050PE', '24550CE']);
    // sold call: (90-82.4)*-150 = -1140 (losing); sold put: (100-121)*-150 = +3150; bought call: (40-31.9)*150 = +1215; bought put: (60-71.6)*150 = -1740
    expect(names('losing')).toEqual(['24050PE', '24400CE']);
    expect(names('winning')).toEqual(['24200PE', '24550CE']);
  });

  it('adds up the profit of a group and says when a price is missing', () => {
    const i = scopeInfo(legs(), 'losing');
    expect(i.pnl).toBeCloseTo(-1140 - 1740, 6);
    expect(i.complete).toBe(true);
    const missing = scopeInfo(legsOf(book(), 'NIFTY', (s) => (s === id(24400, 'CE') ? undefined : px(s))), 'all');
    expect(missing.complete).toBe(false);
  });

  it('warns when exiting the hedges would leave a sold option without cover — and only then', () => {
    const ls = legs();
    expect(scopeInfo(ls, 'bought').gaps.map((l) => l.strike).sort()).toEqual([24200, 24400]);
    expect(scopeInfo(ls, 'sold').gaps).toEqual([]); // sold legs leave, hedges stay: nothing is exposed
    expect(scopeInfo(ls, 'all').gaps).toEqual([]);
    expect(scopeInfo(ls, 'calls').gaps).toEqual([]); // the sold call goes with its hedge; the put side keeps both
    expect(scopeInfo(ls, 'winning').gaps.map((l) => l.strike)).toEqual([24400]); // the winning bought call leaves, the sold call (losing) stays
  });

  it('a short that had no hedge to begin with is not a "lost cover" warning', () => {
    const naked = legsOf([{ sym: id(24400, 'CE'), qty: -75, avg: 80, lot: 75 }, { sym: id(24550, 'PE'), qty: 75, avg: 10, lot: 75 }], 'NIFTY', px);
    expect(scopeInfo(naked, 'bought').gaps).toEqual([]);
  });

  it('counts lots: halving a hedge that covers the sold lots exactly leaves a gap, halving a bigger hedge does not', () => {
    const ls = legs();
    expect(coverGaps(ls, new Map([[id(24550, 'CE'), 1]])).map((l) => l.strike)).toEqual([24400]);
    const big = legsOf([{ sym: id(24400, 'CE'), qty: -150, avg: 80, lot: 75 }, { sym: id(24550, 'CE'), qty: 300, avg: 30, lot: 75 }], 'NIFTY', px);
    expect(coverGaps(big, new Map([[id(24550, 'CE'), 2]]))).toEqual([]);
    expect(coverGaps(big, new Map([[id(24550, 'CE'), 3]])).map((l) => l.strike)).toEqual([24400]);
  });
});

describe('exit, half and add orders', () => {
  it('half of a leg is half the lots rounded down, and none for a single lot', () => {
    const ls = legs();
    expect(halfLots(find(ls, 24400, 'CE'))).toBe(1);
    expect(halfLots({ ...find(ls, 24400, 'CE'), lots: 3 })).toBe(1);
    expect(halfLots({ ...find(ls, 24400, 'CE'), lots: 1 })).toBe(0);
  });

  it('buys back sold legs before it sells the hedges, in the right quantity', () => {
    const r = exitItems(scopeLegs(legs(), 'all').reverse().map((leg) => ({ leg, lots: leg.lots })), px);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items.map((i) => `${i.req.side} ${i.req.qty} ${i.req.sym.slice(-7)}`).sort()).toEqual(['BUY 150 24200PE', 'BUY 150 24400CE', 'SELL 150 24050PE', 'SELL 150 24550CE']);
    expect(r.items.slice(0, 2).every((i) => i.req.side === 'BUY')).toBe(true);
    expect(r.items.slice(2).every((i) => i.req.side === 'SELL')).toBe(true);
    expect(r.items.every((i) => i.req.type === 'MARKET' && i.req.lot === 75)).toBe(true);
  });

  it('refuses a missing price, too many lots and zero lots — with a reason', () => {
    const ls = legs();
    const sold = find(ls, 24400, 'CE');
    expect(exitItems([{ leg: sold, lots: 3 }], px)).toMatchObject({ ok: false, message: expect.stringMatching(/between 1 and 2/) });
    expect(exitItems([{ leg: sold, lots: 0 }], px)).toMatchObject({ ok: false });
    expect(exitItems([{ leg: sold, lots: 1 }], () => undefined)).toMatchObject({ ok: false, message: expect.stringMatching(/no price/) });
    expect(exitItems([], px)).toMatchObject({ ok: false });
  });

  it('adding a lot keeps the direction: sold stays sold, bought stays bought', () => {
    const ls = legs();
    const a = addItems(find(ls, 24400, 'CE'), 1, px);
    const b = addItems(find(ls, 24550, 'CE'), 1, px);
    expect(a.ok && a.items[0].req).toMatchObject({ side: 'SELL', qty: 75, lot: 75, mpx: 24400, type: 'MARKET' });
    expect(b.ok && b.items[0].req).toMatchObject({ side: 'BUY', qty: 75 });
  });

  it('works against the real paper book: half of a short, then the rest, leaves the right cash and profit', () => {
    const b = new PaperBook(new MemoryStorage(), () => 1);
    const sym = id(24400, 'CE');
    b.place({ sym, side: 'SELL', qty: 150, price: 0, product: 'INTRADAY', type: 'MARKET', lot: 75, mpx: 24400 }, 100);
    const leg = legsOf(b.state.positions, 'NIFTY', () => 90)[0];
    const half = exitItems([{ leg, lots: halfLots(leg) }], () => 90);
    if (!half.ok) throw new Error(half.message);
    expect(b.placeMany(half.items).ok).toBe(true);
    expect(b.position(sym)?.qty).toBe(-75);
    expect(b.state.realized).toBeCloseTo((100 - 90) * 75, 6);
    expect(b.state.cash).toBeCloseTo(PAPER_START_CASH + 150 * 100 - 75 * 90, 6);
  });
});

describe('rolling', () => {
  it('offers the strikes one and two steps nearer the price and further away, in the chain expiry only', () => {
    const ls = legs();
    const call = rollOptions(find(ls, 24400, 'CE'), rows, EXP, px);
    expect(call.map((o) => [o.label, o.strike])).toEqual([['Closer 100', 24300], ['Closer 50', 24350], ['Away 50', 24450], ['Away 100', 24500]]);
    const put = rollOptions(find(ls, 24200, 'PE'), rows, EXP, px);
    expect(put.map((o) => [o.label, o.strike])).toEqual([['Closer 100', 24300], ['Closer 50', 24250], ['Away 50', 24150], ['Away 100', 24100]]);
    expect(rollOptions(find(ls, 24400, 'CE'), rows, '2026-01-27', px)).toEqual([]); // another expiry than the leg's
  });

  it('works out the cash of a roll: a sold leg takes in the new premium and pays the old one back; a bought leg is the reverse', () => {
    const ls = legs();
    const sold = rollOptions(find(ls, 24400, 'CE'), rows, EXP, px);
    expect(sold.find((o) => o.strike === 24350)).toMatchObject({ closePx: 90, openPx: 120, net: (120 - 90) * 150 }); // sell the 24350 at 120, buy back the 24400 at 90
    expect(sold.find((o) => o.strike === 24450)).toMatchObject({ openPx: 62, net: (62 - 90) * 150 }); // further out brings in less: a net debit
    const bought = rollOptions(find(ls, 24550, 'CE'), rows, EXP, px);
    expect(bought.map((o) => o.strike)).toEqual([24450, 24500, 24600, 24650]);
    expect(bought.find((o) => o.strike === 24450)?.net).toBeCloseTo((40 - 62) * 150, 6); // sell the 24550 at 40, buy the 24450 at 62: a debit
    expect(bought.find((o) => o.strike === 24500)?.net).toBeUndefined(); // no price for that strike: no number rather than a wrong one
  });

  it('rolls as: close the leg, then open the same lots at the new strike, in the same direction', () => {
    const ls = legs();
    const leg = find(ls, 24200, 'PE');
    const to = rollOptions(leg, rows, EXP, px).find((o) => o.strike === 24250)!;
    const r = rollItems(leg, to, px);
    if (!r.ok) throw new Error(r.message);
    expect(r.items.map((i) => [i.req.side, i.req.sym, i.req.qty])).toEqual([['BUY', id(24200, 'PE'), 150], ['SELL', id(24250, 'PE'), 150]]);
    expect(r.items[1].req.mpx).toBe(24250);
    expect(rollItems(leg, { ...to, sym: id(24000, 'PE') }, px)).toMatchObject({ ok: false });
  });

  it('is atomic in the real paper book', () => {
    const b = new PaperBook(new MemoryStorage(), () => 1);
    const sym = id(24200, 'PE');
    b.place({ sym, side: 'SELL', qty: 150, price: 0, product: 'INTRADAY', type: 'MARKET', lot: 75, mpx: 24200 }, 121);
    const leg = legsOf(b.state.positions, 'NIFTY', px)[0];
    const to = rollOptions(leg, rows, EXP, px).find((o) => o.strike === 24250)!;
    const r = rollItems(leg, to, px);
    if (!r.ok) throw new Error(r.message);
    expect(b.placeMany(r.items).ok).toBe(true);
    expect(b.position(sym)).toBeUndefined();
    expect(b.position(id(24250, 'PE'))).toMatchObject({ qty: -150, avg: 140 });
    expect(b.state.realized).toBeCloseTo((121 - 100) * 150, 6);
  });
});

describe('summary', () => {
  it('adds up the profit, the credit and how much of it is captured', () => {
    const s = summarize(legs());
    const pnl = (90 - 82.4) * -150 + (100 - 121) * -150 + (40 - 31.9) * 150 + (60 - 71.6) * 150;
    expect(s.openPnl).toBeCloseTo(pnl, 6);
    const credit = 82.4 * 150 + 121 * 150 - 31.9 * 150 - 71.6 * 150;
    expect(s.netCredit).toBeCloseTo(credit, 6);
    expect(s.captured).toBeCloseTo(pnl / credit, 6);
    expect(s.complete).toBe(true);
    expect(s.n).toBe(4);
  });

  it('margin follows the paper book: 12% of strike × units of each sold leg, no credit for hedges', () => {
    expect(summarize(legs()).margin).toBeCloseTo((24400 + 24200) * 150 * 0.12, 6);
    const b = new PaperBook(new MemoryStorage(), () => 1);
    for (const l of legs()) b.place({ sym: l.sym, side: l.short ? 'SELL' : 'BUY', qty: Math.abs(l.qty), price: 0, product: 'INTRADAY', type: 'MARKET', lot: 75, mpx: l.strike }, 50);
    expect(summarize(legsOf(b.state.positions, 'NIFTY', px)).margin).toBeCloseTo(b.marginUsed(), 6);
  });

  it('draws the expiry picture only when every leg is in one expiry; a debit position has no "captured"', () => {
    const s = summarize(legs());
    expect(s.expiry).toBe(EXP);
    expect(s.payoff?.maxProfit).not.toBeNull();
    expect(s.payoff?.breakevens).toHaveLength(2);
    const mixed = legsOf([...book(), { sym: 'NFO:NIFTY27JAN2624400CE', qty: -75, avg: 100, lot: 75 }], 'NIFTY', px);
    expect(summarize(mixed)).toMatchObject({ payoff: null, expiry: null });
    const debit = summarize(legsOf([{ sym: id(24400, 'CE'), qty: 75, avg: 80, lot: 75 }], 'NIFTY', px));
    expect(debit.captured).toBeNull();
    expect(summarize([])).toMatchObject({ n: 0, openPnl: 0, payoff: null });
  });
});
