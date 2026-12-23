// Watchlist model: several named lists; each list is an ordered mix of symbols and section headers.
// Pure functions only — they return NEW lists and never touch storage (the workspace store in workspace.ts owns state + persistence).
// A function that cannot do what was asked (duplicate, list full, unknown id) returns the SAME list object, so callers can tell with ===.

export const FLAG_COLORS = {
  red: '#f23645',
  orange: '#ff9800',
  yellow: '#fbc02d',
  green: '#26a69a',
  blue: '#2962ff',
  purple: '#9c27b0',
} as const;
export type FlagColor = keyof typeof FLAG_COLORS;
export const FLAGS = Object.keys(FLAG_COLORS) as FlagColor[];

export type WatchItem = { kind: 'sym'; id: string; flag?: FlagColor } | { kind: 'sec'; uid: string; name: string; collapsed?: boolean };
export interface WatchList {
  uid: string;
  name: string;
  items: WatchItem[];
}

export const MAX_LISTS = 20;
export const MAX_SYMBOLS = 100; // per list — each visible row holds a live price subscription
export const MAX_SECTIONS = 30;
export const MAX_NAME = 40;
export const SYMBOL_RE = /^[A-Z][A-Z0-9]*:[\w.&-]+$/i; // (exchange codes may contain digits: "B3:PETR4")

export const DEFAULT_WATCHLIST = [
  'BINANCE:BTCUSDT',
  'BINANCE:ETHUSDT',
  'BINANCE:SOLUSDT',
  'NSEIX:GIFTNIFTY',
  'NSE:NIFTY',
  'NSE:BANKNIFTY',
  'BSE:SENSEX',
  'NSE:RELIANCE',
  'NSE:TCS',
  'NSE:HDFCBANK',
  'NSE:INFY',
  'FX:XAUUSD',
  'FX:XAGUSD',
  'US:CRUDE',
  'US:BRENT',
  'US:NATGAS',
  'US:COPPER',
  'SIM:DEMO',
];

let seq = 0;
export const newWatchUid = (prefix: 'l' | 's' = 'l'): string => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** a list or section name: trimmed, single-spaced, no control characters, at most MAX_NAME long */
export function cleanName(raw: unknown, fallback: string): string {
  const s = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim() : '';
  return s || fallback;
}

export function defaultList(ids: readonly string[] = DEFAULT_WATCHLIST, name = 'Watchlist'): WatchList {
  return { uid: newWatchUid('l'), name, items: ids.map((id) => ({ kind: 'sym' as const, id })) };
}

export const symbolCount = (l: WatchList): number => l.items.reduce((n, it) => n + (it.kind === 'sym' ? 1 : 0), 0);
export const sectionCount = (l: WatchList): number => l.items.length - symbolCount(l);
export const hasSym = (l: WatchList, id: string): boolean => l.items.some((it) => it.kind === 'sym' && it.id === id);
export const symbolsOf = (l: WatchList): string[] => l.items.flatMap((it) => (it.kind === 'sym' ? [it.id] : []));

function normalizeItems(raw: unknown): WatchItem[] {
  const out: WatchItem[] = [];
  if (!Array.isArray(raw)) return out;
  const ids = new Set<string>();
  const uids = new Set<string>();
  let syms = 0;
  let secs = 0;
  for (const r of raw) {
    if (typeof r === 'string') {
      // tolerate a bare id inside the new format
      if (SYMBOL_RE.test(r) && !ids.has(r) && syms < MAX_SYMBOLS) (ids.add(r), syms++, out.push({ kind: 'sym', id: r }));
      continue;
    }
    if (!isObj(r)) continue;
    if (r.kind === 'sym' && typeof r.id === 'string' && SYMBOL_RE.test(r.id) && !ids.has(r.id) && syms < MAX_SYMBOLS) {
      ids.add(r.id);
      syms++;
      out.push(FLAGS.includes(r.flag as FlagColor) ? { kind: 'sym', id: r.id, flag: r.flag as FlagColor } : { kind: 'sym', id: r.id });
    } else if (r.kind === 'sec' && secs < MAX_SECTIONS) {
      let uid = typeof r.uid === 'string' && r.uid.length > 0 && r.uid.length < 40 ? r.uid : newWatchUid('s');
      if (uids.has(uid)) uid = newWatchUid('s');
      uids.add(uid);
      secs++;
      out.push({ kind: 'sec', uid, name: cleanName(r.name, 'Section'), ...(r.collapsed === true ? { collapsed: true } : {}) });
    }
  }
  return out;
}

/**
 * Accepts anything stored by any version: the current `lists`, or the old single `watchlist: string[]` (which becomes one list named
 * "Watchlist"). Always returns at least one valid list and an `activeList` that exists.
 */
