import { describe, expect, it } from 'vitest';
import type { ChainRow } from '../../shared/protocol';
import { expiryShort, isContractId, parseContractId, underlyingFromId, liveIds, liveWindow, nearestStrike, nextCentre, perLot, strikeLabel, underlyingOf } from './fno';

const rows = (strikes: number[]): ChainRow[] => strikes.map((strike) => ({ strike, ce: { id: `NFO:X${strike}CE`, lot: 75, tick: 0.05 }, pe: { id: `NFO:X${strike}PE`, lot: 75, tick: 0.05 } }));

describe('contract helpers', () => {
  it('recognises contract ids by their exchange', () => {
    expect(isContractId('NFO:NIFTY30DEC2524000CE')).toBe(true);
    expect(isContractId('nfo:RELIANCE30DEC25FUT')).toBe(true);
    expect(isContractId('NSE:RELIANCE')).toBe(false);
    expect(isContractId('BINANCE:BTCUSDT')).toBe(false);
  });

  it('reads the underlying out of a contract id', () => {
    expect(underlyingFromId('NFO:NIFTY30DEC2524000CE')).toBe('NIFTY');
    expect(underlyingFromId('NFO:M&M30DEC251450PE')).toBe('M&M');
    expect(underlyingFromId('NFO:RELIANCE30DEC25FUT')).toBe('RELIANCE');
    expect(underlyingFromId('NFO:BAJAJ-AUTO30DEC2512000.5CE')).toBe('BAJAJ-AUTO');
    expect(underlyingFromId('nfo:nifty30dec2524000pe')).toBe('NIFTY');
    expect(underlyingFromId('NSE:RELIANCE')).toBeNull();
    expect(underlyingFromId('NFO:NIFTY')).toBeNull();
    expect(underlyingFromId('NFO:NIFTY30DEC25')).toBeNull();
  });

  it('takes an option id apart: underlying, expiry date, strike, call or put', () => {
    expect(parseContractId('NFO:NIFTY30DEC2524000CE')).toEqual({ underlying: 'NIFTY', expiry: '2025-12-30', strike: 24000, right: 'CE' });
    expect(parseContractId('NFO:BANKNIFTY06JAN2652000PE')).toEqual({ underlying: 'BANKNIFTY', expiry: '2026-01-06', strike: 52000, right: 'PE' });
    expect(parseContractId('NFO:M&M30DEC251450.5PE')).toEqual({ underlying: 'M&M', expiry: '2025-12-30', strike: 1450.5, right: 'PE' });
    expect(parseContractId('nfo:nifty30dec2524000ce')).toMatchObject({ underlying: 'NIFTY', right: 'CE' });
    expect(parseContractId('NFO:NIFTY30DEC25FUT')).toBeNull();
    expect(parseContractId('NSE:NIFTY')).toBeNull();
    expect(parseContractId('NFO:NIFTY00DEC2524000CE')).toBeNull();
    expect(parseContractId('NFO:NIFTY30DEC250CE')).toBeNull();
    expect(parseContractId('')).toBeNull();
  });

  it('writes expiries and strikes the short way', () => {
    expect(expiryShort('2025-12-30')).toBe('30 Dec 25');
    expect(expiryShort('2026-01-06')).toBe('6 Jan 26');
    expect(expiryShort('soon')).toBe('soon');
    expect(strikeLabel(24000)).toBe('24000');
    expect(strikeLabel(1252.5)).toBe('1252.5');
  });

  it('finds the underlying a chain can be opened for', () => {
    expect(underlyingOf({ exchange: 'NFO', kind: 'option', ticker: 'NIFTY30DEC2524000CE', meta: { underlying: 'NIFTY' } })).toBe('NIFTY');
    expect(underlyingOf({ exchange: 'NSE', kind: 'stock', ticker: 'RELIANCE' })).toBe('RELIANCE');
    expect(underlyingOf({ exchange: 'NSE', kind: 'index', ticker: 'BANKNIFTY' })).toBe('BANKNIFTY');
    expect(underlyingOf({ exchange: 'BSE', kind: 'stock', ticker: 'TCS' })).toBe('TCS');
    expect(underlyingOf({ exchange: 'FX', kind: 'forex', ticker: 'EURUSD' })).toBeNull();
    expect(underlyingOf({ exchange: 'US', kind: 'stock', ticker: 'AAPL' })).toBeNull();
    expect(underlyingOf(null)).toBeNull();
    expect(underlyingOf(undefined)).toBeNull();
  });
});

