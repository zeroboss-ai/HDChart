import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../ai/store';
import { PaperBook } from '../data/paper';
import { chartOrders, draftFor, paperOrderLevel, plainTicker } from './chartOrders';

const sym = { id: 'NSE:RELIANCE', ticker: 'RELIANCE', exchange: 'NSE', kind: 'stock' } as const;
const book = () => new PaperBook(new MemoryStorage(), () => 1);
const none = { orders: null, positions: null };

describe('orders on the chart', () => {
  it('draws a dashed line and a chip for each open paper order of this symbol only', () => {
    const b = book();
    b.place({ sym: 'NSE:RELIANCE', side: 'BUY', qty: 3, price: 90, product: 'DELIVERY' }, 100);
    b.place({ sym: 'NSE:TCS', side: 'BUY', qty: 1, price: 90, product: 'DELIVERY' }, 100);
    const r = chartOrders(sym, b, none);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ price: 90, title: 'PAPER BUY 3' });
    expect(r.chips).toEqual([{ key: `paper:${b.open()[0].id}`, kind: 'paper', id: b.open()[0].id, side: 'BUY', text: 'BUY 3 @ 90.00' }]);
  });

  it('a stop sits at its trigger until it is set off, then at its limit', () => {
    const b = book();
    b.place({ sym: 'NSE:RELIANCE', side: 'BUY', qty: 1, price: 106, product: 'DELIVERY', type: 'SL', trigger: 105 }, 100);
    expect(paperOrderLevel(b.open()[0])).toBe(105);
    expect(chartOrders(sym, b, none).chips[0].text).toBe('BUY 1 stop 105.00 → 106.00');
    b.onPrice('NSE:RELIANCE', 107); // triggered, resting as a limit at 106
    expect(paperOrderLevel(b.open()[0])).toBe(106);
    expect(chartOrders(sym, b, none).chips[0].text).toBe('BUY 1 @ 106.00');
    const m = book();
    m.place({ sym: 'NSE:RELIANCE', side: 'SELL', qty: 2, price: 0, product: 'INTRADAY', type: 'SL-M', trigger: 95 }, 100);
    expect(chartOrders(sym, m, none).lines[0]).toMatchObject({ price: 95, title: 'PAPER SL-M SELL 2' });
  });

  it('draws the position entry as a solid line, long or short', () => {
    const b = book();
    b.place({ sym: 'NSE:RELIANCE', side: 'BUY', qty: 4, price: 100, product: 'DELIVERY' }, 100);
    const r = chartOrders(sym, b, none);
    expect(r.lines).toEqual([{ id: 'pos:paper:NSE:RELIANCE', price: 100, color: '#7a8ba8', title: 'PAPER LONG 4', dashed: false }]);
    expect(r.chips).toEqual([]);
  });

  it('shows live open orders and positions of this share, matching the broker\'s ticker; ignores filled ones and other symbols', () => {
    const live = {
      orders: [
        { id: 'A1', ticker: 'RELIANCE-EQ', side: 'BUY' as const, qty: 5, price: 2800, filled: 2, state: 'partial' as const },
        { id: 'A2', ticker: 'RELIANCE', side: 'SELL' as const, qty: 1, price: 3000, filled: 0, state: 'open' as const },
        { id: 'A3', ticker: 'RELIANCE', side: 'BUY' as const, qty: 1, price: 2700, filled: 1, state: 'filled' as const },
        { id: 'A4', ticker: 'TCS', side: 'BUY' as const, qty: 1, price: 3500, filled: 0, state: 'open' as const },
        { id: 'A5', ticker: 'RELIANCE', qty: 1, price: 2900, filled: 0, state: 'open' as const }, // no side: not drawn
        { id: 'A6', ticker: 'RELIANCE', side: 'BUY' as const, qty: 1, price: 0, filled: 0, state: 'open' as const }, // no price: not drawn
      ],
      positions: [{ ticker: 'RELIANCE-EQ', qty: -3, avgPrice: 2950, product: 'INTRADAY' }, { ticker: 'TCS', qty: 1, avgPrice: 3500 }, { ticker: 'RELIANCE', qty: 0, avgPrice: 1 }],
    };
    const r = chartOrders(sym, book(), live);
    expect(r.chips.map((c) => [c.key, c.text])).toEqual([['live:A1', 'LIVE BUY 3 @ 2,800.00'], ['live:A2', 'LIVE SELL 1 @ 3,000.00']]);
    expect(r.lines.map((l) => l.title)).toEqual(['LIVE BUY 3', 'LIVE SELL 1', 'LIVE SHORT 3']);
    expect(r.lines.every((l) => l.id.length > 0)).toBe(true);
    expect(new Set(r.lines.map((l) => l.id)).size).toBe(r.lines.length);
  });

  it('draws no live lines on a chart that is not an NSE / BSE share (a contract, an index, crypto)', () => {
    const live = { orders: [{ id: 'A1', ticker: 'NIFTY', side: 'BUY' as const, qty: 1, price: 24000, filled: 0, state: 'open' as const }], positions: [{ ticker: 'NIFTY', qty: 1, avgPrice: 24000 }] };
    expect(chartOrders({ id: 'NSE:NIFTY', ticker: 'NIFTY', exchange: 'NSE', kind: 'index' }, book(), live).lines).toEqual([]);
    expect(chartOrders({ id: 'NFO:NIFTY30DEC2524000CE', ticker: 'NIFTY30DEC2524000CE', exchange: 'NFO', kind: 'option' }, book(), live).lines).toEqual([]);
    expect(chartOrders(null, book(), live)).toEqual({ lines: [], chips: [] });
  });

  it('strips the broker\'s series suffix', () => {
    expect(plainTicker('RELIANCE-EQ')).toBe('RELIANCE');
    expect(plainTicker(' tcs-be ')).toBe('TCS');
    expect(plainTicker('M&M-EQ')).toBe('M&M');
    expect(plainTicker('BAJAJ-AUTO-EQ')).toBe('BAJAJ-AUTO');
    expect(plainTicker('BAJAJ-AUTO')).toBe('BAJAJ-AUTO');
  });
});

describe('what a right-click at a price drafts', () => {
  it('a BUY below the market is a limit, above it a stop; a SELL above is a limit, below a stop', () => {
    expect(draftFor('BUY', 95, 100, 'paper')).toEqual({ type: 'LIMIT', label: 'Buy limit at' });
    expect(draftFor('BUY', 100, 100, 'paper')).toEqual({ type: 'LIMIT', label: 'Buy limit at' });
    expect(draftFor('BUY', 105, 100, 'paper')).toEqual({ type: 'SL-M', label: 'Buy stop at' });
    expect(draftFor('SELL', 105, 100, 'paper')).toEqual({ type: 'LIMIT', label: 'Sell limit at' });
    expect(draftFor('SELL', 95, 100, 'paper')).toEqual({ type: 'SL-M', label: 'Sell stop at' });
  });
  it('is always a limit when live (live orders are limit-only) or when the last price is unknown', () => {
    expect(draftFor('BUY', 105, 100, 'live').type).toBe('LIMIT');
    expect(draftFor('SELL', 95, 100, 'live').type).toBe('LIMIT');
    expect(draftFor('BUY', 105, undefined, 'paper').type).toBe('LIMIT');
  });
});