export function normalizeLists(rawLists: unknown, rawActive: unknown, legacy: unknown, fallback: readonly string[] = DEFAULT_WATCHLIST): { lists: WatchList[]; activeList: string } {
  let lists: WatchList[] = [];
  if (Array.isArray(rawLists)) {
    const uids = new Set<string>();
    for (const r of rawLists.slice(0, MAX_LISTS)) {
      if (!isObj(r)) continue;
      let uid = typeof r.uid === 'string' && r.uid.length > 0 && r.uid.length < 40 ? r.uid : newWatchUid('l');
      if (uids.has(uid)) uid = newWatchUid('l');
      uids.add(uid);
      lists.push({ uid, name: cleanName(r.name, 'Watchlist'), items: normalizeItems(r.items) });
    }
  } else if (Array.isArray(legacy)) {
    lists = [{ uid: newWatchUid('l'), name: 'Watchlist', items: normalizeItems(legacy) }];
  }
  if (lists.length === 0) lists = [defaultList(fallback)];
  const activeList = typeof rawActive === 'string' && lists.some((l) => l.uid === rawActive) ? rawActive : lists[0].uid;
  return { lists, activeList };
}

// ------------------------------------------------------------------ symbols

/** add a symbol (at the end, or at `at`); the same list comes back when it is a duplicate, invalid or the list is full */
export function addSym(l: WatchList, id: string, at?: number): WatchList {
  if (!SYMBOL_RE.test(id) || hasSym(l, id) || symbolCount(l) >= MAX_SYMBOLS) return l;
  const items = [...l.items];
  items.splice(at === undefined ? items.length : Math.max(0, Math.min(at, items.length)), 0, { kind: 'sym', id });
  return { ...l, items };
}

export function removeSym(l: WatchList, id: string): WatchList {
  return hasSym(l, id) ? { ...l, items: l.items.filter((it) => !(it.kind === 'sym' && it.id === id)) } : l;
}

export function setFlag(l: WatchList, id: string, flag: FlagColor | undefined): WatchList {
  if (!hasSym(l, id)) return l;
  return { ...l, items: l.items.map((it) => (it.kind === 'sym' && it.id === id ? (flag ? { kind: 'sym' as const, id, flag } : { kind: 'sym' as const, id }) : it)) };
}

/** move the item at `from` so that it ends up at index `to` (both clamped) */
export function moveItem(l: WatchList, from: number, to: number): WatchList {
  const n = l.items.length;
  if (from < 0 || from >= n) return l;
  const dest = Math.max(0, Math.min(to, n - 1));
  if (dest === from) return l;
  const items = [...l.items];
  const [it] = items.splice(from, 1);
  items.splice(dest, 0, it);
  return { ...l, items };
}

/** one step up (-1) or down (+1) */
export const moveBy = (l: WatchList, index: number, delta: number): WatchList => moveItem(l, index, index + delta);

// ------------------------------------------------------------------ sections

/** where the section's block starts and ends: the header plus everything up to the next header */
export function blockRange(l: WatchList, uid: string): [number, number] | null {
  const start = l.items.findIndex((it) => it.kind === 'sec' && it.uid === uid);
  if (start < 0) return null;
  let end = start + 1;
  while (end < l.items.length && l.items[end].kind !== 'sec') end++;
  return [start, end];
}

export function addSection(l: WatchList, name: string, at?: number): WatchList {
  if (sectionCount(l) >= MAX_SECTIONS) return l;
  const items = [...l.items];
  items.splice(at === undefined ? items.length : Math.max(0, Math.min(at, items.length)), 0, { kind: 'sec', uid: newWatchUid('s'), name: cleanName(name, 'Section') });
  return { ...l, items };
}

const mapSection = (l: WatchList, uid: string, f: (s: Extract<WatchItem, { kind: 'sec' }>) => Extract<WatchItem, { kind: 'sec' }>): WatchList =>
  l.items.some((it) => it.kind === 'sec' && it.uid === uid) ? { ...l, items: l.items.map((it) => (it.kind === 'sec' && it.uid === uid ? f(it) : it)) } : l;

export const renameSection = (l: WatchList, uid: string, name: string): WatchList => mapSection(l, uid, (s) => ({ ...s, name: cleanName(name, s.name) }));
export const toggleSection = (l: WatchList, uid: string): WatchList => mapSection(l, uid, (s) => (s.collapsed ? { kind: 'sec', uid: s.uid, name: s.name } : { ...s, collapsed: true }));

/** delete the header only — its symbols stay (they fall into the section above, or the top of the list) */
export function removeSection(l: WatchList, uid: string): WatchList {
  return l.items.some((it) => it.kind === 'sec' && it.uid === uid) ? { ...l, items: l.items.filter((it) => !(it.kind === 'sec' && it.uid === uid)) } : l;
}

