// Trader Mode's screen layout: a tree of panels the user can resize, close, swap and add. Pure functions only (no DOM, no signals), so every
// rule is unit-tested; the screen just draws whatever tree this module hands it.
//
// The tree is binary. A SPLIT puts two children side by side ('row') or one above the other ('col'); `ratio` is the share of the first child.
// A LEAF is one panel showing one widget. A widget can be on the screen at most once — "add" offers only the ones that are not shown.

import { defaultStorage, type StorageLike } from '../ai/store';

export const WIDGETS = ['chart', 'chain', 'positions', 'straddle', 'payoff', 'levels', 'oichart', 'strategies'] as const;
export type WidgetId = (typeof WIDGETS)[number];

export const WIDGET_INFO: Record<WidgetId, { title: string; short: string; blurb: string }> = {
  chart: { title: 'Chart', short: 'Chart', blurb: 'The underlying’s price chart, with your breakevens, sold strikes and hedges drawn on it' },
  chain: { title: 'Option chain', short: 'Chain', blurb: 'Prices and open interest by strike, with a Sell / Buy ticket for one contract, a straddle or a strangle' },
  positions: { title: 'Positions', short: 'Positions', blurb: 'Open legs with Exit ½, Exit, +1 lot and Roll; exit by group; profit, credit captured, margin; risk rules' },
  straddle: { title: 'Straddle price', short: 'Straddle', blurb: 'The at-the-money call + put price through the day' },
  payoff: { title: 'Payoff at expiry', short: 'Payoff', blurb: 'Profit and loss of your open option positions at expiry' },
  levels: { title: 'Key levels', short: 'Levels', blurb: 'Support, resistance, max pain and PCR from open interest' },
  oichart: { title: 'Open interest chart', short: 'OI', blurb: 'Strike-wise open interest, as in the OI tab' },
  strategies: { title: 'Quick trade', short: 'Quick trade', blurb: 'One-tap straddle, strangle and iron fly (paper)' },
};

export type Dir = 'row' | 'col';
export interface Leaf {
  t: 'leaf';
  id: string;
  w: WidgetId;
}
export interface Split {
  t: 'split';
  id: string;
  dir: Dir;
  /** the first child's share of the split, 0..1 */
  ratio: number;
  a: Node;
  b: Node;
}
export type Node = Leaf | Split;

export const MIN_RATIO = 0.08;
export const MAX_RATIO = 0.92;
export const MAX_DEPTH = 8;

let seq = 0;
export const newId = (): string => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

export const leaf = (w: WidgetId): Leaf => ({ t: 'leaf', id: newId(), w });
export const split = (dir: Dir, ratio: number, a: Node, b: Node): Split => ({ t: 'split', id: newId(), dir, ratio: clampRatio(ratio), a, b });

export const clampRatio = (r: number): number => (Number.isFinite(r) ? Math.min(MAX_RATIO, Math.max(MIN_RATIO, r)) : 0.5);

// ------------------------------------------------------------------------------------------------ reading

/** every widget on the screen, left-to-right / top-to-bottom */
export function widgetsIn(n: Node | null): WidgetId[] {
  if (!n) return [];
  return n.t === 'leaf' ? [n.w] : [...widgetsIn(n.a), ...widgetsIn(n.b)];
}

/** the widgets that are NOT on the screen (what "Add" offers), in the catalogue's order */
export function hiddenWidgets(n: Node | null): WidgetId[] {
  const shown = new Set(widgetsIn(n));
  return WIDGETS.filter((w) => !shown.has(w));
}

export function findLeaf(n: Node | null, id: string): Leaf | null {
  if (!n) return null;
  if (n.t === 'leaf') return n.id === id ? n : null;
  return findLeaf(n.a, id) ?? findLeaf(n.b, id);
}

