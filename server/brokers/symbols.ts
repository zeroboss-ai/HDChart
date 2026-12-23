// Shared helpers for every symbol master: record building with HD Chart's canonical ids, index-name aliases, and the one
// search ranking used everywhere (so a search feels the same whichever broker is connected).

import type { HubSymbol } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { DerivativeBook, BFO_EXCHANGE_TYPE, MCX_EXCHANGE_TYPE, NFO_EXCHANGE_TYPE, mergeSearch, spotFinder } from './derivatives';
import { canonicalIndexTicker, toHubSymbol } from './names';
import type { FnoSource } from './types';

export { canonicalIndexTicker, toHubSymbol };

export const SYM_ID_RE = /^[A-Z0-9_&-]{1,40}:[A-Za-z0-9._&-]{1,60}$/;

/** Canonical segment codes (the same numbers Angel's stream uses; other brokers just reuse them as a label). */
export const SEG = { NSE_CM: 1, NSE_FO: 2, BSE_CM: 3, BSE_FO: 4, MCX_FO: 5 } as const;

export interface RecordInput {
  exchange: HubSymbol['exchange'];
  kind: HubSymbol['kind'];
  ticker: string;
  name: string;
  /** the broker's own identifier for subscribing and for candle calls */
  token: string;
  tradingSymbol: string;
  exchangeType: number;
  tickSize?: number;
  lotSize?: number;
}

/** Build one record, or null if its id would not be a valid HD Chart symbol id. */
export function makeRecord(i: RecordInput): InstrumentRecord | null {
  const ticker = i.ticker.trim();
  if (!ticker || !i.token) return null;
  const id = `${i.exchange}:${ticker}`;
  if (!SYM_ID_RE.test(id)) return null;
  const tick = i.tickSize !== undefined && Number.isFinite(i.tickSize) && i.tickSize > 0 ? i.tickSize : 0.05;
  const rec: InstrumentRecord = {
    id,
    ticker,
    name: i.name.trim() || ticker,
    exchange: i.exchange,
    kind: i.kind,
    token: i.token,
    tickSize: tick,
    exchangeType: i.exchangeType,
    tradingSymbol: i.tradingSymbol,
    tk: ticker.toUpperCase(),
    nm: (i.name.trim() || ticker).toUpperCase(),
  };
  if (i.lotSize !== undefined && i.lotSize > 0 && i.kind === 'future') rec.lotSize = Math.round(i.lotSize);
  return rec;
}

const KIND_ORDER: Record<string, number> = { index: 0, stock: 1, future: 2, option: 3, forex: 4 };
const EXCH_ORDER: Record<string, number> = { NSE: 0, BSE: 1, NFO: 2, BFO: 3, MCX: 4, CDS: 5 };

/** Case-insensitive search; rank: exact ticker > ticker prefix > name prefix > substring. `q` may be "NSE:REL" to filter by exchange. */
export function searchRecords(list: readonly InstrumentRecord[], q: string, limit = 20): HubSymbol[] {
  let query = q.trim().toUpperCase();
  if (!query || query.length > 64) return [];
  const lim = Math.min(50, Math.max(1, Math.floor(limit) || 20));
  let exch: string | undefined;
  const colon = query.indexOf(':');
  if (colon > 0) {
    exch = query.slice(0, colon);
    query = query.slice(colon + 1);
    if (!query) return [];
  }
  const scored: Array<{ r: InstrumentRecord; rank: number }> = [];
  for (const r of list) {
    if (exch && r.exchange !== exch) continue;
    let rank: number;
    if (r.tk === query) rank = 0;
    else if (r.tk.startsWith(query)) rank = 1;
    else if (r.nm.startsWith(query)) rank = 2;
    else if (r.tk.includes(query) || r.nm.includes(query)) rank = 3;
    else continue;
    scored.push({ r, rank });
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      (KIND_ORDER[a.r.kind] ?? 9) - (KIND_ORDER[b.r.kind] ?? 9) ||
      (EXCH_ORDER[a.r.exchange] ?? 9) - (EXCH_ORDER[b.r.exchange] ?? 9) ||
      a.r.tk.length - b.r.tk.length ||
      (a.r.tk < b.r.tk ? -1 : a.r.tk > b.r.tk ? 1 : 0),
  );
  return scored.slice(0, lim).map((s) => toHubSymbol(s.r));
}

