import { beforeEach, describe, expect, it } from 'vitest';
import { applyDisplay, chartFontPx, DEFAULT_DISPLAY, display, loadDisplay, parseDisplay, setDisplay, TEXT_SCALE, TEXT_SIZES } from './display';

function fakeRoot(): HTMLElement {
  const props = new Map<string, string>();
  return {
    dataset: {} as DOMStringMap,
    style: { setProperty: (k: string, v: string) => void props.set(k, v), getPropertyValue: (k: string) => props.get(k) ?? '' },
  } as unknown as HTMLElement;
}

function fakeStorage(initial: Record<string, string> = {}): Record<string, string> {
  const m = { ...initial };
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => (k in m ? m[k] : null),
    setItem: (k: string, v: string) => void (m[k] = v),
    removeItem: (k: string) => void delete m[k],
  };
  return m;
}

beforeEach(() => {
  fakeStorage();
  display.value = { ...DEFAULT_DISPLAY };
});

describe('parseDisplay', () => {
  it('reads what was saved', () => {
    expect(parseDisplay('{"size":"large","num":"mono","contrast":"high"}')).toEqual({ size: 'large', num: 'mono', contrast: 'high' });
  });
  it('replaces anything unknown, missing or damaged by the default, field by field', () => {
    expect(parseDisplay(null)).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplay('')).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplay('not json')).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplay('null')).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplay('[1,2]')).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplay('{"size":"huge","num":"mono","contrast":7}')).toEqual({ size: 'default', num: 'mono', contrast: 'normal' });
  });
  it('the default is the calm one: normal size, clean numbers, normal contrast', () => {
    expect(DEFAULT_DISPLAY).toEqual({ size: 'default', num: 'clean', contrast: 'normal' });
  });
});

describe('text scale', () => {
  it('gets bigger step by step, with 1 at the default', () => {
    expect(TEXT_SCALE.default).toBe(1);
    const order = TEXT_SIZES.map((t) => TEXT_SCALE[t.id]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
  });
  it('the chart axis text follows it (12 px at the default, never below 10)', () => {
    expect(chartFontPx({ ...DEFAULT_DISPLAY, size: 'default' })).toBe(12);
    expect(chartFontPx({ ...DEFAULT_DISPLAY, size: 'large' })).toBe(14);
    expect(chartFontPx({ ...DEFAULT_DISPLAY, size: 'xlarge' })).toBe(16);
    expect(chartFontPx({ ...DEFAULT_DISPLAY, size: 'small' })).toBeGreaterThanOrEqual(10);
  });
});

describe('applyDisplay / setDisplay', () => {
  it('puts the choices on the page', () => {
    const root = fakeRoot();
    applyDisplay(root, { size: 'xlarge', num: 'mono', contrast: 'high' });
    expect(root.style.getPropertyValue('--ts')).toBe(String(TEXT_SCALE.xlarge));
    expect(root.dataset.ts).toBe('xlarge');
    expect(root.dataset.num).toBe('mono');
    expect(root.dataset.contrast).toBe('high');
  });
  it('setDisplay changes one thing, keeps the rest, saves it and applies it', () => {
    const root = fakeRoot();
    const store = fakeStorage();
    setDisplay({ size: 'large' }, root);
    setDisplay({ contrast: 'high' }, root);
    expect(display.value).toEqual({ size: 'large', num: 'clean', contrast: 'high' });
    expect(JSON.parse(store['hdc.display.v1'])).toEqual({ size: 'large', num: 'clean', contrast: 'high' });
    expect(root.dataset.ts).toBe('large');
    expect(root.dataset.contrast).toBe('high');
    expect(loadDisplay()).toEqual({ size: 'large', num: 'clean', contrast: 'high' });
  });
  it('still applies the choice when the browser will not store it', () => {
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const root = fakeRoot();
    expect(loadDisplay()).toEqual(DEFAULT_DISPLAY);
    setDisplay({ size: 'large' }, root);
    expect(root.dataset.ts).toBe('large');
    expect(display.value.size).toBe('large');
  });
});