export function findWidget(n: Node | null, w: WidgetId): Leaf | null {
  if (!n) return null;
  if (n.t === 'leaf') return n.w === w ? n : null;
  return findWidget(n.a, w) ?? findWidget(n.b, w);
}

const countLeaves = (n: Node): number => (n.t === 'leaf' ? 1 : countLeaves(n.a) + countLeaves(n.b));
const depthOf = (n: Node): number => (n.t === 'leaf' ? 1 : 1 + Math.max(depthOf(n.a), depthOf(n.b)));

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** where each panel lands in a box of `w`×`h` (the same maths the screen's flex layout follows, with `gap` px between panels) */
export function rects(n: Node | null, w: number, h: number, gap = 6): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const walk = (node: Node, x: number, y: number, ww: number, hh: number): void => {
    if (node.t === 'leaf') {
      out.set(node.id, { x, y, w: ww, h: hh });
      return;
    }
    if (node.dir === 'row') {
      const avail = Math.max(0, ww - gap);
      const wa = avail * node.ratio;
      walk(node.a, x, y, wa, hh);
      walk(node.b, x + wa + gap, y, avail - wa, hh);
    } else {
      const avail = Math.max(0, hh - gap);
      const ha = avail * node.ratio;
      walk(node.a, x, y, ww, ha);
      walk(node.b, x, y + ha + gap, ww, avail - ha);
    }
  };
  if (n) walk(n, 0, 0, w, h);
  return out;
}

// ------------------------------------------------------------------------------------------------ changing

function mapNode(n: Node, f: (x: Node) => Node | null): Node | null {
  const hit = f(n);
  if (hit !== n) return hit;
  if (n.t === 'leaf') return n;
  const a = mapNode(n.a, f);
  const b = mapNode(n.b, f);
  if (a === n.a && b === n.b) return n;
  if (a === null) return b;
  if (b === null) return a;
  return { ...n, a, b };
}

/** take a panel off the screen; its neighbour takes the room. Removing the last panel leaves an empty screen (null). */
export function removeLeaf(tree: Node | null, id: string): Node | null {
  if (!tree) return null;
  return mapNode(tree, (n) => (n.t === 'leaf' && n.id === id ? null : n));
}

/** show a different widget in this panel. A widget that is already on the screen swaps places with this panel's. */
export function replaceLeaf(tree: Node | null, id: string, w: WidgetId): Node | null {
  if (!tree) return null;
  const here = findLeaf(tree, id);
  if (!here || here.w === w) return tree;
  const other = findWidget(tree, w);
  return mapNode(tree, (n) => {
    if (n.t !== 'leaf') return n;
    if (n.id === id) return { ...n, w };
    if (other && n.id === other.id) return { ...n, w: here.w };
    return n;
  });
}

/** put a new widget next to a panel (right of it for 'row', below it for 'col'; `before` = left / above). Ignored when the widget is already shown. */
export function splitLeaf(tree: Node | null, id: string, dir: Dir, w: WidgetId, before = false, ratio = 0.5): Node | null {
  if (!tree) return leaf(w);
  if (findWidget(tree, w) || !findLeaf(tree, id)) return tree;
  if (countLeaves(tree) >= WIDGETS.length) return tree;
  const next = mapNode(tree, (n) => {
    if (n.t !== 'leaf' || n.id !== id) return n;
    const fresh = leaf(w);
    return before ? split(dir, 1 - ratio, fresh, n) : split(dir, ratio, n, fresh);
  });
  return next && depthOf(next) <= MAX_DEPTH ? next : tree;
}

/** change where the divider of a split sits (kept away from the edges so no panel can be dragged shut) */
export function setRatio(tree: Node | null, splitId: string, ratio: number): Node | null {
  if (!tree) return null;
  return mapNode(tree, (n) => (n.t === 'split' && n.id === splitId ? { ...n, ratio: clampRatio(ratio) } : n));
}

/**
 * Add a widget somewhere sensible: it takes half of the biggest panel on the screen, along that panel's longer side.
 * `box` is the size of the area the panels live in (it decides which panel is the biggest).
 */
