import { describe, expect, it } from 'vitest';
import { layerCount, popLayer, type NavState } from './phone';

const st = (over: Partial<NavState> = {}): NavState => ({ tab: 'watch', draw: false, dialog: null, ...over });

describe('smart back — layers', () => {
  it('the watchlist is the root: zero layers', () => {
    expect(layerCount(st(), true)).toBe(0);
  });
  it('the chart, alerts and settings are one layer each', () => {
    expect(layerCount(st({ tab: null }), true)).toBe(1);
    expect(layerCount(st({ tab: 'alerts' }), true)).toBe(1);
    expect(layerCount(st({ tab: 'oi' }), true)).toBe(1);
    expect(layerCount(st({ tab: 'settings' }), true)).toBe(1);
  });
  it('the drawing sheet and dialogs add a layer on top', () => {
    expect(layerCount(st({ tab: null, draw: true }), true)).toBe(2);
    expect(layerCount(st({ tab: null, dialog: 'search' }), true)).toBe(2);
    expect(layerCount(st({ tab: null, draw: true, dialog: 'alert' }), true)).toBe(3);
    expect(layerCount(st({ dialog: 'search' }), true)).toBe(1); // a dialog opened from the watchlist
  });
  it('a desktop / wide screen has no layers at all (the browser history is left alone)', () => {
    expect(layerCount(st({ tab: null, draw: true, dialog: 'search' }), false)).toBe(0);
  });
});

describe('smart back — what Back does', () => {
  it('peels one layer at a time: dialog → drawing sheet → chart → watchlist', () => {
    let s = st({ tab: null, draw: true, dialog: 'alert' });
    s = popLayer(s);
    expect(s).toEqual({ tab: null, draw: true, dialog: null });
    s = popLayer(s);
    expect(s).toEqual({ tab: null, draw: false, dialog: null });
    s = popLayer(s);
    expect(s).toEqual(st());
    expect(layerCount(s, true)).toBe(0);
  });
  it('from alerts or settings Back goes to the watchlist', () => {
    expect(popLayer(st({ tab: 'alerts' })).tab).toBe('watch');
    expect(popLayer(st({ tab: 'settings' })).tab).toBe('watch');
    expect(popLayer(st({ tab: 'oi' })).tab).toBe('watch');
  });
  it('on the watchlist there is nothing to peel (the phone then closes the app)', () => {
    const s = st();
    expect(popLayer(s)).toBe(s);
  });
  it('every Back press removes exactly one layer', () => {
    let s = st({ tab: null, draw: true, dialog: 'search' });
    for (let n = layerCount(s, true); n > 0; n--) {
      const before = layerCount(s, true);
      s = popLayer(s);
      expect(layerCount(s, true)).toBe(before - 1);
    }
    expect(layerCount(s, true)).toBe(0);
  });
});
