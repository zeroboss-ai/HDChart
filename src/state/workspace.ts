// Workspace model (layout, panels, sync, watchlist, theme) + persistence. Pure functions + a tiny signal store.
// Persistence uses localStorage inside try/catch (private mode / blocked storage must not break the app).

import { signal, computed } from '@preact/signals';
import type { IndicatorInstance } from '../indicators/types';
import { INTERVALS, type Interval } from '../types';
import { DEFAULT_APPEARANCE, normalizeAppearance, type Appearance } from './appearance';
import { MAX_LISTS, addSym, cleanName, defaultList, hasSym, newWatchUid, normalizeLists, removeSym, type WatchList } from './watchlist';

export type ChartType = 'candles' | 'hollow' | 'heikin' | 'bars' | 'line' | 'area' | 'baseline' | 'footprint';
export const CHART_TYPES: ChartType[] = ['candles', 'hollow', 'heikin', 'bars', 'line', 'area', 'baseline', 'footprint'];
export type ScaleMode = 'normal' | 'log' | 'percent';
export type LayoutId = '1' | '2' | '2v' | '3' | '4' | '6';
export const LAYOUTS: Record<LayoutId, { panels: number; label: string }> = {
  '1': { panels: 1, label: 'Single chart' },
  '2': { panels: 2, label: '2 side by side' },
  '2v': { panels: 2, label: '2 stacked' },
  '3': { panels: 3, label: '1 + 2' },
  '4': { panels: 4, label: '2 × 2' },
  '6': { panels: 6, label: '3 × 2' },
};
export type ThemeId = 'dark' | 'light';
export type Magnet = 'off' | 'weak' | 'strong';

export interface PanelState {
  id: string;
  symbolId: string;
  interval: Interval;
  chartType: ChartType;
  scale: ScaleMode;
  showVolume: boolean;
  indicators: IndicatorInstance[];
  /** overlays on the price pane */
  volumeProfile: boolean;
  heatmap: boolean;
  /** footprint row height relative to the automatic size (0.5 = finer, 2 = coarser) */
  fpMult: number;
  /** a second symbol drawn on top of this chart as a line (price scale switches to Percentage while it is on) */
  compare?: string;
}

export const FP_MULTS = [0.5, 1, 2, 4, 8] as const;

export interface SyncState {
  crosshair: boolean;
  time: boolean;
  symbol: boolean;
  interval: boolean;
}

export interface Workspace {
  v: 1;
  layout: LayoutId;
  panels: PanelState[];
  active: string;
  sync: SyncState;
  theme: ThemeId;
  /** 'local' = browser time zone, otherwise an IANA zone like Asia/Kolkata */
  tz: string;
  /** named watchlists (each an ordered mix of symbols and section headers) and the one being shown */
  lists: WatchList[];
  activeList: string;
  /** candle colours and grid lines */
  appearance: Appearance;
  magnet: Magnet;
}

let pid = 0;
export const newPanelId = (): string => `p${Date.now().toString(36)}${(pid++).toString(36)}`;

export function newPanel(symbolId: string, interval: Interval = '15m'): PanelState {
  return { id: newPanelId(), symbolId, interval, chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 };
}