export function addWidget(tree: Node | null, w: WidgetId, box: { w: number; h: number }): Node | null {
  if (!tree) return leaf(w);
  if (findWidget(tree, w)) return tree;
  const r = rects(tree, Math.max(1, box.w), Math.max(1, box.h));
  let best: { id: string; area: number; wide: boolean } | null = null;
  for (const [id, rc] of r) {
    const area = rc.w * rc.h;
    if (!best || area > best.area) best = { id, area, wide: rc.w >= rc.h };
  }
  if (!best) return tree;
  return splitLeaf(tree, best.id, best.wide ? 'row' : 'col', w);
}

// ------------------------------------------------------------------------------------------------ presets

export interface Preset {
  id: string;
  label: string;
  blurb: string;
  build: () => Node;
}

export const PRESETS: Preset[] = [
  {
    id: 'desk',
    label: 'Trade desk',
    blurb: 'Chart (with the straddle under it) and the option chain on top — pick a price, then Sell or Buy; payoff and your positions with Exit, +1 lot and Roll below',
    build: () => split('col', 0.58, split('row', 0.5, split('col', 0.72, leaf('chart'), leaf('straddle')), leaf('chain')), split('row', 0.3, leaf('payoff'), leaf('positions'))),
  },
  {
    id: 'chart-first',
    label: 'Chart first',
    blurb: 'Big chart with the straddle under it; chain, quick trade and positions on the right',
    build: () => split('row', 0.62, split('col', 0.72, leaf('chart'), leaf('straddle')), split('col', 0.47, leaf('chain'), split('col', 0.56, leaf('strategies'), leaf('positions')))),
  },
  {
    id: 'cockpit',
    label: 'Cockpit',
    blurb: 'Everything at once: chart, chain, quick trade, payoff, positions and OI levels',
    build: () =>
      split(
        'col',
        0.74,
        split('row', 0.42, split('col', 0.66, leaf('chart'), leaf('straddle')), split('row', 0.56, leaf('chain'), split('col', 0.45, leaf('strategies'), leaf('payoff')))),
        split('row', 0.7, leaf('positions'), leaf('levels')),
      ),
  },
  {
    id: 'chart-chain',
    label: 'Chart + chain',
    blurb: 'Just the chart, the chain and your positions',
    build: () => split('row', 0.58, leaf('chart'), split('col', 0.62, leaf('chain'), leaf('positions'))),
  },
  {
    id: 'oi-desk',
    label: 'OI desk',
    blurb: 'No chart: chain, open interest and key levels, straddle and positions',
    build: () => split('row', 0.5, split('col', 0.6, leaf('chain'), leaf('levels')), split('col', 0.34, leaf('straddle'), split('col', 0.55, leaf('oichart'), leaf('positions')))),
  },
];

export const DEFAULT_PRESET = 'desk';
export const defaultLayout = (): Node => (PRESETS.find((p) => p.id === DEFAULT_PRESET) ?? PRESETS[0]).build();

// ------------------------------------------------------------------------------------------------ saved layout

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isWidget = (x: unknown): x is WidgetId => typeof x === 'string' && (WIDGETS as readonly string[]).includes(x);

/**
 * Turn anything (an old save, hand-edited or corrupt JSON) into a valid tree: unknown widgets and widgets shown twice are dropped, ratios are
 * clamped, ids are made unique, and absurdly deep trees are refused. `undefined` = not usable (the caller falls back to the default).
 */
