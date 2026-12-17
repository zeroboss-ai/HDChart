// The last price of each symbol this browser has seen, kept in localStorage.
//
// Why: the watchlist used to forget every price the moment it was closed (opening a chart on a phone, switching side tabs) and again on
// every page load, so each visit started with a column of "—" that filled in one by one as the feed answered — several seconds with the
// free delayed feed. TradingView keeps the last price on screen and changes it in place; this is what makes that possible here.
//
// A price from this cache is ALWAYS shown as "not refreshed yet" (dimmed, with its age on hover) until a real tick of this visit replaces
// it — it is never passed off as live. It is only ever used to fill the watchlist rows: alerts, orders, paper fills and charts never read it.
//
// What is kept: the price, its time, the previous close (for the % change), the day's open/high/low/volume if known, and the number of
// decimals to show — nothing secret. For two weeks, at most 300 symbols. Simulated (demo) symbols are never kept. If localStorage is
// missing, full or blocked, everything still works from memory.

import type { Quote } from '../types';

export const QUOTE_CACHE_KEY = 'hdc.quotes.v1';
export const QUOTE_CACHE_MAX = 300;
export const QUOTE_CACHE_TTL_MS = 14 * 24 * 3600 * 1000;
/** the saved copy is rewritten at most this often (prices tick many times a second) */
export const QUOTE_CACHE_SAVE_MS = 2000;

interface Entry {
  /** last price */
  p: number;
  /** exchange time of that price (UNIX ms) */
  t: number;
  /** when this browser received it (UNIX ms) */
  r: number;
  /** previous close */
  c?: number;
  o?: number;
  h?: number;
  l?: number;
  v?: number;
  /** decimals to show */
  d?: number;
}

interface Stored {
  v: 1;
  items: Record<string, Entry>;
}

/** a price remembered from an earlier moment: a Quote plus the precision the symbol was shown with */
export interface CachedQuote extends Quote {
  precision?: number;
}

export interface QuoteCache {
  get(id: string): CachedQuote | undefined;
  put(q: Quote, precision?: number): void;
  /** write the saved copy now (also done on its own a moment after a change, and when the page is hidden) */
  flush(): void;
  clear(): void;
  size(): number;
}

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** one saved entry is only used when it looks exactly like what we write — anything else is thrown away */
function valid(id: string, e: unknown, now: number): e is Entry {
  if (typeof id !== 'string' || id.length === 0 || id.length > 64 || !e || typeof e !== 'object') return false;
  const x = e as Record<string, unknown>;
  if (!num(x.p) || x.p <= 0 || !num(x.t) || x.t <= 0 || !num(x.r) || x.r <= 0) return false;
  if (x.r > now + 24 * 3600 * 1000 || now - x.r > QUOTE_CACHE_TTL_MS) return false; // from the future (wrong clock) or too old
  for (const k of ['c', 'o', 'h', 'l', 'v'] as const) if (x[k] !== undefined && !num(x[k])) return false;
  if (x.d !== undefined && !(num(x.d) && Number.isInteger(x.d) && x.d >= 0 && x.d <= 8)) return false;
  return true;
}

export function makeQuoteCache(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined,
  now: () => number = Date.now,
  saveMs: number = QUOTE_CACHE_SAVE_MS,
): QuoteCache {
  let mem: Map<string, Entry> | null = null;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const load = (): Map<string, Entry> => {
    if (mem) return mem;
    mem = new Map();
    try {
      const raw = storage?.getItem(QUOTE_CACHE_KEY);
      const p = raw ? (JSON.parse(raw) as Partial<Stored>) : null;
      if (p && p.v === 1 && p.items && typeof p.items === 'object' && !Array.isArray(p.items)) {
        const t = now();
        for (const [id, e] of Object.entries(p.items)) if (valid(id, e, t)) mem.set(id, e);
      }
    } catch {
      /* unreadable or blocked: start empty */
    }
    return mem;
  };

  const write = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!dirty || !mem) return;
    dirty = false;
    try {
      const items: Record<string, Entry> = {};
      for (const [id, e] of mem) items[id] = e;
      storage?.setItem(QUOTE_CACHE_KEY, JSON.stringify({ v: 1, items } satisfies Stored));
    } catch {
      /* full or blocked: the prices simply are not kept for next time */
    }
  };

  return {
    get(id) {
      const e = load().get(id);
      if (!e) return undefined;
      if (now() - e.r > QUOTE_CACHE_TTL_MS) return undefined;
      return {
        sym: id,
        last: e.p,
        ts: e.t,
        rx: e.r,
        ...(e.c !== undefined ? { prevClose: e.c } : {}),
        ...(e.o !== undefined ? { open: e.o } : {}),
        ...(e.h !== undefined ? { high: e.h } : {}),
        ...(e.l !== undefined ? { low: e.l } : {}),
        ...(e.v !== undefined ? { volume: e.v } : {}),
        ...(e.d !== undefined ? { precision: e.d } : {}),
      };
    },
    put(q, precision) {
      if (!num(q.last) || q.last <= 0 || !num(q.ts) || q.ts <= 0 || typeof q.sym !== 'string' || !q.sym) return;
      const m = load();
      const e: Entry = { p: q.last, t: q.ts, r: num(q.rx) && q.rx > 0 ? q.rx : now() };
      if (num(q.prevClose) && q.prevClose > 0) e.c = q.prevClose;
      if (num(q.open)) e.o = q.open;
      if (num(q.high)) e.h = q.high;
      if (num(q.low)) e.l = q.low;
      if (num(q.volume)) e.v = q.volume;
      if (precision !== undefined && Number.isInteger(precision) && precision >= 0 && precision <= 8) e.d = precision;
      m.delete(q.sym); // re-inserting moves it to the end: the Map keeps "least recently updated" first
      m.set(q.sym, e);
      while (m.size > QUOTE_CACHE_MAX) m.delete(m.keys().next().value as string);
      dirty = true;
      if (!timer) {
        timer = setTimeout(write, saveMs);
        (timer as { unref?: () => void }).unref?.();
      }
    },
    flush: write,
    clear() {
      mem = new Map();
      dirty = false;
      if (timer) clearTimeout(timer);
      timer = null;
      try {
        storage?.removeItem(QUOTE_CACHE_KEY);
      } catch {
        /* ignore */
      }
    },
    size: () => load().size,
  };
}

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined; // accessing it can throw when site data is blocked
  }
}

/** the one used by the app */
export const quoteCache: QuoteCache = makeQuoteCache(browserStorage());

// do not lose the last seconds of prices when the tab is closed or goes to the background (a phone may kill it there)
if (typeof document !== 'undefined' && typeof addEventListener === 'function') {
  addEventListener('pagehide', () => quoteCache.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') quoteCache.flush();
  });
}
