import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../ai/store';
import {
  DEFAULT_PHONE_TABS,
  DEFAULT_PRESET,
  LAYOUT_KEY,
  MAX_RATIO,
  MIN_RATIO,
  PHONE_KEY,
  PRESETS,
  WIDGETS,
  addWidget,
  defaultLayout,
  findWidget,
  hiddenWidgets,
  leaf,
  loadLayout,
  loadPhoneLayout,
  normalizePhoneLayout,
  normalizeTree,
  rects,
  removeLeaf,
  replaceLeaf,
  saveLayout,
  savePhoneLayout,
  setRatio,
  split,
  splitLeaf,
  widgetsIn,
  type Node,
} from './layout';

const ids = (n: Node | null): string[] => (n === null ? [] : n.t === 'leaf' ? [n.id] : [n.id, ...ids(n.a), ...ids(n.b)]);

describe('presets', () => {
  it('every preset is a valid tree with each widget at most once, and the default has a chart', () => {
    for (const p of PRESETS) {
      const t = p.build();
      const w = widgetsIn(t);
      expect(new Set(w).size, p.id).toBe(w.length);
      expect(w.length, p.id).toBeGreaterThanOrEqual(3);
      expect(new Set(ids(t)).size, p.id).toBe(ids(t).length);
      expect(normalizeTree(JSON.parse(JSON.stringify(t))), p.id).toEqual(t);
    }
    expect(widgetsIn(defaultLayout())).toContain('chart');
  });
  it('the default (Trade desk) has the chart, the straddle, the chain, the payoff and the positions', () => {
    expect(DEFAULT_PRESET).toBe('desk');
    expect(widgetsIn(defaultLayout()).sort()).toEqual(['chain', 'chart', 'payoff', 'positions', 'straddle']);
  });
  it('Chart first is still there for anyone who prefers it', () => {
    expect(widgetsIn(PRESETS.find((p) => p.id === 'chart-first')!.build()).sort()).toEqual(['chain', 'chart', 'positions', 'straddle', 'strategies']);
  });
});

describe('removing, replacing, splitting', () => {
  const t = split('row', 0.6, leaf('chart'), split('col', 0.5, leaf('chain'), leaf('positions')));
  const chart = findWidget(t, 'chart')!;
  const chain = findWidget(t, 'chain')!;

  it('removing a panel gives its room to the neighbour', () => {
    const r = removeLeaf(t, chart.id)!;
    expect(r.t).toBe('split');
    expect(widgetsIn(r)).toEqual(['chain', 'positions']);
    const r2 = removeLeaf(t, chain.id)!;
    expect(widgetsIn(r2)).toEqual(['chart', 'positions']);
    expect((r2 as Extract<Node, { t: 'split' }>).ratio).toBe(0.6); // the outer divider stays where the user put it
  });
  it('removing the last panel empties the screen; removing an unknown id changes nothing', () => {
    expect(removeLeaf(leaf('chart'), 'nope')).not.toBeNull();
    const only = leaf('chart');
    expect(removeLeaf(only, only.id)).toBeNull();
    expect(removeLeaf(null, 'x')).toBeNull();
    expect(removeLeaf(t, 'nope')).toBe(t);
  });
  it('replacing shows another widget in the same place', () => {
    const r = replaceLeaf(t, chain.id, 'levels')!;
    expect(widgetsIn(r)).toEqual(['chart', 'levels', 'positions']);
    expect(findWidget(r, 'levels')!.id).toBe(chain.id);
  });
  it('replacing with a widget that is already shown swaps the two', () => {
    const r = replaceLeaf(t, chain.id, 'positions')!;
    expect(widgetsIn(r)).toEqual(['chart', 'positions', 'chain']);
    expect(new Set(widgetsIn(r)).size).toBe(3);
  });
  it('splitting adds the widget beside a panel, before or after, but never twice', () => {
    const r = splitLeaf(t, chart.id, 'col', 'straddle')!;
    expect(widgetsIn(r)).toEqual(['chart', 'straddle', 'chain', 'positions']);
    const b = splitLeaf(t, chart.id, 'row', 'straddle', true)!;
    expect(widgetsIn(b)).toEqual(['straddle', 'chart', 'chain', 'positions']);
    expect(splitLeaf(t, chart.id, 'row', 'chain')).toBe(t); // already on screen
    expect(splitLeaf(t, 'nope', 'row', 'levels')).toBe(t);
    expect(widgetsIn(splitLeaf(null, 'x', 'row', 'levels'))).toEqual(['levels']);
  });
  it('is not mutated: the old tree still has its old panels', () => {
    const before = JSON.stringify(t);
    removeLeaf(t, chart.id);
    replaceLeaf(t, chain.id, 'levels');
    splitLeaf(t, chart.id, 'row', 'levels');
    setRatio(t, (t as Extract<Node, { t: 'split' }>).id, 0.2);
    expect(JSON.stringify(t)).toBe(before);
  });
});

