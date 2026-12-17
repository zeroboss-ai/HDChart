// The symbols this browser has already looked up (NSE/BSE shares and indices, forex), kept in localStorage.
//
// Why: opening a chart needs the symbol's details (tick size, exchange, name). On a fresh page load that used to cost one request to
// the hub before the candles could even be asked for — one extra round trip at the start of every visit. With the details remembered,
// the candles are requested straight away.
//
// What is kept is only what the hub itself said about the symbol (id, name, exchange, tick size …), for a week, at most 150 symbols.
// Futures and options are never kept (their lists change every expiry and depend on the connected broker). Nothing here is a price,
// and nothing secret: no login, no broker detail. If localStorage is missing, full or blocked, it simply does nothing.

import type { HubSymbol } from '../../shared/protocol';

const KEY = 'zt.hubsyms.v1';
export const SYMBOL_STORE_MAX = 150;
export const SYMBOL_STORE_TTL_MS = 7 * 24 * 3600 * 1000;
/** an entry looked up less than this long ago is not written again */
const REFRESH_AFTER_MS = 24 * 3600 * 1000;

interface Stored {
  v: 1;
  items: Record<string, { h: HubSymbol; at: number }>;
}

export interface SymbolStore {
  get(id: string): HubSymbol | undefined;
  put(h: HubSymbol): void;
}

const KINDS = new Set(['stock', 'index', 'forex']);

/** a remembered symbol is only used when it still looks exactly like what the hub sends — anything else is thrown away */
function valid(h: unknown, id: string): h is HubSymbol {
  if (!h || typeof h !== 'object') return false;
  const s = h as Record<string, unknown>;
  return (
    s.id === id &&
    typeof s.ticker === 'string' &&
    s.ticker.length > 0 &&
    typeof s.name === 'string' &&
    typeof s.exchange === 'string' &&
    s.exchange !== 'NFO' &&
    typeof s.kind === 'string' &&
    KINDS.has(s.kind) &&
    typeof s.token === 'string' &&
    typeof s.tickSize === 'number' &&
    Number.isFinite(s.tickSize) &&
    s.tickSize > 0
  );
}

export function makeSymbolStore(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, now: () => number = Date.now): SymbolStore {
  let mem: Stored | null = null;
  const load = (): Stored => {
    if (mem) return mem;
    try {
      const raw = storage?.getItem(KEY);
      const p = raw ? (JSON.parse(raw) as Partial<Stored>) : null;
      if (p && p.v === 1 && p.items && typeof p.items === 'object' && !Array.isArray(p.items)) mem = { v: 1, items: p.items };
    } catch {
      /* unreadable: start empty */
    }
    return (mem ??= { v: 1, items: {} });
  };
  const save = (): void => {
    try {
      storage?.setItem(KEY, JSON.stringify(mem));
    } catch {
      /* full or blocked: the in-memory copy still serves this visit */
    }
  };
  return {
    get(id) {
      const e = load().items[id];
      if (!e || typeof e.at !== 'number' || now() - e.at > SYMBOL_STORE_TTL_MS || e.at > now() + 60_000) return undefined;
      return valid(e.h, id) ? e.h : undefined;
    },
    put(h) {
      if (!valid(h, h?.id)) return;
      const st = load();
      const old = st.items[h.id];
      if (old && now() - old.at < REFRESH_AFTER_MS && JSON.stringify(old.h) === JSON.stringify(h)) return;
      st.items[h.id] = { h, at: now() };
      const ids = Object.keys(st.items);
      if (ids.length > SYMBOL_STORE_MAX) {
        ids.sort((a, b) => st.items[a].at - st.items[b].at);
        for (const k of ids.slice(0, ids.length - SYMBOL_STORE_MAX)) delete st.items[k];
      }
      save();
    },
  };
}

/** the one for this browser (none outside a browser, or when storage is blocked) */
export function browserSymbolStore(): SymbolStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : makeSymbolStore(localStorage);
  } catch {
    return null; // reading localStorage can itself throw (blocked site data)
  }
}
