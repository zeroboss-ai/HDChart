import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import type { InstrumentRecord } from '../angel/instruments';
import { allOk, checkOrder, onTick, OrderLimiter, parseOrder } from './guard';

const cfg = loadConfig({}).trade;
const rec = (o: Partial<InstrumentRecord> = {}): InstrumentRecord => ({
  id: 'NSE:RELIANCE', ticker: 'RELIANCE', name: 'Reliance', exchange: 'NSE', kind: 'stock', token: '2885', tickSize: 0.05, lotSize: 1,
  exchangeType: 1, tradingSymbol: 'RELIANCE-EQ', tk: 'RELIANCE', nm: 'RELIANCE', ...o,
});
const order = { sym: 'NSE:RELIANCE', side: 'BUY', qty: 1, price: 2500, product: 'DELIVERY' };

describe('parseOrder', () => {
  it('accepts a clean order', () => expect(parseOrder(order)).toEqual(order));
  it.each([
    [null], [[]], ['x'],
    [{ ...order, sym: 'reliance' }], [{ ...order, sym: 5 }],
    [{ ...order, side: 'buy' }], [{ ...order, side: 'SHORT' }],
    [{ ...order, product: 'MARGIN' }], [{ ...order, product: undefined }],
    [{ ...order, qty: 0 }], [{ ...order, qty: 1.5 }], [{ ...order, qty: '5' }], [{ ...order, qty: NaN }], [{ ...order, qty: Infinity }],
    [{ ...order, price: 0 }], [{ ...order, price: -1 }], [{ ...order, price: '2500' }], [{ ...order, price: NaN }], [{ ...order, price: undefined }],
  ])('rejects %j', (b) => expect(() => parseOrder(b)).toThrow());
  it('ignores unknown fields instead of passing them on', () => {
    expect(parseOrder({ ...order, ordertype: 'MARKET', evil: 1 })).toEqual(order);
  });
});

describe('onTick', () => {
  it('handles floating point noise', () => {
    expect(onTick(2500.05, 0.05)).toBe(true);
    expect(onTick(0.3, 0.05)).toBe(true);
    expect(onTick(123.45, 0.05)).toBe(true);
    expect(onTick(123.42, 0.05)).toBe(false);
    expect(onTick(101.5, 1)).toBe(false);
    expect(onTick(101, 1)).toBe(true);
    expect(onTick(5, 0)).toBe(true);
  });
});

describe('checkOrder', () => {
  const find = (cs: ReturnType<typeof checkOrder>, n: string) => cs.find((c) => c.name === n)!;
  it('passes a sane order near the last price', () => {
    const cs = checkOrder(rec(), parseOrder(order), 2510, cfg);
    expect(allOk(cs)).toBe(true);
  });
  it('refuses an index, a future and a forex pair', () => {
    expect(find(checkOrder(rec({ kind: 'index' }), parseOrder(order), 2510, cfg), 'instrument').ok).toBe(false);
    expect(find(checkOrder(rec({ exchange: 'NFO', kind: 'future' }), parseOrder(order), 2510, cfg), 'instrument').ok).toBe(false);
    expect(find(checkOrder(rec({ exchange: 'FX', kind: 'forex' }), parseOrder(order), 2510, cfg), 'instrument').ok).toBe(false);
  });
  it('accepts BSE shares', () => expect(find(checkOrder(rec({ exchange: 'BSE' }), parseOrder(order), 2510, cfg), 'instrument').ok).toBe(true));
  it('enforces the size and value limits', () => {
    expect(find(checkOrder(rec(), parseOrder({ ...order, qty: cfg.maxQty + 1, price: 1 }), 1, cfg), 'quantity').ok).toBe(false);
    expect(find(checkOrder(rec(), parseOrder({ ...order, qty: 100, price: 2500 }), 2500, cfg), 'value').ok).toBe(false); // ₹250,000 > ₹100,000
    expect(find(checkOrder(rec(), parseOrder({ ...order, qty: 40, price: 2500 }), 2500, cfg), 'value').ok).toBe(true); // exactly ₹100,000
  });
  it('enforces the price step', () => {
    expect(find(checkOrder(rec(), parseOrder({ ...order, price: 2500.03 }), 2500, cfg), 'tick').ok).toBe(false);
    expect(find(checkOrder(rec({ tickSize: 0 }), parseOrder({ ...order, price: 2500.05 }), 2500, cfg), 'tick').ok).toBe(true); // falls back to ₹0.05
  });
  it('refuses a price too far from the last price on either side (typo guard)', () => {
    expect(find(checkOrder(rec(), parseOrder({ ...order, price: 2500 }), 2000, cfg), 'price band').ok).toBe(false); // +25%
    expect(find(checkOrder(rec(), parseOrder({ ...order, price: 250 }), 2500, cfg), 'price band').ok).toBe(false); // a dropped zero
    expect(find(checkOrder(rec(), parseOrder({ ...order, price: 2750 }), 2500, cfg), 'price band').ok).toBe(true); // exactly +10%
    expect(find(checkOrder(rec(), parseOrder({ ...order, price: 2750.05 }), 2500, cfg), 'price band').ok).toBe(false);
  });
  it('fails closed when the last price is unknown', () => {
    for (const l of [undefined, 0, NaN, -5]) {
      const c = find(checkOrder(rec(), parseOrder(order), l, cfg), 'price band');
      expect(c.ok).toBe(false);
      expect(c.note).toMatch(/last traded price/);
    }
  });
});