describe('resizing', () => {
  it('keeps every divider away from the edges so no panel can be dragged shut', () => {
    const s = split('row', 0.5, leaf('chart'), leaf('chain')) as Extract<Node, { t: 'split' }>;
    expect((setRatio(s, s.id, -3) as typeof s).ratio).toBe(MIN_RATIO);
    expect((setRatio(s, s.id, 9) as typeof s).ratio).toBe(MAX_RATIO);
    expect((setRatio(s, s.id, Number.NaN) as typeof s).ratio).toBe(0.5);
    expect((setRatio(s, s.id, 0.3) as typeof s).ratio).toBe(0.3);
    expect(setRatio(s, 'nope', 0.3)).toBe(s);
  });
  it('finds the panel sizes the way the screen lays them out', () => {
    const s = split('row', 0.75, leaf('chart'), leaf('chain'));
    const r = rects(s, 1006, 500, 6);
    const [a, b] = [...r.values()];
    expect(a.w).toBeCloseTo(750, 5);
    expect(b.w).toBeCloseTo(250, 5);
    expect(b.x).toBeCloseTo(756, 5);
    expect(a.h).toBe(500);
  });
});

describe('adding a widget', () => {
  it('on an empty screen it becomes the only panel', () => {
    expect(widgetsIn(addWidget(null, 'levels', { w: 800, h: 600 }))).toEqual(['levels']);
  });
  it('takes half of the biggest panel, along its longer side', () => {
    const t = split('row', 0.7, leaf('chart'), leaf('chain'));
    const wide = addWidget(t, 'levels', { w: 1400, h: 600 })!; // the chart is 70 % of 1400 wide, 600 tall → wider than tall → split side by side
    expect(widgetsIn(wide)).toEqual(['chart', 'levels', 'chain']);
    expect(((wide as Extract<Node, { t: 'split' }>).a as Extract<Node, { t: 'split' }>).dir).toBe('row');
    const tall = addWidget(t, 'levels', { w: 500, h: 1200 })!; // 350 × 1200: taller than wide → stacked
    expect(((tall as Extract<Node, { t: 'split' }>).a as Extract<Node, { t: 'split' }>).dir).toBe('col');
  });
  it('does nothing for a widget that is already shown, and stops when every widget is on the screen', () => {
    const t = defaultLayout();
    expect(addWidget(t, 'chart', { w: 1000, h: 700 })).toBe(t);
    let cur: Node | null = t;
    for (const w of hiddenWidgets(t)) cur = addWidget(cur, w, { w: 1400, h: 800 });
    expect(widgetsIn(cur).sort()).toEqual([...WIDGETS].sort());
    expect(hiddenWidgets(cur)).toEqual([]);
  });
  it('lists the hidden widgets in catalogue order', () => {
    expect(hiddenWidgets(defaultLayout())).toEqual(['levels', 'oichart', 'strategies']);
    expect(hiddenWidgets(null)).toEqual([...WIDGETS]);
  });
});

