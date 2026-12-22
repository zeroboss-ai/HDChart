// App-level state: services (data hub), UI signals, toasts, symbol cache, controller registry and
// the cross-panel sync helpers. Components import from here; nothing in here renders.

import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChartController } from '../chart/controller';
import { createAppData } from '../data/registry';
import type { FeedStatus, Interval, MarketProvider, SymbolInfo } from '../types';
import { mutate, updatePanel, workspace, type PanelState } from '../state/workspace';
import { isPhone, restoredDepth } from './phone';

export const data = createAppData();

// ---------------------------------------------------------------- UI signals

export type SideTab = 'watch' | 'oi' | 'positions' | 'alerts' | 'trade' | 'settings';
// The WATCHLIST is the landing page on every screen size (on a phone it is a full-screen page, on a desktop a side panel).
// The one exception: a phone page that was reloaded while the chart was open comes back to the chart (see smartBack.ts).
export const sideTab = signal<SideTab | null>(isPhone() && restoredDepth() >= 1 ? null : 'watch');

/** which page the main area shows: the chart grid, Trader Mode, or the full-screen Open Interest workspace */
export type Page = 'chart' | 'trader' | 'oi';
const PAGE_KEY = 'hdc.page';
function loadPage(): Page {
  try {
    const v = localStorage.getItem(PAGE_KEY);
    return v === 'trader' || v === 'oi' ? v : 'chart';
  } catch {
    return 'chart';
  }
}
export const page = signal<Page>(loadPage());
export function setPage(p: Page): void {
  page.value = p;
  try {
    localStorage.setItem(PAGE_KEY, p);
  } catch {
    /* private window: the page just lasts until it is closed */
  }
}

/** phone only: the drawing-tools sheet above the chart */
export const mobileDraw = signal(false);

export type DialogId = null | 'search' | 'indicators' | 'about' | 'alert' | 'layout' | 'ai' | 'connect' | 'chain' | 'torder' | 'treview';
export const dialog = signal<DialogId>(null);

/** which saved script the AI Studio should open with (null = a blank editor) */
export const aiScript = signal<string | null>(null);
export function openStudio(scriptId: string | null = null): void {
  aiScript.value = scriptId;
  dialog.value = 'ai';
}

export type SearchMode = { kind: 'panel'; panelId: string } | { kind: 'compare'; panelId: string } | { kind: 'watch' };
export const searchMode = signal<SearchMode>({ kind: 'watch' });
export function openSearch(mode: SearchMode): void {
  searchMode.value = mode;
  dialog.value = 'search';
}

/** the option chain: which underlying it opens on (null = the list of underlyings) and which chart panel a picked contract goes to */
export const chainTarget = signal<{ underlying: string | null; panelId: string | null }>({ underlying: null, panelId: null });
export function openChain(underlying?: string | null, panelId?: string | null): void {
  chainTarget.value = { underlying: underlying ?? null, panelId: panelId ?? workspace.peek().active };
  dialog.value = 'chain';
}

/** counts up whenever a broker signs in or out — a symbol that could not be found before (a futures contract needs the broker's list) is looked up again */
export const brokerEpoch = signal(0);

/** prefill for the alert dialog */
export const alertDraft = signal<{ symbolId: string; level?: number } | null>(null);

// ---------------------------------------------------------------- toasts

export interface Toast {
  id: number;
  title: string;
  body?: string;
  kind: 'info' | 'warn' | 'error';
  /** a button on the toast (the Trader page's "Undo") */
  action?: { label: string; run: () => void };
}
export const toasts = signal<Toast[]>([]);
let toastSeq = 1;
export function toast(title: string, body?: string, kind: Toast['kind'] = 'info', ms = 6000, action?: Toast['action']): void {
  const t: Toast = { id: toastSeq++, title, body, kind, ...(action ? { action } : {}) };
  // only the newest toast with an Undo button keeps it: an older Undo would no longer match the paper book
  toasts.value = [...(action ? toasts.value.filter((x) => !x.action) : toasts.value).slice(-3), t];
  setTimeout(() => dismissToast(t.id), ms);
}
export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

// ---------------------------------------------------------------- symbols

const symCache = new Map<string, SymbolInfo>();
const symPending = new Map<string, Promise<SymbolInfo | null>>();
export const symbolVersion = signal(0);

export function cacheSymbol(s: SymbolInfo): void {
  symCache.set(s.id, s);
}

export function getCachedSymbol(id: string): SymbolInfo | undefined {
  return symCache.get(id);
}

