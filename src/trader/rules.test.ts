import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../ai/store';
import { loadRules, NO_RULE, normalizeRules, parseAmount, ruleHit, RULES_KEY, saveRules } from './rules';

describe('rule hits', () => {
  const on = { on: true, target: 5000, stop: 3000 };
  it('fires at the target and at the stop, not before', () => {
    expect(ruleHit(on, 4999.99)).toBeNull();
    expect(ruleHit(on, 5000)).toBe('target');
    expect(ruleHit(on, 9000)).toBe('target');
    expect(ruleHit(on, -2999.99)).toBeNull();
    expect(ruleHit(on, -3000)).toBe('stop');
    expect(ruleHit(on, 0)).toBeNull();
  });
  it('does nothing when off, when only one side is set, or when the profit is unknown', () => {
    expect(ruleHit({ ...on, on: false }, 99999)).toBeNull();
    expect(ruleHit({ on: true, target: null, stop: 100 }, 5000)).toBeNull();
    expect(ruleHit({ on: true, target: 100, stop: null }, -5000)).toBeNull();
    expect(ruleHit(on, undefined)).toBeNull();
    expect(ruleHit(on, NaN)).toBeNull();
    expect(ruleHit(NO_RULE, 1e6)).toBeNull();
  });
});

describe('amounts', () => {
  it('reads what people type', () => {
    expect(parseAmount('5000')).toBe(5000);
    expect(parseAmount(' ₹5,000 ')).toBe(5000);
    expect(parseAmount('1250.5')).toBe(1250.5);
    expect(parseAmount('')).toBeNull();
    for (const bad of ['0', '-5', 'abc', '1e5', '12.345', '1,2,x', '999999999999']) expect(parseAmount(bad)).toBeUndefined();
  });
});

describe('saved rules', () => {
  it('round-trips and survives damage', () => {
    const st = new MemoryStorage();
    saveRules({ NIFTY: { on: true, target: 5000, stop: null } }, st);
    expect(loadRules(st)).toEqual({ NIFTY: { on: true, target: 5000, stop: null } });
    st.setItem(RULES_KEY, '{{');
    expect(loadRules(st)).toEqual({});
    st.setItem(RULES_KEY, JSON.stringify({ v: 2, rules: {} }));
    expect(loadRules(st)).toEqual({});
    expect(loadRules(new MemoryStorage())).toEqual({});
  });
  it('drops rules that are empty, have bad amounts or names, and never turns on by itself', () => {
    expect(normalizeRules({ NIFTY: { on: 'yes', target: 100, stop: -5 }, 'bad name': { on: true, target: 1 }, X: { on: true, target: null, stop: null }, Y: 5, Z: { target: 7, stop: 'a' } })).toEqual({
      NIFTY: { on: false, target: 100, stop: null },
      Z: { on: false, target: 7, stop: null },
    });
    expect(normalizeRules(null)).toEqual({});
    expect(normalizeRules([1])).toEqual({});
  });
});
