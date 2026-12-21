import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../ai/store';
import { PAPER_KEY, PAPER_START_CASH, PaperBook, parseState, type PaperRequest } from './paper';

const mk = (t = 1000) => {
  const storage = new MemoryStorage();
  let now = t;
  const book = new PaperBook(storage, () => now);
  return { book, storage, tick: (n = 1) => (now += n) };
};
const buy = (o: Partial<PaperRequest> = {}): PaperRequest => ({ sym: 'NSE:RELIANCE', side: 'BUY', qty: 10, price: 100, product: 'DELIVERY', ...o });
const sell = (o: Partial<PaperRequest> = {}): PaperRequest => buy({ side: 'SELL', ...o });

describe('placing', () => {
  it('rests a limit order that is not yet reachable, and fills it when the price touches it — at the limit', () => {
    const { book } = mk();
    const r = book.place(buy({ price: 100 }), 105);
    expect(r).toMatchObject({ ok: true, order: { state: 'open' } });
    expect(book.state.cash).toBe(PAPER_START_CASH);
    expect(book.onPrice('NSE:RELIANCE', 101)).toEqual([]);
    const f = book.onPrice('NSE:RELIANCE', 99.5); // gapped through the limit: still fills AT the limit, no free improvement
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ state: 'filled', fillPrice: 100 });
    expect(book.state.cash).toBe(PAPER_START_CASH - 1000);
    expect(book.position('NSE:RELIANCE')).toEqual({ sym: 'NSE:RELIANCE', qty: 10, avg: 100 });
  });

  it('fills at once, at the last price, when the order is already marketable', () => {
    const { book } = mk();
    const r = book.place(buy({ price: 105 }), 100);
    expect(r).toMatchObject({ ok: true, order: { state: 'filled', fillPrice: 100 } });
    expect(book.state.cash).toBe(PAPER_START_CASH - 1000);
    const s = mk().book.place(sell({ price: 95, product: 'INTRADAY' }), 100);
    expect(s).toMatchObject({ ok: true, order: { state: 'filled', fillPrice: 100 } }); // a sell limit never gets less than its limit
  });

  it('rejects bad input with a plain reason', () => {
    const { book } = mk();
    for (const [o, re] of [
      [buy({ qty: 0 }), /whole number/], [buy({ qty: 1.5 }), /whole number/], [buy({ price: 0 }), /above zero/], [buy({ price: NaN }), /above zero/],
      [buy({ sym: 'reliance' }), /symbol/], [buy({ side: 'HOLD' as never }), /Buy or Sell/], [buy({ product: 'X' as never }), /Intraday or Delivery/],
    ] as const) {
      const r = book.place(o, 100);
      expect(r.ok).toBe(false);
      expect((r as { message: string }).message).toMatch(re);
    }
    expect(book.state.orders).toHaveLength(0);
  });

  it('cannot spend money it does not have — open orders reserve cash too', () => {
    const { book } = mk();
    expect(book.place(buy({ qty: 10_000, price: 101 }), 200)).toMatchObject({ ok: false, message: expect.stringContaining('Not enough paper cash') });
    expect(book.place(buy({ qty: 9000, price: 100 }), 200)).toMatchObject({ ok: true }); // ₹900,000 reserved
    expect(book.place(buy({ qty: 2000, price: 100 }), 200)).toMatchObject({ ok: false }); // only ₹100,000 left
    expect(book.place(buy({ qty: 1000, price: 100 }), 200)).toMatchObject({ ok: true });
  });

  it('delivery cannot sell what is not held; intraday may short', () => {
    const { book } = mk();
    expect(book.place(sell({ qty: 1 }), 100)).toMatchObject({ ok: false, message: expect.stringContaining('only allowed for Intraday') });
    expect(book.place(sell({ qty: 5, product: 'INTRADAY', price: 100 }), 100)).toMatchObject({ ok: true });
    expect(book.position('NSE:RELIANCE')).toMatchObject({ qty: -5, avg: 100 });
    book.reset();
    book.place(buy({ qty: 10, price: 100 }), 100);
    expect(book.place(sell({ qty: 11, price: 110 }), 100)).toMatchObject({ ok: false });
    expect(book.place(sell({ qty: 6, price: 110 }), 100)).toMatchObject({ ok: true }); // rests: 6 reserved
    expect(book.place(sell({ qty: 5, price: 112 }), 100)).toMatchObject({ ok: false, message: expect.stringContaining('4 shares free') });
  });

  it('keeps at most 50 open orders', () => {
    const { book } = mk();
    for (let i = 0; i < 50; i++) expect(book.place(buy({ qty: 1, price: 1 + i }), 1000).ok).toBe(true);
    expect(book.place(buy({ qty: 1, price: 99 }), 1000)).toMatchObject({ ok: false, message: expect.stringContaining('50') });
  });
});