export function defaultWorkspace(): Workspace {
  const p = newPanel('BINANCE:BTCUSDT', '15m');
  const list = defaultList();
  return {
    v: 1,
    layout: '1',
    panels: [p],
    active: p.id,
    sync: { crosshair: true, time: false, symbol: false, interval: false },
    theme: 'dark',
    tz: 'local',
    lists: [list],
    activeList: list.uid,
    appearance: { ...DEFAULT_APPEARANCE },
    magnet: 'weak',
  };
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

function normalizePanel(raw: unknown): PanelState | null {
  if (!isObj(raw) || typeof raw.symbolId !== 'string' || !/^[A-Z][A-Z0-9]*:[\w.&-]+$/i.test(raw.symbolId)) return null;
  const interval = INTERVALS.includes(raw.interval as Interval) ? (raw.interval as Interval) : '15m';
  const chartType = CHART_TYPES.includes(raw.chartType as ChartType) ? (raw.chartType as ChartType) : 'candles';
  const scale = (['normal', 'log', 'percent'] as const).includes(raw.scale as ScaleMode) ? (raw.scale as ScaleMode) : 'normal';
  const inds: IndicatorInstance[] = [];
  if (Array.isArray(raw.indicators)) {
    for (const i of raw.indicators.slice(0, 20)) {
      if (isObj(i) && typeof i.uid === 'string' && typeof i.defId === 'string') {
        inds.push({ uid: i.uid, defId: i.defId, inputs: isObj(i.inputs) ? (i.inputs as IndicatorInstance['inputs']) : {}, visible: i.visible !== false, colors: isObj(i.colors) ? (i.colors as Record<string, string>) : undefined });
      }
    }
  }
  return {
    id: typeof raw.id === 'string' ? raw.id : newPanelId(),
    symbolId: raw.symbolId,
    interval,
    chartType,
    scale,
    showVolume: raw.showVolume !== false,
    indicators: inds,
    volumeProfile: raw.volumeProfile === true,
    heatmap: raw.heatmap === true,
    fpMult: (FP_MULTS as readonly number[]).includes(raw.fpMult as number) ? (raw.fpMult as number) : 1,
    ...(isCompareId(raw.compare) && raw.compare !== raw.symbolId ? { compare: raw.compare } : {}),
  };
}

/** "EXCHANGE:TICKER" — anything else in saved data is ignored */
function isCompareId(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 80 && /^[A-Za-z0-9_.-]+:\S+$/.test(v);
}

/** Accepts anything (old versions, corrupt JSON) and returns a valid workspace. */
export function normalizeWorkspace(raw: unknown): Workspace {
  const d = defaultWorkspace();
  if (!isObj(raw)) return d;
  const layout: LayoutId = typeof raw.layout === 'string' && raw.layout in LAYOUTS ? (raw.layout as LayoutId) : '1';
  let panels = (Array.isArray(raw.panels) ? raw.panels : []).map(normalizePanel).filter((p): p is PanelState => p !== null);
  if (panels.length === 0) panels = d.panels;
  panels = fitPanels(panels, layout);
  const ids = new Set<string>();
  for (const p of panels) {
    if (ids.has(p.id)) p.id = newPanelId();
    ids.add(p.id);
  }
  const syncRaw = isObj(raw.sync) ? raw.sync : {};
  // older saves kept one plain `watchlist: string[]`; it becomes the first list
  const { lists, activeList } = normalizeLists(raw.lists, raw.activeList, raw.watchlist, d.lists[0].items.flatMap((it) => (it.kind === 'sym' ? [it.id] : [])));
  return {
    v: 1,
    layout,
    panels,
    active: typeof raw.active === 'string' && ids.has(raw.active) ? raw.active : panels[0].id,
    sync: {
      crosshair: syncRaw.crosshair !== false,
      time: syncRaw.time === true,
      symbol: syncRaw.symbol === true,
      interval: syncRaw.interval === true,
    },
    theme: raw.theme === 'light' ? 'light' : 'dark',
    tz: typeof raw.tz === 'string' && raw.tz.length < 64 ? raw.tz : 'local',
    lists,
    activeList,
    appearance: normalizeAppearance(raw.appearance),
    magnet: raw.magnet === 'off' || raw.magnet === 'strong' ? raw.magnet : 'weak',
  };
}

/** Keep the first N panels, or clone the last panel's symbol to fill up (new panels reuse the active symbol/interval). */
export function fitPanels(panels: PanelState[], layout: LayoutId): PanelState[] {
  const n = LAYOUTS[layout].panels;
  if (panels.length >= n) return panels.slice(0, n);
  const out = [...panels];
  const seed = panels[panels.length - 1];
  while (out.length < n) out.push({ ...newPanel(seed.symbolId, seed.interval), chartType: seed.chartType });
  return out;
}

const KEY = 'zt.workspace.v1';

export function loadWorkspace(storage: Pick<Storage, 'getItem'> | null = safeStorage()): Workspace {
  try {
    const raw = storage?.getItem(KEY);
    if (raw) return normalizeWorkspace(JSON.parse(raw));
  } catch {
    /* corrupt or blocked — start fresh */
  }
  return defaultWorkspace();
}

export function saveWorkspace(ws: Workspace, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(ws));
  } catch {
    /* quota / blocked */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

// ---------------- reactive store ----------------

export const workspace = signal<Workspace>(defaultWorkspace());
export const activePanel = computed(() => workspace.value.panels.find((p) => p.id === workspace.value.active) ?? workspace.value.panels[0]);

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persistSoon(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveWorkspace(workspace.value), 400);
}