/** A symbol master built from a finished list of records (what the Upstox / Kotak / Groww masters are), plus — when the broker lists
 *  them — its futures and options contracts (see derivatives.ts). */
export class ListMaster {
  private readonly byId = new Map<string, InstrumentRecord>();
  readonly list: InstrumentRecord[] = [];

  constructor(
    records: Iterable<InstrumentRecord>,
    readonly book?: DerivativeBook,
  ) {
    for (const r of records) {
      if (this.byId.has(r.id)) continue; // first row wins on an id collision
      this.byId.set(r.id, r);
      this.list.push(r);
    }
  }

  get size(): number {
    return this.list.length + (this.book?.size ?? 0);
  }

  resolve(id: string): InstrumentRecord | undefined {
    if (id.startsWith('NFO:') || id.startsWith('BFO:') || id.startsWith('MCX:')) return this.book?.resolve(id);
    return this.byId.get(id);
  }

  search(q: string, limit = 20): HubSymbol[] {
    const cash = searchRecords(this.list, q, limit);
    return this.book ? mergeSearch(cash, this.book.search(q, limit), q, limit) : cash;
  }

  /** the futures-and-options browsing the hub serves (undefined when this broker has none listed) */
  get fno(): FnoSource | undefined {
    return this.book && this.book.size > 0 ? fnoSource(this.book, (id) => this.byId.get(id)) : undefined;
  }

  /** a stream key (exchangeType, token) → the symbol it belongs to */
  byToken(exchangeType: number, token: string): InstrumentRecord | undefined {
    if (exchangeType === NFO_EXCHANGE_TYPE || exchangeType === BFO_EXCHANGE_TYPE || exchangeType === MCX_EXCHANGE_TYPE) return this.book?.bySeen(exchangeType, token);
    return recordByToken(this).get(`${exchangeType}|${token}`);
  }

  /** a broker's raw trading symbol (e.g. "NIFTY26DEC26400CE" or "RELIANCE-EQ") → canonical record */
  resolveByTradingSymbol(ts: string): InstrumentRecord | undefined {
    const key = ts.trim().toUpperCase();
    if (!key) return undefined;
    const deriv = this.book?.byTradingSymbol(key);
    if (deriv) return deriv;
    return recordByTradingSymbol(this).get(key) ?? this.byId.get(`NSE:${key}`) ?? this.byId.get(`BSE:${key}`);
  }
}

const byTokenCache = new WeakMap<ListMaster, Map<string, InstrumentRecord>>();
const byTsCache = new WeakMap<ListMaster, Map<string, InstrumentRecord>>();

/** trading symbol (and ticker fallback) → cash record, built once per master. */
function recordByTradingSymbol(master: ListMaster): Map<string, InstrumentRecord> {
  let m = byTsCache.get(master);
  if (!m) {
    m = new Map();
    for (const r of master.list) {
      const ts = r.tradingSymbol.trim().toUpperCase();
      if (ts && !m.has(ts)) m.set(ts, r);
    }
    for (const r of master.list) {
      if (r.tk && !m.has(r.tk)) m.set(r.tk, r);
    }
    byTsCache.set(master, m);
  }
  return m;
}

/** (exchangeType, token) → record, built once per master. How a stream frame is traced back to a symbol. */
export function recordByToken(master: ListMaster): Map<string, InstrumentRecord> {
  let m = byTokenCache.get(master);
  if (!m) {
    m = new Map();
    for (const r of master.list) {
      const k = `${r.exchangeType}|${r.token}`;
      if (!m.has(k)) m.set(k, r);
    }
    byTokenCache.set(master, m);
  }
  return m;
}

/** the browsing view of a contract book (what GET /api/in/fno/* serves) */
export function fnoSource(book: DerivativeBook, resolveCash: (id: string) => { id: string; kind: string } | undefined): FnoSource {
  const spot = spotFinder(resolveCash);
  return {
    underlyings: (q, limit) => book.underlyings(q, limit, spot),
    chain: (u, expiry) => book.chain(u, expiry, spot),
  };
}