describe('positions and profit', () => {
  it('averages buys, books profit on a sell, closes the position', () => {
    const { book } = mk();
    book.place(buy({ qty: 10, price: 100 }), 100);
    book.place(buy({ qty: 10, price: 110 }), 110);
    expect(book.position('NSE:RELIANCE')).toEqual({ sym: 'NSE:RELIANCE', qty: 20, avg: 105 });
    book.place(sell({ qty: 5, price: 120 }), 120);
    expect(book.state.realized).toBe(75); // 5 × (120 − 105)
    book.place(sell({ qty: 15, price: 100 }), 100);
    expect(book.state.realized).toBe(75 + 15 * -5);
    expect(book.position('NSE:RELIANCE')).toBeUndefined();
    expect(book.state.cash).toBe(PAPER_START_CASH + 0 - 1000 - 1100 + 600 + 1500);
  });

  it('a short is profitable when the price falls; buying back more than the short flips to long', () => {
    const { book } = mk();
    book.place(sell({ qty: 10, price: 100, product: 'INTRADAY' }), 100);
    book.place(buy({ qty: 4, price: 90, product: 'INTRADAY' }), 90);
    expect(book.state.realized).toBe(40);
    expect(book.position('NSE:RELIANCE')).toMatchObject({ qty: -6, avg: 100 });
    book.place(buy({ qty: 10, price: 95, product: 'INTRADAY' }), 95);
    expect(book.state.realized).toBe(40 + 6 * 5);
    expect(book.position('NSE:RELIANCE')).toMatchObject({ qty: 4, avg: 95 });
  });

  it('summary marks positions to the latest price (or to cost when there is none)', () => {
    const { book } = mk();
    book.place(buy({ qty: 10, price: 100 }), 100);
    expect(book.summary({ 'NSE:RELIANCE': 112 })).toMatchObject({ unrealized: 120, equity: PAPER_START_CASH + 120, total: 120 });
    expect(book.summary({})).toMatchObject({ unrealized: 0, total: 0 });
    expect(book.summary({ 'NSE:RELIANCE': NaN }).unrealized).toBe(0);
  });
});

describe('cancel, ticks, reset', () => {
  it('cancels only an open order, once; a cancelled order never fills', () => {
    const { book } = mk();
    const o = (book.place(buy({ price: 90 }), 100) as { ok: true; order: { id: string } }).order;
    expect(book.cancel(o.id)).toBe(true);
    expect(book.cancel(o.id)).toBe(false);
    expect(book.cancel('P999')).toBe(false);
    expect(book.onPrice('NSE:RELIANCE', 80)).toEqual([]);
    expect(book.state.cash).toBe(PAPER_START_CASH);
  });
  it('ignores junk prices and other symbols', () => {
    const { book } = mk();
    book.place(buy({ price: 90 }), 100);
    for (const p of [NaN, 0, -1, Infinity]) expect(book.onPrice('NSE:RELIANCE', p === Infinity ? NaN : p)).toEqual([]);
    expect(book.onPrice('NSE:TCS', 1)).toEqual([]);
  });
  it('watching() lists symbols with open orders or positions', () => {
    const { book } = mk();
    book.place(buy({ sym: 'NSE:TCS', price: 50 }), 100);
    book.place(buy({ price: 100 }), 100);
    expect(book.watching().sort()).toEqual(['NSE:RELIANCE', 'NSE:TCS']);
  });
  it('reset gives back the starting money and clears everything', () => {
    const { book } = mk();
    book.place(buy(), 100);
    book.reset();
    expect(book.state).toMatchObject({ cash: PAPER_START_CASH, orders: [], positions: [], realized: 0 });
  });
  it('tells listeners about every change', () => {
    const { book } = mk();
    let n = 0;
    book.onChange(() => n++);
    book.place(buy({ price: 90 }), 100);
    book.onPrice('NSE:RELIANCE', 80);
    book.reset();
    expect(n).toBe(3);
  });
});

