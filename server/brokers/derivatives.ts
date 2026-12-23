// Futures and options contracts — one compact store for every broker.
//
// A broker's instrument file lists tens of thousands of contracts (every strike of every expiry of ~200 underlyings). Each adapter turns
// its own rows into `RawContract`s (underlying, expiry date, strike, CE/PE, lot, tick + the broker's own token), and this class keeps them
// as small objects grouped by underlying → expiry → strike. HD Chart's own symbol id is BUILT from those fields, the same way for every
// broker, so a chart saved while connected to one broker still opens after connecting another:
//
//     NFO:NIFTY30DEC25FUT          NFO:NIFTY30DEC2524000CE          NFO:M&M30DEC251450PE
//
// A full InstrumentRecord (the shape the hub, candle and stream code use) is only built for a contract somebody actually opens.
// Everything about the broker files' column names is in the adapters (and flagged UNVERIFIED there); this file is broker-neutral.

import type { ChainLeg, ChainRow, ContractInfo, FnoChain, FnoUnderlying, HubSymbol } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { canonicalIndexTicker, toHubSymbol } from './names';

/** canonical segment codes of NSE, BSE & MCX futures & options (the same numbers Angel's stream uses) */
export const NFO_EXCHANGE_TYPE = 2;
export const BFO_EXCHANGE_TYPE = 4;
export const MCX_EXCHANGE_TYPE = 5;
export type DerivExchange = 'NFO' | 'BFO' | 'MCX';

export const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type Right = 'CE' | 'PE';

/** What an adapter hands over for one contract. */
export interface RawContract {
  /** the thing the contract is on: "NIFTY", "SENSEX", "RELIANCE" (cleaned here) */
  underlying: string;
  /** last trading day as an IST calendar date, "2025-12-30" */
  expiry: string;
  kind: 'FUT' | Right;
  /** options: the strike in rupees (not paise, not ×100) */
  strike?: number;
  /** the broker's own identifier — what its candle / quote / stream calls take */
  token: string;
  /** the broker's trading symbol (some brokers' price calls need it) */
  tradingSymbol: string;
  lotSize: number;
  tickSize: number;
  /** the broker says the underlying is an index (otherwise a short built-in list decides) */
  index?: boolean;
  /** derivative exchange segment: defaults to 'NFO' (NSE F&O); 'BFO' for BSE F&O (SENSEX, BANKEX, etc.) */
  exchange?: DerivExchange;
}

/** The names that are indices on NSE / BSE F&O. Anything else is a share or commodity. */
export const INDEX_UNDERLYINGS: ReadonlySet<string> = new Set(['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY', 'BANKEX', 'NIFTYNXT50']);
const INDEX_ORDER = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY', 'BANKEX', 'NIFTYNXT50'];
const COMMODITY_ORDER = ['GOLD', 'GOLDM', 'SILVER', 'SILVERM', 'CRUDEOIL', 'CRUDEOILM', 'NATURALGAS', 'NATGASMINI', 'COPPER', 'ZINC', 'LEAD', 'ALUMINIUM', 'SILVERMIC', 'GOLDGUINEA', 'GOLDPETAL'];

/** "Nifty Bank" → BANKNIFTY, "M&M" → M&M */
export const cleanUnderlying = (name: string): string => canonicalIndexTicker(name);

// ------------------------------------------------------------------------------------------------ dates and ids

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** today's date in India, "2025-12-30" */
export function todayIst(nowMs: number): string {
  return new Date(nowMs + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** a UNIX timestamp (seconds or milliseconds) → the IST calendar date it falls on, or undefined when it is not a plausible date */
export function istDateOfEpoch(v: number): string | undefined {
  if (!Number.isFinite(v) || v <= 0) return undefined;
  const ms = v > 1e11 ? v : v * 1000;
  const d = new Date(ms + 5.5 * 3_600_000);
  const y = d.getUTCFullYear();
  return y >= 2000 && y <= 2100 ? d.toISOString().slice(0, 10) : undefined;
}

/** "30DEC2025", "30-Dec-2025", "30 DEC 25", "2025-12-30", "30/12/2025", "20251230" → "2025-12-30" */
export function parseExpiryText(text: string): string | undefined {
  const s = text.trim().toUpperCase();
  if (!s) return undefined;
  let y: number;
  let m: number;
  let d: number;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = /^(\d{1,2})[\s/-]?([A-Z]{3})[A-Z]*[\s/-]?(\d{2}|\d{4})$/.exec(s))) {
    const mi = (MONTHS as readonly string[]).indexOf(hit[2]);
    if (mi < 0) return undefined;
    [d, m, y] = [Number(hit[1]), mi + 1, hit[3].length === 2 ? 2000 + Number(hit[3]) : Number(hit[3])];
  } else if ((hit = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s))) [d, m, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else return undefined;
  return validIso(y, m, d);
}