describe('saved layouts', () => {
  it('round-trips through storage', () => {
    const st = new MemoryStorage();
    const t = defaultLayout();
    saveLayout(t, st);
    expect(loadLayout(st)).toEqual(t);
  });
  it('remembers a screen that was emptied on purpose', () => {
    const st = new MemoryStorage();
    saveLayout(null, st);
    expect(loadLayout(st)).toBeNull();
  });
  it('falls back to the default for nothing, corrupt JSON or the wrong shape', () => {
    const st = new MemoryStorage();
    const d = widgetsIn(defaultLayout());
    expect(widgetsIn(loadLayout(st))).toEqual(d);
    st.setItem(LAYOUT_KEY, '{nope');
    expect(widgetsIn(loadLayout(st))).toEqual(d);
    st.setItem(LAYOUT_KEY, JSON.stringify({ v: 2, tree: null }));
    expect(widgetsIn(loadLayout(st))).toEqual(d);
    st.setItem(LAYOUT_KEY, JSON.stringify({ v: 1, tree: { t: 'banana' } }));
    expect(widgetsIn(loadLayout(st))).toEqual(d);
  });
  it('never throws when storage refuses', () => {
    const bad = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => undefined,
    };
    expect(() => saveLayout(defaultLayout(), bad)).not.toThrow();
    expect(widgetsIn(loadLayout(bad))).toEqual(widgetsIn(defaultLayout()));
  });
  it('cleans a hand-edited tree: unknown widgets, repeats, wild ratios, duplicate ids', () => {
    const raw = {
      t: 'split', id: 'a', dir: 'row', ratio: 7,
      a: { t: 'leaf', id: 'x', w: 'chart' },
      b: { t: 'split', id: 'a', dir: 'col', ratio: -1, a: { t: 'leaf', id: 'x', w: 'chart' }, b: { t: 'split', id: 'q', dir: 'col', ratio: 0.5, a: { t: 'leaf', id: 'z', w: 'unicorn' }, b: { t: 'leaf', id: 'y', w: 'levels' } } },
    };
    const t = normalizeTree(raw) as Node;
    expect(widgetsIn(t)).toEqual(['chart', 'levels']);
    expect(new Set(ids(t)).size).toBe(ids(t).length);
    expect((t as Extract<Node, { t: 'split' }>).ratio).toBe(MAX_RATIO);
  });
  it('refuses absurdly deep trees instead of hanging on them', () => {
    let deep: unknown = { t: 'leaf', id: 'l', w: 'chart' };
    for (let i = 0; i < 40; i++) deep = { t: 'split', id: `s${i}`, dir: 'row', ratio: 0.5, a: deep, b: { t: 'leaf', id: `m${i}`, w: 'levels' } };
    const t = normalizeTree(deep);
    expect(t === undefined || widgetsIn(t).length <= 2).toBe(true);
  });
});

describe('the phone version', () => {
  it('starts with the default tabs and a medium chart', () => {
    const p = loadPhoneLayout(new MemoryStorage());
    expect(p.tabs).toEqual([...DEFAULT_PHONE_TABS]);
    expect(p.chart).toBe('medium');
    expect(p.showChart).toBe(true);
  });
  it('keeps the chosen tabs, drops the chart and repeats, and may be empty', () => {
    const p = normalizePhoneLayout({ tabs: ['levels', 'chart', 'levels', 'zzz', 'oichart'], chart: 'large', showChart: false });
    expect(p).toEqual({ tabs: ['levels', 'oichart'], chart: 'large', showChart: false });
    expect(normalizePhoneLayout({ tabs: [] }).tabs).toEqual([]);
    expect(normalizePhoneLayout({ tabs: 'x', chart: 'huge' })).toEqual({ tabs: [...DEFAULT_PHONE_TABS], chart: 'medium', showChart: true });
    expect(normalizePhoneLayout(null).tabs).toEqual([...DEFAULT_PHONE_TABS]);
  });
  it('round-trips and survives bad storage', () => {
    const st = new MemoryStorage();
    savePhoneLayout({ tabs: ['levels'], chart: 'small', showChart: true }, st);
    expect(loadPhoneLayout(st)).toEqual({ tabs: ['levels'], chart: 'small', showChart: true });
    st.setItem(PHONE_KEY, '{{');
    expect(loadPhoneLayout(st).tabs).toEqual([...DEFAULT_PHONE_TABS]);
  });
});
