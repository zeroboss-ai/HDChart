import { describe, expect, it } from 'vitest';
import { inferExpiry, matchesPositionQuery, shortExpiry, sortBrokerPositions } from './LivePositions';

describe('LivePositions helpers', () => {
  it('infers expiry from explicit ISO or canonical symbol/ticker', () => {
    expect(inferExpiry('2026-12-29', undefined, 'NIFTY26DEC26400CE')).toBe('2026-12-29');
    expect(inferExpiry(undefined, 'NFO:NIFTY22DEC2625500PE', 'NIFTY26D2225500PE')).toBe('2026-12-22');
    expect(inferExpiry(undefined, 'NFO:RELIANCE29DEC26FUT', 'RELIANCE26DECFUT')).toBe('2026-12-29');
    expect(inferExpiry(undefined, 'NSE:RELIANCE', 'RELIANCE-EQ')).toBeUndefined();
    expect(shortExpiry('2026-12-29')).toBe('29 Dec 26');
    expect(shortExpiry('2026-12-22')).toBe('22 Dec 26');
  });

  it('sorts positions deterministically so rows never jump between polls', () => {
    const a = [
      { ticker: 'RELIANCE26DECFUT', qty: 500, avgPrice: 1200, product: 'NRML' },
      { ticker: 'MIDCPNIFTY26DEC15100CE', qty: -120, avgPrice: 4.8, product: 'NRML' },
      { ticker: 'BANKNIFTY26DEC66000CE', qty: -30, avgPrice: 16.15, product: 'NRML' },
      { ticker: 'MIDCPNIFTY26DEC13700PE', qty: -120, avgPrice: 3.55, product: 'NRML' },
    ];
    const b = [a[2], a[0], a[3], a[1]];
    expect(sortBrokerPositions(a).map((p) => p.ticker)).toEqual(sortBrokerPositions(b).map((p) => p.ticker));
    expect(sortBrokerPositions(a).map((p) => p.ticker)).toEqual([
      'BANKNIFTY26DEC66000CE',
      'MIDCPNIFTY26DEC13700PE',
      'MIDCPNIFTY26DEC15100CE',
      'RELIANCE26DECFUT',
    ]);
  });

  it('filters by underlying, expiry day (29 / 22), month, and multi-word queries', () => {
    const nifty29 = { ticker: 'NIFTY26DEC26400CE', sym: 'NFO:NIFTY29DEC2626400CE', product: 'NRML', expiry: '2026-12-29' };
    const nifty22 = { ticker: 'NIFTY26D2225500PE', sym: 'NFO:NIFTY22DEC2625500PE', product: 'MIS', expiry: '2026-12-22' };
    const reliance29 = { ticker: 'RELIANCE26DECFUT', sym: 'NFO:RELIANCE29DEC26FUT', product: 'NRML', expiry: '2026-12-29' };

    expect(matchesPositionQuery('', nifty29.ticker, nifty29.sym, nifty29.product, nifty29.expiry)).toBe(true);
    expect(matchesPositionQuery('nifty', nifty29.ticker, nifty29.sym, nifty29.product, nifty29.expiry)).toBe(true);
    expect(matchesPositionQuery('nifty', reliance29.ticker, reliance29.sym, reliance29.product, reliance29.expiry)).toBe(false);
    expect(matchesPositionQuery('reliance', reliance29.ticker, reliance29.sym, reliance29.product, reliance29.expiry)).toBe(true);
    expect(matchesPositionQuery('29', nifty29.ticker, nifty29.sym, nifty29.product, nifty29.expiry)).toBe(true);
    expect(matchesPositionQuery('29', nifty22.ticker, nifty22.sym, nifty22.product, nifty22.expiry)).toBe(false);
    expect(matchesPositionQuery('22', nifty22.ticker, nifty22.sym, nifty22.product, nifty22.expiry)).toBe(true);
    expect(matchesPositionQuery('22', nifty29.ticker, nifty29.sym, nifty29.product, nifty29.expiry)).toBe(false);
    expect(matchesPositionQuery('nifty 29', nifty29.ticker, nifty29.sym, nifty29.product, nifty29.expiry)).toBe(true);
    expect(matchesPositionQuery('nifty 29', reliance29.ticker, reliance29.sym, reliance29.product, reliance29.expiry)).toBe(false);
    expect(matchesPositionQuery('29 dec', reliance29.ticker, reliance29.sym, reliance29.product, reliance29.expiry)).toBe(true);
  });
});