describe('the money strike and the live window', () => {
  const r = rows([24000, 24100, 24200, 24300, 24400]);

  it('picks the nearest strike, the lower one on a tie, and nothing without a price', () => {
    expect(nearestStrike(r, 24210)).toBe(2);
    expect(nearestStrike(r, 24260)).toBe(3);
    expect(nearestStrike(r, 24250)).toBe(2); // tie → lower
    expect(nearestStrike(r, 100)).toBe(0);
    expect(nearestStrike(r, 99999)).toBe(4);
    expect(nearestStrike(r, undefined)).toBe(-1);
    expect(nearestStrike(r, NaN)).toBe(-1);
    expect(nearestStrike(r, 0)).toBe(-1);
    expect(nearestStrike([], 24000)).toBe(-1);
  });

  it('streams `span` strikes each side of the centre and stops at the ends', () => {
    expect(liveWindow(40, 20, 8)).toEqual({ from: 12, to: 28 });
    expect(liveWindow(40, 2, 8)).toEqual({ from: 0, to: 10 });
    expect(liveWindow(40, 39, 8)).toEqual({ from: 31, to: 39 });
    expect(liveWindow(5, 2, 8)).toEqual({ from: 0, to: 4 });
    expect(liveWindow(40, -1, 3)).toEqual({ from: 0, to: 3 }); // unknown centre → start of the list is clamped, caller picks the middle
    expect(liveWindow(0, 0, 8).to).toBeLessThan(liveWindow(0, 0, 8).from);
  });

  it('keeps the centre while the price stays near it and moves it once it leaves', () => {
    expect(nextCentre(20, 21, 8)).toBe(20); // slack = 4
    expect(nextCentre(20, 24, 8)).toBe(20);
    expect(nextCentre(20, 25, 8)).toBe(25);
    expect(nextCentre(20, 15, 8)).toBe(15);
    expect(nextCentre(20, -1, 8)).toBe(20); // no price: stay
    expect(nextCentre(-1, 7, 8)).toBe(7); // first price: take it
    expect(nextCentre(5, 7, 1)).toBe(7); // slack is never below 1
    expect(nextCentre(5, 6, 1)).toBe(5);
  });

  it('lists each id to stream once: window legs, then the extras', () => {
    const ids = liveIds(r, { from: 1, to: 2 }, ['NSE:NIFTY', undefined, 'NFO:X24100CE', 'NFO:X24400PE']);
    expect(ids).toEqual(['NFO:X24100CE', 'NFO:X24100PE', 'NFO:X24200CE', 'NFO:X24200PE', 'NSE:NIFTY', 'NFO:X24400PE']);
    expect(liveIds(r, { from: 0, to: -1 }, [])).toEqual([]);
    const oneSided: ChainRow[] = [{ strike: 100, ce: { id: 'NFO:A', lot: 1, tick: 1 } }, { strike: 200, pe: { id: 'NFO:B', lot: 1, tick: 1 } }];
    expect(liveIds(oneSided, { from: 0, to: 5 }, [])).toEqual(['NFO:A', 'NFO:B']); // a window past the end is cut, a missing side is skipped
  });
});

describe('price per lot', () => {
  it('multiplies lot and price, rounded to paise, and says nothing when either is missing or bad', () => {
    expect(perLot(120.5, 75)).toBe(9037.5);
    expect(perLot(0.05, 25)).toBe(1.25);
    expect(perLot(100.333, 3)).toBe(301);
    expect(perLot(undefined, 75)).toBeUndefined();
    expect(perLot(120, undefined)).toBeUndefined();
    expect(perLot(0, 75)).toBeUndefined();
    expect(perLot(120, 0)).toBeUndefined();
    expect(perLot(NaN, 75)).toBeUndefined();
  });
});