export function initWorkspace(storage?: Pick<Storage, 'getItem'> | null): void {
  workspace.value = loadWorkspace(storage);
}

export function mutate(fn: (ws: Workspace) => Workspace): void {
  workspace.value = fn(workspace.value);
  persistSoon();
}

export function updatePanel(id: string, patch: Partial<PanelState>): void {
  mutate((ws) => {
    let panels = ws.panels.map((p) => (p.id === id ? { ...p, ...patch } : p));
    const changed = ws.panels.find((p) => p.id === id);
    // synced symbol / interval propagate to every panel
    if (changed) {
      if (ws.sync.symbol && patch.symbolId) panels = panels.map((p) => ({ ...p, symbolId: patch.symbolId! }));
      if (ws.sync.interval && patch.interval) panels = panels.map((p) => ({ ...p, interval: patch.interval! }));
    }
    return { ...ws, panels };
  });
}

export function setLayout(layout: LayoutId): void {
  mutate((ws) => {
    const panels = fitPanels(ws.panels, layout);
    return { ...ws, layout, panels, active: panels.some((p) => p.id === ws.active) ? ws.active : panels[0].id };
  });
}

export function setActive(id: string): void {
  if (workspace.value.active !== id) mutate((ws) => ({ ...ws, active: id }));
}

export function patchWorkspace(patch: Partial<Omit<Workspace, 'v' | 'panels'>>): void {
  mutate((ws) => ({ ...ws, ...patch }));
}

export const activeWatchList = (ws: Workspace): WatchList => ws.lists.find((l) => l.uid === ws.activeList) ?? ws.lists[0];

/** is the symbol in the list being shown? (the star in search) */
export const isWatched = (ws: Workspace, id: string): boolean => hasSym(activeWatchList(ws), id);

/** add the symbol to the active list, or take it out when it is already there */
export function toggleWatch(symbolId: string): void {
  updateWatchList(undefined, (l) => (hasSym(l, symbolId) ? removeSym(l, symbolId) : addSym(l, symbolId)));
}

/** change one list (the active one when `uid` is undefined) with a pure function from watchlist.ts */
export function updateWatchList(uid: string | undefined, fn: (l: WatchList) => WatchList): void {
  mutate((ws) => {
    const target = uid ?? ws.activeList;
    let changed = false;
    const lists = ws.lists.map((l) => {
      if (l.uid !== target) return l;
      const next = fn(l);
      if (next !== l) changed = true;
      return next;
    });
    return changed ? { ...ws, lists } : ws;
  });
}

export function setActiveList(uid: string): void {
  if (workspace.value.activeList !== uid && workspace.value.lists.some((l) => l.uid === uid)) mutate((ws) => ({ ...ws, activeList: uid }));
}

/** a new empty list, shown at once; returns its uid (or null when the limit is reached) */
export function createList(name: string): string | null {
  if (workspace.value.lists.length >= MAX_LISTS) return null;
  const list: WatchList = { uid: newWatchUid('l'), name: cleanName(name, `List ${workspace.value.lists.length + 1}`), items: [] };
  mutate((ws) => ({ ...ws, lists: [...ws.lists, list], activeList: list.uid }));
  return list.uid;
}

export function renameList(uid: string, name: string): void {
  updateWatchList(uid, (l) => {
    const n = cleanName(name, l.name);
    return n === l.name ? l : { ...l, name: n };
  });
}

/** delete a list; the last one cannot be deleted (it is emptied by the caller instead). The active list moves to a neighbour. */
export function deleteList(uid: string): boolean {
  const ws = workspace.value;
  if (ws.lists.length <= 1 || !ws.lists.some((l) => l.uid === uid)) return false;
  mutate((w) => {
    const i = w.lists.findIndex((l) => l.uid === uid);
    const lists = w.lists.filter((l) => l.uid !== uid);
    return { ...w, lists, activeList: w.activeList === uid ? lists[Math.min(i, lists.length - 1)].uid : w.activeList };
  });
  return true;
}

let uidSeq = 0;
export const newUid = (): string => `i${Date.now().toString(36)}${(uidSeq++).toString(36)}`;
