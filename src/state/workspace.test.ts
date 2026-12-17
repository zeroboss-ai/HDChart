import { describe, it, expect } from 'vitest';
import { defaultWorkspace, fitPanels, loadWorkspace, newPanel, normalizeWorkspace, saveWorkspace, LAYOUTS } from './workspace';

describe('normalizeWorkspace', () => {
  it('returns defaults for junk', () => {
    for (const junk of [null, undefined, 5, 'x', [], {}]) {
      const w = normalizeWorkspace(junk);
      expect(w.panels.length).toBe(1);
      expect(w.active).toBe(w.panels[0].id);
    }
  });
  it('repairs invalid fields but keeps valid ones', () => {
    const w = normalizeWorkspace({
      layout: '4',
      panels: [{ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'nonsense', scale: 'log' }, { symbolId: 'bad symbol!' }],
      theme: 'light',
      sync: { time: true },
      magnet: 'strong',
      watchlist: ['NSE:TCS', 5, 'x y'],
      tz: 'Asia/Kolkata',
    });
    expect(w.layout).toBe('4');
    expect(w.panels.length).toBe(4); // filled up to the layout
    expect(w.panels[0]).toMatchObject({ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'candles', scale: 'log' });
    expect(w.theme).toBe('light');
    expect(w.sync).toEqual({ crosshair: true, time: true, symbol: false, interval: false });
    expect(w.magnet).toBe('strong');
    // the old single `watchlist` array becomes the first list, with invalid entries dropped
    expect(w.lists.length).toBe(1);
    expect(w.lists[0].items).toEqual([{ kind: 'sym', id: 'NSE:TCS' }]);
    expect(w.activeList).toBe(w.lists[0].uid);
    expect(w.tz).toBe('Asia/Kolkata');
  });
  it('gives duplicate panel ids unique ids and fixes a dangling active id', () => {
    const w = normalizeWorkspace({ layout: '2', panels: [{ id: 'z', symbolId: 'SIM:DEMO' }, { id: 'z', symbolId: 'SIM:DEMO' }], active: 'missing' });
    expect(new Set(w.panels.map((p) => p.id)).size).toBe(2);
    expect(w.panels.some((p) => p.id === w.active)).toBe(true);
  });
  it('drops malformed indicators', () => {
    const w = normalizeWorkspace({ panels: [{ symbolId: 'SIM:DEMO', indicators: [{ uid: 'u', defId: 'rsi', inputs: { len: 9 } }, { nope: 1 }] }] });
    expect(w.panels[0].indicators).toEqual([{ uid: 'u', defId: 'rsi', inputs: { len: 9 }, visible: true, colors: undefined }]);
  });
});

describe('compare symbol', () => {
  it('keeps a valid compare id and drops junk, empty values and a self-comparison', () => {
    const w = normalizeWorkspace({
      layout: '4',
      panels: [
        { symbolId: 'BINANCE:BTCUSDT', compare: 'NSE:RELIANCE' },
        { symbolId: 'BINANCE:BTCUSDT', compare: 'BINANCE:BTCUSDT' },
        { symbolId: 'BINANCE:BTCUSDT', compare: 'no colon' },
        { symbolId: 'BINANCE:BTCUSDT', compare: 42 },
      ],
    });
    expect(w.panels[0].compare).toBe('NSE:RELIANCE');
    expect(w.panels[1].compare).toBeUndefined();
    expect(w.panels[2].compare).toBeUndefined();
    expect(w.panels[3].compare).toBeUndefined();
    expect('compare' in w.panels[1]).toBe(false);
  });
});

describe('layouts', () => {
  it('fitPanels trims or extends using the last panel as the seed', () => {
    const base = [newPanel('NSE:TCS', '5m')];
    const six = fitPanels(base, '6');
    expect(six.length).toBe(LAYOUTS['6'].panels);
    expect(six.every((p) => p.symbolId === 'NSE:TCS' && p.interval === '5m')).toBe(true);
    expect(new Set(six.map((p) => p.id)).size).toBe(6);
    expect(fitPanels(six, '2').length).toBe(2);
  });
});

describe('persistence', () => {
  it('round-trips through storage and survives corrupt data', () => {
    const mem = new Map<string, string>();
    const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const w = defaultWorkspace();
    w.theme = 'light';
    saveWorkspace(w, st);
    expect(loadWorkspace(st).theme).toBe('light');
    mem.set('zt.workspace.v1', '{not json');
    expect(loadWorkspace(st).panels.length).toBe(1);
    expect(loadWorkspace(null).panels.length).toBe(1);
  });
});