export function ensureSymbol(id: string): Promise<SymbolInfo | null> {
  const hit = symCache.get(id);
  if (hit) return Promise.resolve(hit);
  let p = symPending.get(id);
  if (!p) {
    p = data.registry.resolve(id).then((s) => {
      symPending.delete(id);
      if (s) {
        symCache.set(id, s);
        symbolVersion.value++;
      }
      return s;
    });
    symPending.set(id, p);
  }
  return p;
}

/** resolves a symbol id; `undefined` while loading, `null` if unknown */
export function useSymbol(id: string | undefined): SymbolInfo | null | undefined {
  const [s, setS] = useState<SymbolInfo | null | undefined>(() => (id ? symCache.get(id) : null));
  const epoch = brokerEpoch.value;
  const shownId = useRef(id);
  useEffect(() => {
    let live = true;
    const changed = shownId.current !== id;
    shownId.current = id;
    if (!id) {
      setS(null);
      return;
    }
    const hit = symCache.get(id);
    if (hit) setS(hit);
    else {
      // a new symbol shows "loading"; a broker signing in or out only retries the lookup — a symbol that was missing stays "missing"
      // (no flash of the spinner) until the retry finds it
      if (changed) setS(undefined);
      void ensureSymbol(id).then((r) => live && setS((cur) => r ?? (cur === undefined ? null : cur)));
    }
    return () => {
      live = false;
    };
  }, [id, epoch]);
  return s;
}

/**
 * The feed state to show: the provider's own, or — when it can tell symbols apart (US / world exchanges, each with its own hours) —
 * the state of this one symbol, re-checked every second because a market opening or closing changes it without any new price.
 */
export function useProviderStatus(p: MarketProvider | undefined, sym?: SymbolInfo | null): FeedStatus | undefined {
  const per = !!p?.statusFor && !!sym;
  const [st, setSt] = useState<FeedStatus | undefined>(() => (per ? p!.statusFor!(sym!) : p?.status()));
  useEffect(() => {
    if (!p) return;
    if (per && sym) {
      const upd = (): void => setSt((cur) => {
        const n = p.statusFor!(sym);
        return cur && cur.state === n.state && cur.detail === n.detail ? cur : n;
      });
      upd();
      const off = p.onStatus(upd);
      const iv = setInterval(upd, 1000);
      return () => {
        off();
        clearInterval(iv);
      };
    }
    setSt(p.status());
    return p.onStatus(setSt);
  }, [p, per ? sym!.id : '']);
  return st;
}

// ---------------------------------------------------------------- panels: sync + controller registry

export const controllers = new Map<string, ChartController>();

export function setPanelSymbol(panelId: string, symbolId: string): void {
  const ws = workspace.peek();
  if (ws.sync.symbol) {
    mutate((w) => ({ ...w, panels: w.panels.map((p) => ({ ...p, symbolId })) }));
  } else updatePanel(panelId, { symbolId });
}

/** a symbol tapped in the watchlist: load it in the active chart, and on a phone (where the watchlist is a full page) show that chart */
export function pickSymbol(panelId: string, symbolId: string): void {
  setPanelSymbol(panelId, symbolId);
  if (isPhone()) {
    sideTab.value = null;
    mobileDraw.value = false;
    if (page.peek() !== 'chart') setPage('chart'); // a symbol picked in the watchlist is looked at on the chart page
  }
}

export function setPanelInterval(panelId: string, interval: Interval): void {
  const ws = workspace.peek();
  if (ws.sync.interval) mutate((w) => ({ ...w, panels: w.panels.map((p) => ({ ...p, interval })) }));
  else updatePanel(panelId, { interval });
}

export function syncCrosshair(from: string, t: number | null): void {
  if (!workspace.peek().sync.crosshair) return;
  for (const [id, c] of controllers) if (id !== from) c.setExternalCrosshair(t);
}

export function syncRange(from: string, a: number, b: number): void {
  if (!workspace.peek().sync.time) return;
  for (const [id, c] of controllers) if (id !== from) c.setVisibleTimeRange(a, b);
}

export function activeController(): ChartController | undefined {
  return controllers.get(workspace.peek().active);
}

export function panelById(id: string): PanelState | undefined {
  return workspace.peek().panels.find((p) => p.id === id);
}

// ---------------------------------------------------------------- feed status helper

export const STATE_LABEL: Record<FeedStatus['state'], string> = {
  live: 'LIVE',
  delayed: 'DELAYED',
  stale: 'STALE',
  closed: 'MARKET CLOSED',
  connecting: 'CONNECTING',
  offline: 'OFFLINE',
  simulated: 'SIMULATED',
  login: 'LOCKED',
};