function validIso(y: number, m: number, d: number): string | undefined {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined; // 31 Feb and the like
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** "2025-12-30" → "30DEC25" (the part of the id) */
export const expiryCode = (iso: string): string => `${iso.slice(8, 10)}${MONTHS[Number(iso.slice(5, 7)) - 1]}${iso.slice(2, 4)}`;
/** "2025-12-30" → "30 Dec 2025" (what people read) */
export const expiryLabel = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** 24000 → "24000", 152.5 → "152.5" */
export const strikeText = (n: number): string => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

/** the part of the symbol id after "NFO:" / "BFO:" / "MCX:" */
export function contractTicker(c: { underlying: string; expiry: string; kind: 'FUT' | Right; strike?: number }): string {
  return `${c.underlying}${expiryCode(c.expiry)}${c.kind === 'FUT' ? 'FUT' : `${strikeText(c.strike ?? 0)}${c.kind}`}`;
}

export const contractId = (c: { underlying: string; expiry: string; kind: 'FUT' | Right; strike?: number; exchange?: DerivExchange }): string => `${c.exchange ?? 'NFO'}:${contractTicker(c)}`;

const ID_RE = new RegExp(`^(NFO|BFO|MCX):(.+?)(\\d{2})(${MONTHS.join('|')})(\\d{2})(?:FUT|(\\d+(?:\\.\\d+)?)(CE|PE))$`);

export interface ParsedContract {
  exchange: DerivExchange;
  underlying: string;
  expiry: string;
  kind: 'FUT' | Right;
  strike?: number;
}

/** "NFO:NIFTY30DEC2524000CE" / "BFO:SENSEX31DEC2680000CE" → its parts, or null when the text is not a contract id */
export function parseContractId(id: string): ParsedContract | null {
  const m = ID_RE.exec(id);
  if (!m) return null;
  const expiry = validIso(2000 + Number(m[5]), (MONTHS as readonly string[]).indexOf(m[4]) + 1, Number(m[3]));
  if (!expiry) return null;
  const exchange = m[1] as DerivExchange;
  if (m[7] === undefined) return { exchange, underlying: m[2], expiry, kind: 'FUT' };
  const strike = Number(m[6]);
  if (!Number.isFinite(strike) || strike <= 0) return null;
  return { exchange, underlying: m[2], expiry, kind: m[7] as Right, strike };
}

// ------------------------------------------------------------------------------------------------ the store

interface Leg {
  token: string;
  ts: string;
  lot: number;
  tick: number;
}
interface ExpiryEntry {
  fut?: Leg;
  strikes: Map<number, { ce?: Leg; pe?: Leg }>;
}
interface UnderlyingEntry {
  index: boolean;
  exchange: DerivExchange;
  expiries: Map<string, ExpiryEntry>;
}

/** how many opened contracts are remembered so a stream tick can be traced back to its symbol */
const SEEN_CAP = 20_000;
const SEARCH_UNDERLYINGS = 5;

export class DerivativeBook {
  private readonly under = new Map<string, UnderlyingEntry>();
  private readonly seen = new Map<string, InstrumentRecord>();
  private readonly byTs = new Map<string, { p: ParsedContract; leg: Leg; index: boolean }>();
  /** contracts stored */
  count = 0;
  /** rows an adapter offered that were not usable (counted, never thrown) */
  skipped = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** store one contract; false (and counted) when it is unusable. The first row for a given contract wins. */
  add(c: RawContract): boolean {
    const underlying = cleanUnderlying(c.underlying);
    const expiry = /^\d{4}-\d{2}-\d{2}$/.test(c.expiry) ? c.expiry : undefined;
    const isOpt = c.kind !== 'FUT';
    const ok =
      underlying !== '' &&
      expiry !== undefined &&
      c.token !== '' &&
      Number.isFinite(c.lotSize) &&
      c.lotSize > 0 &&
      (!isOpt || (c.strike !== undefined && Number.isFinite(c.strike) && c.strike > 0));
    // the id must also fit the symbol-id grammar the whole hub uses
    if (!ok || !/^[A-Z0-9_&-]{1,30}$/.test(underlying) || contractId({ underlying, expiry, kind: c.kind, strike: c.strike }).length > 70) {
      this.skipped++;
      return false;
    }
    const ex: DerivExchange = c.exchange ?? 'NFO';
    let u = this.under.get(underlying);
    if (!u) this.under.set(underlying, (u = { index: false, exchange: ex, expiries: new Map() }));
    // For stocks listed on both NFO and BFO (e.g. TATASTEEL), keep NSE F&O (NFO) as the canonical chain so strikes never collide
    else if (u.exchange !== ex) {
      if (u.exchange === 'NFO') return false;
      u.exchange = ex;
      u.expiries.clear();
    }
    if (c.index === true || INDEX_UNDERLYINGS.has(underlying)) u.index = true;
    let e = u.expiries.get(expiry);
    if (!e) u.expiries.set(expiry, (e = { strikes: new Map() }));
    const tick = Number.isFinite(c.tickSize) && c.tickSize > 0 ? c.tickSize : 0.05;
    const leg: Leg = { token: c.token, ts: c.tradingSymbol, lot: Math.round(c.lotSize), tick };
    if (!isOpt) {
      if (e.fut) return false;
      e.fut = leg;
    } else {
      const strike = Number(strikeText(c.strike as number)); // 2 decimals at most, like the id
      let s = e.strikes.get(strike);
      if (!s) e.strikes.set(strike, (s = {}));
      if (c.kind === 'CE') {
        if (s.ce) return false;
        s.ce = leg;
      } else {
        if (s.pe) return false;
        s.pe = leg;
      }
    }
    const tsKey = c.tradingSymbol.trim().toUpperCase();
    if (tsKey) {
      const parsed: ParsedContract = isOpt
        ? { exchange: ex, underlying, expiry, kind: c.kind, strike: Number(strikeText(c.strike as number)) }
        : { exchange: ex, underlying, expiry, kind: 'FUT' };
      // First entry wins unless an NFO entry replaced a BFO entry for the same underlying
      const prev = this.byTs.get(tsKey);
      if (!prev || (prev.p.exchange !== ex && ex === 'NFO')) {
        this.byTs.set(tsKey, { p: parsed, leg, index: u.index });
      }
    }
    this.count++;
    return true;
  }

  get size(): number {
    return this.count;
  }

  private today(): string {
    return todayIst(this.now());
  }

  /** listed expiry dates of one underlying that have not passed, nearest first */
  expiries(underlying: string): string[] {
    const u = this.under.get(underlying);
    if (!u) return [];
    const t = this.today();
    return [...u.expiries.keys()].filter((d) => d >= t).sort();
  }

  // ---- symbol records

  private record(p: ParsedContract, leg: Leg, index: boolean): InstrumentRecord {
    const ticker = contractTicker(p);
    const id = `${p.exchange}:${ticker}`;
    const name = p.kind === 'FUT' ? `${p.underlying} ${expiryLabel(p.expiry)} FUT` : `${p.underlying} ${expiryLabel(p.expiry)} ${strikeText(p.strike as number)} ${p.kind}`;
    const deriv: ContractInfo = { underlying: p.underlying, expiry: p.expiry };
    if (p.kind !== 'FUT') {
      deriv.strike = p.strike;
      deriv.right = p.kind;
    }
    void index;
    return {
      id,
      ticker,
      name,
      exchange: p.exchange,
      kind: p.kind === 'FUT' ? 'future' : 'option',
      token: leg.token,
      tickSize: leg.tick,
      lotSize: leg.lot,
      deriv,
      exchangeType: p.exchange === 'BFO' ? BFO_EXCHANGE_TYPE : p.exchange === 'MCX' ? MCX_EXCHANGE_TYPE : NFO_EXCHANGE_TYPE,
      tradingSymbol: leg.ts,
      tk: ticker.toUpperCase(),
      nm: name.toUpperCase(),
    };
  }

  private legOf(p: ParsedContract): { leg: Leg; index: boolean } | undefined {
    const u = this.under.get(p.underlying);
    if (!u || u.exchange !== p.exchange) return undefined;
    const e = u.expiries.get(p.expiry);
    if (!e) return undefined;
    if (p.kind === 'FUT') return e.fut ? { leg: e.fut, index: u.index } : undefined;
    const s = e.strikes.get(Number(strikeText(p.strike as number)));
    const leg = p.kind === 'CE' ? s?.ce : s?.pe;
    return leg ? { leg, index: u.index } : undefined;
  }

  private remember(rec: InstrumentRecord): InstrumentRecord {
    const key = `${rec.exchangeType}|${rec.token}`;
    if (!this.seen.has(key)) {
      if (this.seen.size >= SEEN_CAP) this.seen.delete(this.seen.keys().next().value as string); // oldest out
      this.seen.set(key, rec);
    }
    return rec;
  }

  /** a contract id → its record, or undefined when there is no such live contract. Remembers it for `bySeen`. */
  resolve(id: string): InstrumentRecord | undefined {
    const p = parseContractId(id);
    if (!p || p.expiry < this.today()) return undefined;
    const hit = this.legOf(p);
    if (!hit) return undefined;
    return this.remember(this.record(p, hit.leg, hit.index));
  }

  /** a broker's raw trading symbol (e.g. Kotak's "NIFTY26DEC26400CE") → its canonical record. Remembers it for `bySeen`. */
  byTradingSymbol(ts: string): InstrumentRecord | undefined {
    const key = ts.trim().toUpperCase();
    if (!key) return undefined;
    const entry = this.byTs.get(key);
    if (entry && entry.p.expiry >= this.today()) {
      const hit = this.legOf(entry.p);
      // Verify the entry was not superseded when NFO overwrote BFO for the same underlying
      if (hit && hit.leg.token === entry.leg.token) {
        return this.remember(this.record(entry.p, hit.leg, hit.index));
      }
    }
    return this.resolve(`NFO:${key}`) ?? this.resolve(`BFO:${key}`) ?? this.resolve(`MCX:${key}`);
  }

  /** a contract that was opened earlier, found by its stream key (how a tick is traced back to its symbol) */
  bySeen(exchangeType: number, token: string): InstrumentRecord | undefined {
    return this.seen.get(`${exchangeType}|${token}`);
  }

  // ---- browsing

  /** the underlyings that have contracts, indices first, then MCX commodities (big & mini), then shares A–Z; `q` filters by name */
  underlyings(q: string, limit: number, spotOf?: (name: string) => string | undefined): FnoUnderlying[] {
    const query = q.trim().toUpperCase();
    const lim = Math.min(300, Math.max(1, Math.floor(limit) || 50));
    const t = this.today();
    const rows: Array<{ u: FnoUnderlying; group: number; sub: number; rank: number }> = [];
    for (const [name, u] of this.under) {
      if (query && !name.includes(query)) continue;
      const live = [...u.expiries.keys()].filter((d) => d >= t).sort();
      if (live.length === 0) continue;
      const first = u.expiries.get(live[0]);
      let lot: number | undefined = first?.fut?.lot;
      if (lot === undefined) for (const s of first?.strikes.values() ?? []) lot = (s.ce ?? s.pe)?.lot ?? lot;
      const spot = spotOf?.(name);
      const isComm = u.exchange === 'MCX';
      const row: FnoUnderlying = { name, kind: u.index ? 'index' : 'stock', expiries: live.length, ...(spot ? { spot } : {}), ...(lot !== undefined ? { lotSize: lot } : {}) };
      const rank = name === query ? 0 : name.startsWith(query) ? 1 : 2;
      const group = u.index ? 0 : isComm ? 1 : 2;
      const idxPos = INDEX_ORDER.indexOf(name);
      const comPos = COMMODITY_ORDER.indexOf(name);
      const sub = u.index ? (idxPos < 0 ? 99 : idxPos) : isComm ? (comPos < 0 ? 99 : comPos) : 0;
      rows.push({ u: row, group, sub, rank });
    }
    rows.sort((a, b) => a.rank - b.rank || a.group - b.group || a.sub - b.sub || (a.u.name < b.u.name ? -1 : a.u.name > b.u.name ? 1 : 0));
    return rows.slice(0, lim).map((r) => r.u);
  }

  /** the chain of one underlying: its nearest expiry unless one is asked for. undefined = no such underlying / expiry. */
  chain(underlying: string, expiry: string | undefined, spotOf?: (name: string) => string | undefined): FnoChain | undefined {
    const name = cleanUnderlying(underlying);
    const u = this.under.get(name);
    if (!u) return undefined;
    const expiries = this.expiries(name);
    const ex = expiry ?? expiries[0];
    if (!ex || !expiries.includes(ex)) return undefined;
    const e = u.expiries.get(ex) as ExpiryEntry;
    const leg = (kind: 'FUT' | Right, strike: number | undefined, l: Leg, exp = ex): ChainLeg => ({ id: contractId({ underlying: name, expiry: exp, kind, strike, exchange: u.exchange }), lot: l.lot, tick: l.tick });
    let fut: ChainLeg | undefined = e.fut ? leg('FUT', undefined, e.fut) : undefined;
    // MCX commodities have no cash spot; options expire a few days before their underlying future, so attach the nearest live future for ATM centering
    if (!fut && u.exchange === 'MCX') {
      const futExps = expiries.filter((d) => !!u.expiries.get(d)?.fut);
      const best = futExps.find((d) => d >= ex) ?? futExps[0];
      const fLeg = best ? u.expiries.get(best)?.fut : undefined;
      if (best && fLeg) fut = leg('FUT', undefined, fLeg, best);
    }
    const rows: ChainRow[] = [...e.strikes.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([strike, s]) => ({ strike, ...(s.ce ? { ce: leg('CE', strike, s.ce) } : {}), ...(s.pe ? { pe: leg('PE', strike, s.pe) } : {}) }));
    const spot = spotOf?.(name);
    return { underlying: name, kind: u.index ? 'index' : 'stock', ...(spot ? { spot } : {}), expiry: ex, expiries, ...(fut ? { fut } : {}), rows };
  }

  // ---- search

  /**
   * Contracts for a typed query. Understands a pasted id ("NIFTY30DEC2524000CE"), and free text: an underlying plus any of a month
   * ("dec", "dec25", "30dec"), a strike, CE / PE (also "call" / "put") and FUT. A bare underlying lists its next three futures;
   * with a strike, the CE and PE of the nearest matching expiry. A side without a strike lists nothing — that is what the chain is for.
   */
  search(q: string, limit = 20): HubSymbol[] {
    let query = q.trim().toUpperCase();
    if (query.startsWith('NFO:') || query.startsWith('BFO:') || query.startsWith('MCX:')) query = query.slice(4).trim();
    if (!query || query.length > 64) return [];
    const lim = Math.min(50, Math.max(1, Math.floor(limit) || 20));

    const direct = this.resolve(`NFO:${query.replace(/\s+/g, '')}`) ?? this.resolve(`BFO:${query.replace(/\s+/g, '')}`) ?? this.resolve(`MCX:${query.replace(/\s+/g, '')}`);
    if (direct) return [toHubSymbol(direct)];

    let right: Right | undefined;
    let fut = false;
    let strike: number | undefined;
    let month: { m: number; y?: number } | undefined;
    const nameTokens: string[] = [];
    let toks = query.split(/\s+/);
    if (toks.length === 1) {
      const glued = /^([A-Z&][A-Z0-9&_-]*?)(\d+(?:\.\d+)?)(CE|PE)$/.exec(toks[0]); // "NIFTY24000CE"
      if (glued) toks = [glued[1], glued[2], glued[3]];
    }
    for (const t of toks) {
      if (t === 'CE' || t === 'CALL') right = 'CE';
      else if (t === 'PE' || t === 'PUT') right = 'PE';
      else if (t === 'FUT' || t === 'FUTURE' || t === 'FUTURES') fut = true;
      else if (/^\d+(\.\d+)?$/.test(t) && Number(t) > 0) strike = Number(t);
      else {
        const mm = /^(\d{1,2})?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*(\d{2}|\d{4})?$/.exec(t);
        if (mm && nameTokens.length > 0) month = { m: (MONTHS as readonly string[]).indexOf(mm[2]) + 1, ...(mm[3] ? { y: mm[3].length === 2 ? 2000 + Number(mm[3]) : Number(mm[3]) } : {}) };
        else nameTokens.push(t);
      }
    }
    const name = nameTokens[0];
    if (!name || nameTokens.length > 1) return [];
    if (right && strike === undefined) return [];

    const names = [...this.under.keys()].filter((n) => n.startsWith(name)).sort((a, b) => (a === name ? -1 : b === name ? 1 : 0) || (a < b ? -1 : a > b ? 1 : 0)).slice(0, SEARCH_UNDERLYINGS);
    const out: HubSymbol[] = [];
    for (const n of names) {
      let ex = this.expiries(n);
      if (month) ex = ex.filter((d) => Number(d.slice(5, 7)) === month!.m && (month!.y === undefined || Number(d.slice(0, 4)) === month!.y));
      if (strike !== undefined && !fut) {
        // the nearest matching expiry that really lists this strike
        for (const d of ex) {
          const s = this.under.get(n)?.expiries.get(d)?.strikes.get(Number(strikeText(strike)));
          if (!s) continue;
          for (const r of ['CE', 'PE'] as const) {
            if (right && right !== r) continue;
            const exch = this.under.get(n)?.exchange ?? 'NFO';
            const rec = this.resolve(contractId({ underlying: n, expiry: d, kind: r, strike, exchange: exch }));
            if (rec) out.push(toHubSymbol(rec));
          }
          break;
        }
      } else {
        let k = 0;
        for (const d of ex) {
          if (k >= 3) break;
          const exch = this.under.get(n)?.exchange ?? 'NFO';
          const rec = this.resolve(contractId({ underlying: n, expiry: d, kind: 'FUT', exchange: exch }));
          if (!rec) continue;
          out.push(toHubSymbol(rec));
          k++;
        }
      }
      if (out.length >= lim) break;
    }
    return out.slice(0, lim);
  }
}

// ------------------------------------------------------------------------------------------------ joining the two lists

/**
 * One search box over the cash list and the contracts. A query that looks like a contract (a space, digits, CE / PE / FUT, a month) puts the
 * contracts first; a plain name keeps the shares and indices first and adds up to three futures after them.
 */
export function mergeSearch(cash: HubSymbol[], deriv: HubSymbol[], q: string, limit: number): HubSymbol[] {
  if (deriv.length === 0) return cash;
  const contractLike = /\s|\d|\b(CE|PE|FUT)\b/i.test(q.trim().replace(/^(NFO|BFO|MCX):/i, '')) || /^(NFO|BFO|MCX):/i.test(q.trim());
  if (contractLike) return [...deriv, ...cash].slice(0, limit);
  const keep = Math.min(deriv.length, 3);
  return [...cash.slice(0, limit - keep), ...deriv.slice(0, keep)];
}

/** the cash-market symbol id an underlying is quoted in (NSE first, then BSE — so SENSEX & BANKEX resolve to BSE:SENSEX / BSE:BANKEX) */
export function spotFinder(resolveCash: (id: string) => { id: string; kind: string } | undefined): (name: string) => string | undefined {
  return (name) => {
    const r = resolveCash(`NSE:${name}`) ?? resolveCash(`BSE:${name}`);
    return r && (r.kind === 'index' || r.kind === 'stock') ? r.id : undefined;
  };
}