describe('OrderLimiter', () => {
  it('allows N per minute, then frees up', () => {
    let t = 0;
    const l = new OrderLimiter(3, () => t);
    for (let i = 0; i < 3; i++) {
      expect(l.canSend()).toBe(true);
      l.record(parseOrder({ ...order, qty: i + 1 }));
      t += 1000;
    }
    expect(l.canSend()).toBe(false);
    expect(l.retryAfterSec()).toBeGreaterThan(50);
    t += 58_000;
    expect(l.canSend()).toBe(true);
  });
  it('spots an identical order within the window, not a different one or a later one', () => {
    let t = 0;
    const l = new OrderLimiter(10, () => t);
    const o = parseOrder(order);
    expect(l.isDuplicate(o)).toBe(false);
    l.record(o);
    expect(l.isDuplicate(o)).toBe(true);
    expect(l.isDuplicate(parseOrder({ ...order, price: 2500.05 }))).toBe(false);
    t += 10_001;
    expect(l.isDuplicate(o)).toBe(false);
  });
});

describe('options', () => {
  const opt = (o: Partial<InstrumentRecord> = {}): InstrumentRecord => ({
    id: 'NFO:NIFTY30DEC2524000CE', ticker: 'NIFTY30DEC2524000CE', name: 'NIFTY 30 Dec 25 24000 CE', exchange: 'NFO', kind: 'option', token: 'NSE_FO|45124', tickSize: 0.05, lotSize: 75,
    exchangeType: 2, tradingSymbol: 'NIFTY25DEC2524000CE', tk: 'NIFTY30DEC2524000CE', nm: 'NIFTY 30 DEC 25 24000 CE', ...o,
  });
  const buy1 = { sym: 'NFO:NIFTY30DEC2524000CE', side: 'BUY', qty: 75, price: 100, product: 'DELIVERY' };
  const get = (c: ReturnType<typeof checkOrder>, name: string) => c.find((x) => x.name === name)!;

  it('accepts a whole number of lots at a price near the last price', () => {
    const c = checkOrder(opt(), parseOrder(buy1), 102, cfg);
    expect(allOk(c)).toBe(true);
    expect(get(c, 'instrument').note).toMatch(/option, lot 75/);
    expect(get(c, 'quantity').note).toBe('1 lot (75 units)');
  });
  it('refuses a quantity that is not a whole number of lots', () => {
    const c = checkOrder(opt(), parseOrder({ ...buy1, qty: 80 }), 100, cfg);
    expect(get(c, 'quantity').ok).toBe(false);
    expect(get(c, 'quantity').note).toMatch(/whole number of lots \(1 lot = 75\)/);
  });
  it('refuses more lots than the server allows', () => {
    expect(get(checkOrder(opt(), parseOrder({ ...buy1, qty: 75 * (cfg.maxLots + 1), price: 1 }), 1, cfg), 'quantity').ok).toBe(false);
    expect(get(checkOrder(opt(), parseOrder({ ...buy1, qty: 75 * cfg.maxLots, price: 1 }), 1, cfg), 'quantity').ok).toBe(true);
  });
  it('uses the wider price band for options (30 %) and the tick of the contract', () => {
    expect(get(checkOrder(opt(), parseOrder({ ...buy1, price: 129.95 }), 100, cfg), 'price band').ok).toBe(true); // +29.95 %: too far for a share, fine for an option
    expect(get(checkOrder(opt(), parseOrder({ ...buy1, price: 135 }), 100, cfg), 'price band').ok).toBe(false);
    expect(get(checkOrder(opt(), parseOrder({ ...buy1, price: 100.02 }), 100, cfg), 'tick').ok).toBe(false);
  });
  it('the order value is premium × units, against the same rupee limit', () => {
    const big = checkOrder(opt(), parseOrder({ ...buy1, qty: 75 * 10, price: 200 }), 200, cfg); // 150000
    expect(get(big, 'value').ok).toBe(false);
  });
  it('selling carries an explicit warning about unlimited loss (and is still allowed)', () => {
    const c = checkOrder(opt(), parseOrder({ ...buy1, side: 'SELL' }), 100, cfg);
    expect(allOk(c)).toBe(true);
    expect(get(c, 'risk').note).toMatch(/short position/);
    expect(checkOrder(opt(), parseOrder(buy1), 100, cfg).some((x) => x.name === 'risk')).toBe(false);
  });
  it('the operator can switch option orders off', () => {
    const off = loadConfig({ TRADE_ALLOW_FNO: '0' }).trade;
    expect(get(checkOrder(opt(), parseOrder(buy1), 100, off), 'instrument').ok).toBe(false);
  });
  it('futures stay refused, with a clear reason', () => {
    const c = checkOrder(opt({ kind: 'future', id: 'NFO:NIFTY30DEC25FUT', ticker: 'NIFTY30DEC25FUT' }), parseOrder({ ...buy1, sym: 'NFO:NIFTY30DEC25FUT' }), 100, cfg);
    expect(get(c, 'instrument').ok).toBe(false);
    expect(get(c, 'instrument').note).toMatch(/Futures orders are not available/);
  });
  it('a share order is unchanged by all of this', () => {
    const c = checkOrder(rec(), parseOrder(order), 2510, cfg);
    expect(allOk(c)).toBe(true);
    expect(get(c, 'quantity').note).toBe('1 share');
  });
});