describe('saving', () => {
  it('survives a reload, and shrugs off a damaged file', () => {
    const { book, storage } = mk();
    book.place(buy({ price: 90 }), 100);
    book.place(buy({ price: 100, qty: 3 }), 100);
    const again = new PaperBook(storage);
    expect(again.state).toEqual(book.state);
    expect(again.open()).toHaveLength(1);
    storage.setItem(PAPER_KEY, '{nope');
    expect(new PaperBook(storage).state.cash).toBe(PAPER_START_CASH);
  });
  it('drops malformed entries instead of trusting them', () => {
    const s = parseState(JSON.stringify({
      v: 1, cash: 5, seq: 3, realized: 0,
      orders: [{ id: 'P1', sym: 'NSE:X', side: 'BUY', qty: 1, price: 1, product: 'DELIVERY', state: 'open', placedAt: 1 }, { id: 'P2', sym: 'bad', side: 'BUY', qty: 1, price: 1, product: 'DELIVERY', state: 'open' }, { id: 'P3', sym: 'NSE:Y', side: 'BUY', qty: -4, price: 1, product: 'DELIVERY', state: 'open' }, 'x', null],
      positions: [{ sym: 'NSE:X', qty: 2, avg: 9 }, { sym: 'NSE:X', qty: 0, avg: 9 }, { sym: 'NSE:Z', qty: 1.5, avg: 9 }],
    }));
    expect(s.orders.map((o) => o.id)).toEqual(['P1']);
    expect(s.positions).toEqual([{ sym: 'NSE:X', qty: 2, avg: 9 }]);
    expect(parseState(JSON.stringify({ v: 2 })).cash).toBe(PAPER_START_CASH);
    expect(parseState(JSON.stringify({ v: 1, cash: 'x', seq: 1, realized: 0 })).cash).toBe(PAPER_START_CASH);
  });
  it('a storage that throws does not break trading', () => {
    const boom = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); }, removeItem: () => {} };
    const book = new PaperBook(boom);
    expect(book.place(buy(), 100)).toMatchObject({ ok: true });
  });
});

