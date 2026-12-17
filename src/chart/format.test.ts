import { describe, expect, it } from 'vitest';
import { formatChange, formatPct, formatPctSigned, formatPrice } from './format';

describe('formatChange', () => {
  it('signs a change like a broker app, with a real minus sign and grouped thousands', () => {
    expect(formatChange(243.9, 2)).toBe('+243.90');
    expect(formatChange(-243.9, 2)).toBe('−243.90');
    expect(formatChange(-1586.16, 2)).toBe('−1,586.16');
    expect(formatChange(1234567.891, 2)).toBe('+1,234,567.89');
  });
  it('uses the symbol\'s own number of decimals', () => {
    expect(formatChange(-0.00123, 5)).toBe('−0.00123');
    expect(formatChange(161, 1)).toBe('+161.0');
    expect(formatChange(12, 0)).toBe('+12');
  });
  it('shows zero, and a change that rounds to zero, without a sign', () => {
    expect(formatChange(0, 2)).toBe('0.00');
    expect(formatChange(-0.001, 2)).toBe('0.00'); // never "−0.00"
    expect(formatChange(0.004, 2)).toBe('0.00');
    expect(formatChange(-0.004, 0)).toBe('0');
  });
  it('is empty when there is no number', () => {
    expect(formatChange(undefined, 2)).toBe('');
    expect(formatChange(null, 2)).toBe('');
    expect(formatChange(Number.NaN, 2)).toBe('');
    expect(formatChange(Infinity, 2)).toBe('');
  });
  it('agrees with the % next to it: same sign for the same move', () => {
    for (const [last, prev] of [[25719.45, 25963.35], [100, 99.5], [50, 50]] as const) {
      const d = last - prev;
      const c = formatChange(d, 2);
      const pc = formatPctSigned((d / prev) * 100);
      if (d < 0) { expect(c.startsWith('−')).toBe(true); expect(pc.startsWith('−')).toBe(true); }
      else if (d > 0) { expect(c.startsWith('+')).toBe(true); expect(pc.startsWith('+')).toBe(true); }
      else { expect(/^[+−]/.test(c)).toBe(false); expect(/^[+−]/.test(pc)).toBe(false); }
    }
  });
});

describe('formatPctSigned', () => {
  it('is formatPct with a real minus sign', () => {
    expect(formatPctSigned(-0.94)).toBe('−0.94%');
    expect(formatPctSigned(0.19)).toBe('+0.19%');
    expect(formatPctSigned(Number.NaN)).toBe('—');
    expect(formatPctSigned(-0.001)).toBe('0.00%');
    expect(formatPctSigned(0)).toBe('0.00%');
    expect(formatPct(-0.94)).toBe('-0.94%'); // the original is untouched
  });
  it('keeps formatPrice as it was', () => {
    expect(formatPrice(25719.45, 2)).toBe('25,719.45');
  });
});
