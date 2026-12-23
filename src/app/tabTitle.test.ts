import { describe, expect, it } from 'vitest';
import { formatTabTitle } from './tabTitle';

describe('formatTabTitle', () => {
  it('formats live price, direction arrow, and signed % change like TradingView', () => {
    expect(formatTabTitle('NIFTY', 25354.2, 25466.25, 2)).toBe('NIFTY 25,354.20 ▼ -0.44%');
    expect(formatTabTitle('BANKNIFTY', 62800.5, 62417.35, 2)).toBe('BANKNIFTY 62,800.50 ▲ +0.61%');
    expect(formatTabTitle('SENSEX', 82485, 82485, 2)).toBe('SENSEX 82,485.00 ▬ 0.00%');
  });

  it('falls back cleanly when price or previous close is unavailable', () => {
    expect(formatTabTitle('NIFTY', 25354.2, undefined, 2)).toBe('NIFTY 25,354.20');
    expect(formatTabTitle('NIFTY', undefined, undefined, 2)).toBe('NIFTY · HD Chart');
    expect(formatTabTitle(undefined, undefined, undefined, 2)).toBe('HD Chart');
  });
});