export function normalizeTree(raw: unknown): Node | null | undefined {
  if (raw === null) return null;
  const seen = new Set<WidgetId>();
  const ids = new Set<string>();
  const uniqueId = (v: unknown): string => {
    let id = typeof v === 'string' && v.length > 0 && v.length <= 40 ? v : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    return id;
  };
  const walk = (x: unknown, depth: number): Node | null => {
    if (!isObj(x) || depth > MAX_DEPTH) return null;
    if (x.t === 'leaf') {
      if (!isWidget(x.w) || seen.has(x.w)) return null;
      seen.add(x.w);
      return { t: 'leaf', id: uniqueId(x.id), w: x.w };
    }
    if (x.t === 'split' && (x.dir === 'row' || x.dir === 'col')) {
      const id = uniqueId(x.id);
      const a = walk(x.a, depth + 1);
      const b = walk(x.b, depth + 1);
      if (!a) return b;
      if (!b) return a;
      return { t: 'split', id, dir: x.dir, ratio: clampRatio(typeof x.ratio === 'number' ? x.ratio : 0.5), a, b };
    }
    return null;
  };
  const tree = walk(raw, 1);
  return tree ?? undefined;
}

export const LAYOUT_KEY = 'hdc.trader.layout.v1';

/** the saved layout, or the default one for a first visit or unreadable data. A deliberately emptied screen is remembered as empty. */
export function loadLayout(storage: StorageLike = defaultStorage()): Node | null {
  try {
    const raw = storage.getItem(LAYOUT_KEY);
    if (raw) {
      const j: unknown = JSON.parse(raw);
      if (isObj(j) && j.v === 1) {
        const t = normalizeTree(j.tree);
        if (t !== undefined) return t;
      }
    }
  } catch {
    /* corrupt or blocked: start from the default */
  }
  return defaultLayout();
}

export function saveLayout(tree: Node | null, storage: StorageLike = defaultStorage()): void {
  try {
    storage.setItem(LAYOUT_KEY, JSON.stringify({ v: 1, tree }));
  } catch {
    /* storage full or blocked: the layout lasts until the tab closes */
  }
}

// ------------------------------------------------------------------------------------------------ the phone version

/** On a phone the chart sits on top and the other widgets are tabs under it; the user picks which tabs, and how tall the chart is. */
export type ChartSize = 'small' | 'medium' | 'large';
export const CHART_SIZES: readonly ChartSize[] = ['small', 'medium', 'large'];
export const PHONE_TAB_WIDGETS: readonly WidgetId[] = WIDGETS.filter((w) => w !== 'chart');
export const DEFAULT_PHONE_TABS: readonly WidgetId[] = ['chain', 'positions', 'straddle', 'payoff'];

export interface PhoneLayout {
  tabs: WidgetId[];
  chart: ChartSize;
  /** a phone can hide the chart altogether (the tabs then take the whole page) */
  showChart: boolean;
}

export const defaultPhoneLayout = (): PhoneLayout => ({ tabs: [...DEFAULT_PHONE_TABS], chart: 'medium', showChart: true });

export function normalizePhoneLayout(raw: unknown): PhoneLayout {
  const d = defaultPhoneLayout();
  if (!isObj(raw)) return d;
  const tabs: WidgetId[] = [];
  if (Array.isArray(raw.tabs)) {
    for (const t of raw.tabs) if (isWidget(t) && t !== 'chart' && !tabs.includes(t)) tabs.push(t);
  }
  return {
    tabs: Array.isArray(raw.tabs) ? tabs : d.tabs,
    chart: (CHART_SIZES as readonly unknown[]).includes(raw.chart) ? (raw.chart as ChartSize) : d.chart,
    showChart: raw.showChart !== false,
  };
}

export const PHONE_KEY = 'hdc.trader.phone.v1';

export function loadPhoneLayout(storage: StorageLike = defaultStorage()): PhoneLayout {
  try {
    const raw = storage.getItem(PHONE_KEY);
    if (raw) return normalizePhoneLayout(JSON.parse(raw));
  } catch {
    /* fall through */
  }
  return defaultPhoneLayout();
}

export function savePhoneLayout(p: PhoneLayout, storage: StorageLike = defaultStorage()): void {
  try {
    storage.setItem(PHONE_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}