describe('order types', () => {
  it('a market order fills at once at the last price, and is refused when there is no price', () => {
    const { book } = mk();
    const r = book.place(buy({ type: 'MARKET', price: 0 }), 101.5);
    expect(r).toMatchObject({ ok: true, order: { state: 'filled', fillPrice: 101.5, type: 'MARKET' } });
    expect(book.state.cash).toBe(PAPER_START_CASH - 1015);
    expect(book.place(buy({ type: 'MARKET', price: 0 }))).toMatchObject({ ok: false, message: expect.stringMatching(/no price/i) });
    expect(book.place(buy({ type: 'MARKET', price: 0 }), NaN)).toMatchObject({ ok: false });
    expect(book.place(buy({ type: 'MARKET', price: 0 }), 0)).toMatchObject({ ok: false });
    // it still needs the cash
    expect(mk().book.place(buy({ type: 'MARKET', qty: 100_000, price: 0 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/Not enough paper cash/) });
  });

  it('a market SELL needs the shares for Delivery; Intraday may short', () => {
    const { book } = mk();
    expect(book.place(sell({ type: 'MARKET', price: 0 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/free to sell/) });
    expect(book.place(sell({ type: 'MARKET', price: 0, product: 'INTRADAY' }), 100)).toMatchObject({ ok: true, order: { state: 'filled', fillPrice: 100 } });
    expect(book.position('NSE:RELIANCE')?.qty).toBe(-10);
  });

  it('a stop-market BUY waits above the price, then fills at the price that crossed the trigger (a gap fills at the gap)', () => {
    const { book } = mk();
    const r = book.place(buy({ type: 'SL-M', trigger: 105, price: 0 }), 100);
    expect(r).toMatchObject({ ok: true, order: { state: 'open', type: 'SL-M', trigger: 105 } });
    expect(book.onPrice('NSE:RELIANCE', 103)).toEqual([]);
    expect(book.onPrice('NSE:RELIANCE', 99)).toEqual([]); // falling away does not trigger a BUY stop
    const f = book.onPrice('NSE:RELIANCE', 108); // gapped over the trigger
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ state: 'filled', fillPrice: 108 });
    expect(book.state.cash).toBe(PAPER_START_CASH - 1080);
  });

  it('a stop-market SELL (the usual protective stop) waits below the price and fills as it falls through', () => {
    const { book } = mk();
    book.place(buy(), 100);
    const r = book.place(sell({ type: 'SL-M', trigger: 95, price: 0 }), 100);
    expect(r).toMatchObject({ ok: true, order: { state: 'open' } });
    expect(book.onPrice('NSE:RELIANCE', 97)).toEqual([]);
    expect(book.onPrice('NSE:RELIANCE', 94)[0]).toMatchObject({ state: 'filled', fillPrice: 94 });
    expect(book.position('NSE:RELIANCE')).toBeUndefined();
    expect(book.state.realized).toBe(-60);
  });

  it('a stop on the wrong side of the market is refused, as a broker would', () => {
    const { book } = mk();
    expect(book.place(buy({ type: 'SL-M', trigger: 99, price: 0 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/above the current price/) });
    expect(book.place(buy({ type: 'SL-M', trigger: 100, price: 0 }), 100)).toMatchObject({ ok: false });
    expect(book.place(sell({ type: 'SL-M', trigger: 101, price: 0, product: 'INTRADAY' }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/below the current price/) });
    expect(book.place(buy({ type: 'SL-M', trigger: 105, price: 0 }))).toMatchObject({ ok: false, message: expect.stringMatching(/no price/i) });
    expect(book.place(buy({ type: 'SL-M', price: 0 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/trigger price/) });
    expect(book.place(buy({ type: 'SL-M', trigger: -1, price: 0 }), 100)).toMatchObject({ ok: false });
    expect(book.state.orders).toHaveLength(0);
  });

  it('a stop-limit BUY needs its limit at or above the trigger, then rests as a limit once triggered', () => {
    const { book } = mk();
    expect(book.place(buy({ type: 'SL', trigger: 105, price: 104 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/at or above the trigger/) });
    expect(book.place(buy({ type: 'SL', trigger: 105 }), 100)).toMatchObject({ ok: false }); // no limit price
    const r = book.place(buy({ type: 'SL', trigger: 105, price: 106 }), 100);
    expect(r).toMatchObject({ ok: true, order: { state: 'open', type: 'SL' } });
    expect(book.onPrice('NSE:RELIANCE', 104)).toEqual([]);
    // price jumps past the limit too (107 > 106): triggered, but the limit is not satisfied, so it rests
    expect(book.onPrice('NSE:RELIANCE', 107)).toEqual([]);
    expect(book.open()[0]).toMatchObject({ triggered: true });
    // later the price comes back down to the limit: fills at the limit
    const f = book.onPrice('NSE:RELIANCE', 105.5);
    expect(f[0]).toMatchObject({ state: 'filled', fillPrice: 106 });
  });

  it('a stop-limit that triggers on a price which already satisfies the limit fills at that price', () => {
    const { book } = mk();
    book.place(buy({ type: 'SL', trigger: 105, price: 106 }), 100);
    const f = book.onPrice('NSE:RELIANCE', 105.4);
    expect(f[0]).toMatchObject({ state: 'filled', fillPrice: 105.4 });
  });

  it('a stop-limit SELL mirrors it: limit at or below the trigger', () => {
    const { book } = mk();
    book.place(buy(), 100);
    expect(book.place(sell({ type: 'SL', trigger: 95, price: 96 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/at or below the trigger/) });
    expect(book.place(sell({ type: 'SL', trigger: 95, price: 94 }), 100)).toMatchObject({ ok: true });
    expect(book.onPrice('NSE:RELIANCE', 93)).toEqual([]); // triggered, but 93 is below the 94 limit
    expect(book.open()[0].triggered).toBe(true);
    expect(book.onPrice('NSE:RELIANCE', 94.5)[0]).toMatchObject({ fillPrice: 94 });
  });

  it('open stop orders hold cash back (an SL-M with room for a gap), so two of them cannot spend the same money', () => {
    const { book } = mk();
    // 9000 × 100 × 1.1 = 990 000 of the 1 000 000
    expect(book.place(buy({ type: 'SL-M', qty: 9000, trigger: 100, price: 0 }), 90)).toMatchObject({ ok: true });
    expect(book.place(buy({ qty: 1000, price: 50 }), 90)).toMatchObject({ ok: false, message: expect.stringMatching(/Not enough paper cash/) });
    expect(book.place(buy({ qty: 100, price: 50 }), 90)).toMatchObject({ ok: true });
  });

  it('a stop-market BUY that gaps beyond the cash it had held is cancelled with the reason, not filled into negative cash', () => {
    const { book } = mk();
    book.place(buy({ type: 'SL-M', qty: 9000, trigger: 100, price: 0 }), 90);
    expect(book.onPrice('NSE:RELIANCE', 200)).toEqual([]);
    expect(book.state.orders[0]).toMatchObject({ state: 'cancelled', note: expect.stringMatching(/more than the cash/) });
    expect(book.state.cash).toBe(PAPER_START_CASH);
    expect(book.open()).toHaveLength(0);
  });

  it('cancelling a waiting stop works, and a cancelled stop never fires', () => {
    const { book } = mk();
    const r = book.place(sell({ type: 'SL-M', trigger: 95, price: 0, product: 'INTRADAY' }), 100);
    if (!r.ok) throw new Error('x');
    expect(book.cancel(r.order.id)).toBe(true);
    expect(book.onPrice('NSE:RELIANCE', 90)).toEqual([]);
    expect(book.position('NSE:RELIANCE')).toBeUndefined();
  });

  it('futures are refused by the book itself (options are traded — see "options" below)', () => {
    const { book } = mk();
    for (const sym of ['NFO:NIFTY30DEC25FUT', 'NFO:RELIANCE30DEC25FUT']) {
      expect(book.place(buy({ sym }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/futures are not available/i) });
      expect(book.place(buy({ sym, type: 'MARKET' }), 100)).toMatchObject({ ok: false });
    }
    expect(book.state.orders).toHaveLength(0);
  });

  it('survives a reload with its order types, and an order saved before types existed is still a limit order', () => {
    const { book, storage } = mk();
    book.place(buy({ type: 'SL', trigger: 105, price: 106 }), 100);
    book.onPrice('NSE:RELIANCE', 107); // triggered, resting
    book.place(sell({ type: 'SL-M', trigger: 90, price: 0, product: 'INTRADAY' }), 100);
    const again = new PaperBook(storage);
    expect(again.state).toEqual(book.state);
    expect(again.open().map((o) => [o.type, o.trigger, o.triggered])).toEqual([['SL', 105, true], ['SL-M', 90, undefined]]);
    const old = parseState(JSON.stringify({ v: 1, cash: 5, seq: 2, realized: 0, orders: [{ id: 'P1', sym: 'NSE:X', side: 'BUY', qty: 1, price: 2, product: 'DELIVERY', state: 'open', placedAt: 1 }], positions: [] }));
    expect(old.orders[0].type).toBeUndefined();
    storage.setItem(PAPER_KEY, JSON.stringify({ v: 1, cash: PAPER_START_CASH, seq: 2, realized: 0, orders: [{ id: 'P1', sym: 'NSE:X', side: 'BUY', qty: 1, price: 2, product: 'DELIVERY', state: 'open', placedAt: 1 }], positions: [] }));
    const b3 = new PaperBook(storage);
    expect(b3.onPrice('NSE:X', 1.5)[0]).toMatchObject({ fillPrice: 2 }); // limit behaviour unchanged
  });

  it('drops a saved stop with no trigger or an unknown type', () => {
    const o = (extra: object) => ({ id: 'P1', sym: 'NSE:X', side: 'BUY', qty: 1, price: 2, product: 'DELIVERY', state: 'open', placedAt: 1, ...extra });
    const s = parseState(JSON.stringify({ v: 1, cash: 5, seq: 9, realized: 0, orders: [o({ id: 'a', type: 'SL-M' }), o({ id: 'b', type: 'SL', trigger: 0 }), o({ id: 'c', type: 'ICEBERG' }), o({ id: 'd', type: 'SL', trigger: 3, triggered: true }), o({ id: 'e', type: 'LIMIT', trigger: 3 })], positions: [] }));
    expect(s.orders.map((x) => x.id)).toEqual(['d', 'e']);
    expect(s.orders[1].trigger).toBeUndefined(); // a trigger on a plain limit order is noise
    expect(s.orders[1].type).toBeUndefined();
  });
});

describe('options', () => {
  const CE = 'NFO:NIFTY30DEC2524000CE';
  const PE = 'NFO:NIFTY30DEC2524000PE';
  const opt = (o: Partial<PaperRequest> = {}): PaperRequest => ({ sym: CE, side: 'BUY', qty: 75, price: 100, product: 'DELIVERY', lot: 75, mpx: 24000, ...o });
  const margin1 = 75 * 24000 * 0.12; // 216,000 for one lot short

  it('buying costs the premium × units; selling to close credits it; profit is realised', () => {
    const { book } = mk();
    expect(book.place(opt({ price: 100 }), 100)).toMatchObject({ ok: true, order: { state: 'filled', fillPrice: 100, lot: 75, mpx: 24000 } });
    expect(book.state.cash).toBe(PAPER_START_CASH - 7500);
    expect(book.position(CE)).toEqual({ sym: CE, qty: 75, avg: 100, lot: 75, mpx: 24000 });
    expect(book.place(opt({ side: 'SELL', price: 120 }), 120)).toMatchObject({ ok: true });
    expect(book.state.cash).toBe(PAPER_START_CASH + 1500);
    expect(book.state.realized).toBe(1500);
    expect(book.position(CE)).toBeUndefined();
    expect(book.marginUsed()).toBe(0);
  });

  it('only whole lots; the lot size and strike are required', () => {
    const { book } = mk();
    expect(book.place(opt({ qty: 100 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/whole lots \(1 lot = 75 units\)/) });
    expect(book.place(opt({ lot: undefined }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/lot size/) });
    expect(book.place(opt({ mpx: undefined }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/strike/) });
    expect(book.state.orders).toHaveLength(0);
  });

  it('selling without holding opens a short, credits the premium and blocks margin; buying it back releases the margin', () => {
    const { book } = mk();
    expect(book.place(opt({ side: 'SELL', price: 100 }), 100)).toMatchObject({ ok: true, order: { state: 'filled' } });
    expect(book.state.cash).toBe(PAPER_START_CASH + 7500);
    expect(book.position(CE)).toMatchObject({ qty: -75, avg: 100 });
    expect(book.marginUsed()).toBeCloseTo(margin1, 6);
    expect(book.freeCash()).toBeCloseTo(PAPER_START_CASH + 7500 - margin1, 6);
    expect(book.summary({ [CE]: 90 })).toMatchObject({ margin: margin1, unrealized: 750 }); // the price fell: the short gained 10 × 75
    expect(book.place(opt({ side: 'BUY', price: 90 }), 90)).toMatchObject({ ok: true });
    expect(book.state.realized).toBe(750);
    expect(book.marginUsed()).toBe(0);
    expect(book.state.cash).toBe(PAPER_START_CASH + 750);
  });

  it('a short is allowed for both products (NRML and MIS), unlike shares', () => {
    const { book } = mk();
    expect(book.place(opt({ side: 'SELL', product: 'DELIVERY' }), 100)).toMatchObject({ ok: true });
    expect(mk().book.place(sell({ price: 100 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/Intraday/) }); // a share short, delivery
  });

  it('refuses a short that the cash cannot margin, and counts margin already blocked and pending', () => {
    const { book } = mk();
    // ₹10 lakh = four lots of margin at ₹2.16 lakh each (864,000), the fifth does not fit
    expect(book.place(opt({ side: 'SELL', qty: 300 }), 100)).toMatchObject({ ok: true });
    expect(book.place(opt({ side: 'SELL', qty: 75, sym: PE }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/Not enough paper margin/) });
    expect(book.state.orders).toHaveLength(1);
  });

  it('margin blocked for a short also limits what can be bought', () => {
    const { book } = mk();
    expect(book.place(opt({ side: 'SELL', qty: 300, price: 50 }), 50)).toMatchObject({ ok: true });
    const free = book.freeCash();
    const tooBig = Math.floor((free + 1) / 100 / 75) * 75 + 75; // costs more than is free
    expect(book.place(opt({ sym: PE, qty: tooBig, price: 100 }), 100)).toMatchObject({ ok: false, message: expect.stringMatching(/margin blocked/) });
  });

  it('a resting sell order reserves margin only for the units beyond what is held long', () => {
    const { book } = mk();
    expect(book.place(opt({ qty: 150 }), 100)).toMatchObject({ ok: true }); // long 2 lots
    expect(book.place(opt({ side: 'SELL', qty: 150, price: 200 }), 100)).toMatchObject({ ok: true, order: { state: 'open' } }); // all covered by the long
    expect(book.freeCash()).toBeCloseTo(PAPER_START_CASH - 15000, 6);
    expect(book.place(opt({ side: 'SELL', qty: 75, price: 200 }), 100)).toMatchObject({ ok: true }); // 1 lot beyond: needs margin
    expect(book.freeCash()).toBeCloseTo(PAPER_START_CASH - 15000 - margin1, 6);
  });

  it('works with stops and market orders like any other symbol', () => {
    const { book } = mk();
    expect(book.place(opt({ type: 'MARKET' }), 80)).toMatchObject({ ok: true, order: { state: 'filled', fillPrice: 80 } });
    expect(book.place(opt({ side: 'SELL', type: 'SL-M', trigger: 70 }), 80)).toMatchObject({ ok: true, order: { state: 'open' } });
    expect(book.onPrice(CE, 68)).toHaveLength(1); // the protective stop fills at the price that crossed it
    expect(book.position(CE)).toBeUndefined();
    expect(book.state.realized).toBe((68 - 80) * 75);
  });

  it('survives a reload with lot and strike on orders and positions', () => {
    const { book, storage } = mk();
    book.place(opt({ side: 'SELL', price: 100 }), 100);
    book.place(opt({ side: 'BUY', price: 50 }), 100); // resting
    const again = new PaperBook(storage);
    expect(again.position(CE)).toMatchObject({ qty: -75, lot: 75, mpx: 24000 });
    expect(again.open()[0]).toMatchObject({ lot: 75, mpx: 24000 });
    expect(again.marginUsed()).toBeCloseTo(margin1, 6);
  });
});

describe("snapshot and restore (the Trader page's Undo)", () => {
  const CE = 'NFO:NIFTY30DEC2524000CE';
  const opt = (o: Partial<PaperRequest> = {}): PaperRequest => ({ sym: CE, side: 'SELL', qty: 150, price: 0, product: 'INTRADAY', type: 'MARKET', lot: 75, mpx: 24000, ...o });

  it('puts cash, positions, orders and realized profit back exactly as they were', () => {
    const { book } = mk();
    book.place(opt(), 100);
    const snap = book.snapshot();
    const cashBefore = book.state.cash;
    book.place(opt({ side: 'BUY' }), 80); // buy it all back at a profit
    expect(book.state.positions).toHaveLength(0);
    expect(book.state.realized).toBe(3000);
    book.restore(snap);
    expect(book.state.cash).toBe(cashBefore);
    expect(book.state.realized).toBe(0);
    expect(book.position(CE)).toMatchObject({ qty: -150, avg: 100, lot: 75, mpx: 24000 });
    expect(book.marginUsed()).toBeCloseTo(150 * 24000 * 0.12, 6);
  });

  it('a snapshot is a copy: later trades do not change it, and restoring does not link the book to it', () => {
    const { book } = mk();
    book.place(opt(), 100);
    const snap = book.snapshot();
    book.place(opt({ side: 'BUY', qty: 75 }), 90);
    expect(snap.positions[0].qty).toBe(-150);
    book.restore(snap);
    book.place(opt({ side: 'BUY', qty: 75 }), 90);
    expect(snap.positions[0].qty).toBe(-150);
  });

  it('is saved and announced like any change', () => {
    const { book, storage } = mk();
    book.place(opt(), 100);
    const snap = book.snapshot();
    book.place(opt({ side: 'BUY' }), 80);
    let calls = 0;
    book.onChange(() => calls++);
    book.restore(snap);
    expect(calls).toBe(1);
    expect(new PaperBook(storage).position(CE)).toMatchObject({ qty: -150 });
  });
});