/** move a whole section (header + its symbols) past its neighbouring section; no-op at the ends */
export function moveSection(l: WatchList, uid: string, delta: -1 | 1): WatchList {
  const r = blockRange(l, uid);
  if (!r) return l;
  const [s, e] = r;
  if (delta === -1) {
    // the block before must itself be a section block (the unnamed top block cannot be jumped over)
    let ps = s - 1;
    while (ps >= 0 && l.items[ps].kind !== 'sec') ps--;
    if (ps < 0) return l;
    return { ...l, items: [...l.items.slice(0, ps), ...l.items.slice(s, e), ...l.items.slice(ps, s), ...l.items.slice(e)] };
  }
  if (e >= l.items.length) return l;
  let ne = e + 1;
  while (ne < l.items.length && l.items[ne].kind !== 'sec') ne++;
  return { ...l, items: [...l.items.slice(0, s), ...l.items.slice(e, ne), ...l.items.slice(s, e), ...l.items.slice(ne)] };
}

// ------------------------------------------------------------------ sorting

export type SortBy = 'name' | 'change' | 'flag';

/**
 * Sort the symbols inside each section (headers stay where they are, symbols never cross a header).
 * 'change' needs the latest % change per symbol; symbols without one go last in either direction.
 */
export function sortSymbols(l: WatchList, by: SortBy, dir: 'asc' | 'desc', pct: (id: string) => number | undefined = () => undefined): WatchList {
  const sign = dir === 'asc' ? 1 : -1;
  const tick = (id: string): string => id.split(':')[1] ?? id;
  const cmp = (a: Extract<WatchItem, { kind: 'sym' }>, b: Extract<WatchItem, { kind: 'sym' }>): number => {
    let c = 0;
    if (by === 'name') c = tick(a.id).localeCompare(tick(b.id), 'en', { sensitivity: 'base', numeric: true }) * sign;
    else if (by === 'change') {
      const pa = pct(a.id);
      const pb = pct(b.id);
      if (pa === undefined || pb === undefined) c = pa === pb ? 0 : pa === undefined ? 1 : -1; // missing values last
      else c = (pa - pb) * sign;
    } else {
      const fa = a.flag ? FLAGS.indexOf(a.flag) : FLAGS.length;
      const fb = b.flag ? FLAGS.indexOf(b.flag) : FLAGS.length;
      c = (fa - fb) * sign;
      if (a.flag === undefined || b.flag === undefined) c = a.flag === b.flag ? 0 : a.flag === undefined ? 1 : -1; // unflagged last
    }
    return c !== 0 ? c : a.id.localeCompare(b.id);
  };
  const items: WatchItem[] = [];
  let run: Array<Extract<WatchItem, { kind: 'sym' }>> = [];
  const flush = (): void => {
    items.push(...run.sort(cmp));
    run = [];
  };
  for (const it of l.items) {
    if (it.kind === 'sym') run.push(it);
    else (flush(), items.push(it));
  }
  flush();
  return items.every((it, i) => it === l.items[i]) ? l : { ...l, items };
}

// ------------------------------------------------------------------ import / export

/**
 * Text form, readable and TradingView-compatible for the symbols both apps know: comma separated, `###Name` starts a section.
 * One token per line so a person can edit it.
 */
export function exportList(l: WatchList): string {
  return l.items.map((it) => (it.kind === 'sec' ? `###${it.name}` : it.id)).join(',\n');
}

export interface ParsedImport {
  items: WatchItem[];
  /** tokens that were not usable (not EXCHANGE:SYMBOL, or an exchange this app does not have) */
  skipped: string[];
}

/** Split on commas and newlines (and spaces between symbols); `###Name` is a section. `isKnown` lets the caller refuse exchanges it cannot show. */
export function parseImport(text: string, isKnown: (id: string) => boolean = () => true): ParsedImport {
  const items: WatchItem[] = [];
  const skipped: string[] = [];
  for (const rawTok of text.slice(0, 20_000).split(/[,\n\r]+/)) {
    const tok = rawTok.trim();
    if (!tok) continue;
    if (tok.startsWith('###')) {
      items.push({ kind: 'sec', uid: newWatchUid('s'), name: cleanName(tok.slice(3), 'Section') });
      continue;
    }
    for (const piece of tok.split(/\s+/)) {
      const id = piece.toUpperCase();
      if (SYMBOL_RE.test(id) && isKnown(id)) items.push({ kind: 'sym', id });
      else skipped.push(piece.slice(0, 40));
    }
  }
  return { items, skipped };
}

export interface ImportResult {
  list: WatchList;
  addedSymbols: number;
  addedSections: number;
  duplicates: number;
  /** symbols dropped because the list is full */
  overLimit: number;
}

/** append parsed items (never replaces, never duplicates a symbol, respects the limits) */
export function importInto(l: WatchList, items: WatchItem[]): ImportResult {
  let list = l;
  let addedSymbols = 0;
  let addedSections = 0;
  let duplicates = 0;
  let overLimit = 0;
  for (const it of items) {
    if (it.kind === 'sec') {
      const next = addSection(list, it.name);
      if (next !== list) addedSections++;
      list = next;
    } else if (hasSym(list, it.id)) duplicates++;
    else if (symbolCount(list) >= MAX_SYMBOLS) overLimit++;
    else {
      list = addSym(list, it.id);
      addedSymbols++;
    }
  }
  return { list, addedSymbols, addedSections, duplicates, overLimit };
}
