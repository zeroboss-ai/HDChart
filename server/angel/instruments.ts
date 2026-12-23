// Instrument master: downloads Angel One's OpenAPIScripMaster.json (~100k+ rows), keeps ONLY the in-scope rows in compact
// form, caches them on disk and serves search / symbol resolution. Never hardcodes a token except the three
// "UNVERIFIED-but-likely" index tokens in BUILTIN (used only when there is neither a download nor a cache).
//
// UNVERIFIED (recalled field names/semantics): { token, symbol, name, expiry, strike, lotsize, instrumenttype, exch_seg,
// tick_size }; tick_size is in paise (rupees = tick_size / 100); NSE cash equities have symbol "<TICKER>-EQ" and
// name "<TICKER>"; indices have instrumenttype "AMXIDX" (also accept INDEX/INDICES); futures FUTIDX/FUTSTK on NFO.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { HubSymbol } from '../../shared/protocol';
import { EXCH_SEG_TO_TYPE } from './frames';
import { safeText, type Logger, silentLogger } from '../util/log';
import { BFO_EXCHANGE_TYPE, DerivativeBook, MCX_EXCHANGE_TYPE, NFO_EXCHANGE_TYPE, mergeSearch, parseExpiryText, strikeText, type RawContract } from '../brokers/derivatives';
import { fnoSource, searchRecords, toHubSymbol } from '../brokers/symbols';
import type { FnoSource } from '../brokers/types';

export interface RawScrip {
  token?: string;
  symbol?: string;
  name?: string;
  expiry?: string;
  strike?: string;
  lotsize?: string;
  instrumenttype?: string;
  exch_seg?: string;
  tick_size?: string;
}

export interface InstrumentRecord extends HubSymbol {
  /** WS exchangeType (1 NSE_CM, 2 NSE_FO, 3 BSE_CM …) */
  exchangeType: number;
  /** Angel trading symbol, e.g. "RELIANCE-EQ" (needed for getLtpData) */
  tradingSymbol: string;
  /** upper-cased search keys */
  tk: string;
  nm: string;
}

export const SYM_RE = /^[A-Z0-9_&-]{1,40}:[A-Za-z0-9._&-]{1,60}$/;
const TOKEN_RE = /^[0-9A-Za-z]{1,20}$/;
const DEFAULT_TICK = 0.05; // UNVERIFIED fallback for rows without a usable tick_size (NSE minimum tick)
const INDEX_TYPES = new Set(['AMXIDX', 'INDEX', 'INDICES']);

/** The only hardcoded tokens: UNVERIFIED-but-likely (recalled). Used solely when nothing else is available. */
export const BUILTIN: RawScrip[] = [
  { token: '99926000', symbol: 'Nifty 50', name: 'NIFTY', exch_seg: 'NSE', instrumenttype: 'AMXIDX', tick_size: '-1', lotsize: '1' }, // UNVERIFIED-but-likely
  { token: '99926009', symbol: 'Nifty Bank', name: 'BANKNIFTY', exch_seg: 'NSE', instrumenttype: 'AMXIDX', tick_size: '-1', lotsize: '1' }, // UNVERIFIED-but-likely
  { token: '99919000', symbol: 'SENSEX', name: 'SENSEX', exch_seg: 'BSE', instrumenttype: 'AMXIDX', tick_size: '-1', lotsize: '1' }, // UNVERIFIED-but-likely
];

const cleanName = (s: string): string => s.trim().replace(/\s+/g, '_');

/** Map one raw master row to a record, or null if it is out of scope / malformed. */
export function classifyRow(r: RawScrip): InstrumentRecord | null {
  const token = typeof r.token === 'string' ? r.token.trim() : '';
  const symbol = typeof r.symbol === 'string' ? r.symbol.trim() : '';
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  const seg = typeof r.exch_seg === 'string' ? r.exch_seg.trim().toUpperCase() : '';
  const itype = typeof r.instrumenttype === 'string' ? r.instrumenttype.trim().toUpperCase() : '';
  if (!TOKEN_RE.test(token) || !symbol || !seg) return null;
  const exchangeType = EXCH_SEG_TO_TYPE[seg];
  if (!exchangeType) return null;

  const tickRaw = Number(r.tick_size);
  const tickSize = Number.isFinite(tickRaw) && tickRaw > 0 ? tickRaw / 100 : DEFAULT_TICK; // paise -> rupees (UNVERIFIED)
  const lot = Number(r.lotsize);
  const lotSize = Number.isFinite(lot) && lot > 0 ? Math.round(lot) : undefined;

  let id: string;
  let ticker: string;
  let displayName: string;
  let exchange: HubSymbol['exchange'];
  let kind: HubSymbol['kind'];

  if ((seg === 'NSE' || seg === 'BSE') && INDEX_TYPES.has(itype)) {
    if (!name) return null;
    ticker = cleanName(name);
    id = `${seg}:${ticker}`;
    displayName = symbol;
    exchange = seg;
    kind = 'index';
  } else if (seg === 'NSE' && symbol.endsWith('-EQ') && (itype === '' || itype === 'EQ')) {
    ticker = cleanName(name || symbol.slice(0, -3));
    id = `NSE:${ticker}`;
    displayName = ticker;
    exchange = 'NSE';
    kind = 'stock';
  } else if (seg === 'BSE' && itype === '') {
    ticker = cleanName(name || symbol);
    id = `BSE:${ticker}`;
    displayName = ticker;
    exchange = 'BSE';
    kind = 'stock';
  } else if (seg === 'NFO' && (itype === 'FUTIDX' || itype === 'FUTSTK')) {
    ticker = symbol.replace(/\s+/g, '_');
    id = `NFO:${ticker}`;
    displayName = name ? `${name} ${r.expiry ?? ''} FUT`.trim() : symbol;
    exchange = 'NFO';
    kind = 'future';
  } else {
    return null;
  }
  if (!SYM_RE.test(id)) return null;
  const rec: InstrumentRecord = {
    id,
    ticker,
    name: displayName,
    exchange,
    kind,
    token,
    tickSize,
    exchangeType,
    tradingSymbol: symbol,
    tk: ticker.toUpperCase(),
    nm: displayName.toUpperCase(),
  };
  if (lotSize !== undefined && kind === 'future') rec.lotSize = lotSize;
  return rec;
}

export { toHubSymbol };

const SYMBOL_OPT_RE = /^(.+?)(\d{2}[A-Z]{3}\d{2})(\d+(?:\.\d+)?)(CE|PE)$/;

/**
 * One NFO / BFO / MCX row of the scrip master as a futures / options contract, or null.
 * NFO & MCX use "NIFTY30JAN2524000CE" / "CRUDEOILM15JAN278550CE" (DDMMMYY); BFO uses "SENSEX27MAR80000PE" / "SENSEX26DEC72700PE" (YYMMM),
 * so when DDMMMYY does not match, the strike is read from `r.strike / 100` and cross-checked against the symbol suffix.
 */
export function angelContract(r: RawScrip): RawContract | null {
  const token = typeof r.token === 'string' ? r.token.trim() : '';
  const symbol = typeof r.symbol === 'string' ? r.symbol.trim() : '';
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  const itype = typeof r.instrumenttype === 'string' ? r.instrumenttype.trim().toUpperCase() : '';
  const seg = typeof r.exch_seg === 'string' ? r.exch_seg.trim().toUpperCase() : '';
  if (!TOKEN_RE.test(token) || !symbol || (seg !== 'NFO' && seg !== 'BFO' && seg !== 'MCX')) return null;
  const isFut = itype === 'FUTIDX' || itype === 'FUTSTK' || itype === 'FUTCOM';
  const isOpt = itype === 'OPTIDX' || itype === 'OPTSTK' || itype === 'OPTFUT';
  if (!isFut && !isOpt) return null;
  const expiry = parseExpiryText(typeof r.expiry === 'string' ? r.expiry : '');
  const lot = Number(r.lotsize);
  if (!expiry || !(lot > 0)) return null;
  const tickRaw = Number(r.tick_size);
  const tickSize = Number.isFinite(tickRaw) && tickRaw > 0 ? tickRaw / 100 : DEFAULT_TICK;
  const exchange = seg as 'NFO' | 'BFO' | 'MCX';
  const base = { expiry, token, tradingSymbol: symbol, lotSize: Math.round(lot), tickSize, index: itype.endsWith('IDX'), exchange };
  if (isFut) return { ...base, underlying: name || symbol.replace(/\d{2}[A-Z0-9]+FUT$/, ''), kind: 'FUT' };
  if (seg === 'NFO' || seg === 'MCX') {
    const m = SYMBOL_OPT_RE.exec(symbol);
    if (m) {
      const strike = Number(m[3]);
      if (strike > 0) return { ...base, underlying: name || m[1], kind: m[4] as 'CE' | 'PE', strike };
    }
  }
  const rightMatch = /(CE|PE)$/i.exec(symbol);
  const rawStrike = Number(r.strike);
  if (!rightMatch || !Number.isFinite(rawStrike) || rawStrike <= 0) return null;
  const right = rightMatch[1].toUpperCase() as 'CE' | 'PE';
  const strike = rawStrike / 100;
  if (!(strike > 0) || !symbol.toUpperCase().endsWith(`${strikeText(strike)}${right}`)) return null;
  return { ...base, underlying: name || symbol.replace(/\d.*$/, ''), kind: right, strike };
}


export type MasterSource = 'builtin' | 'cache' | 'file' | 'download';

export interface InstrumentMasterOptions {
  url: string;
  file?: string;
  dataDir: string;
  timeoutMs: number;
  refreshMs: number;
  log?: Logger;
  fetchImpl?: typeof fetch;
  /** the clock (tests): which futures and options count as not yet expired */
  now?: () => number;
}

interface CacheFile {
  v: 5;
  /** the master URL the rows came from — a cache written by another source (e.g. the mock broker) is never reused */
  src?: string;
  fetchedAt: number;
  rows: RawScrip[];
}

const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

export class InstrumentMaster {
  private byId = new Map<string, InstrumentRecord>();
  private byTs = new Map<string, InstrumentRecord>();
  private list: InstrumentRecord[] = [];
  private book: DerivativeBook;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  source: MasterSource = 'builtin';
  loadedAt = 0;
  lastError: string | undefined;
  private readonly log: Logger;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: InstrumentMasterOptions) {
    this.log = opts.log ?? silentLogger;
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a));
    this.book = new DerivativeBook(opts.now);
    this.setRows(BUILTIN, 'builtin'); // searchable immediately, even before the first download finishes
  }

  /** shares, indices and futures / options contracts */
  get size(): number {
    return this.list.length + this.book.size;
  }

  private cachePath(): string {
    return path.join(this.opts.dataDir, 'instrument-master.json');
  }

  private setRows(rows: RawScrip[], source: MasterSource): void {
    const byId = new Map<string, InstrumentRecord>();
    const list: InstrumentRecord[] = [];
    const book = new DerivativeBook(this.opts.now);
    for (const raw of rows) {
      if (raw.exch_seg === 'NFO' || raw.exch_seg === 'BFO' || raw.exch_seg === 'MCX') {
        // futures, options, and MCX commodities live in the contract store, not in the flat list
        const c = angelContract(raw);
        if (c) book.add(c);
        continue;
      }
      const rec = classifyRow(raw);
      if (!rec || byId.has(rec.id)) continue; // first row wins on an id collision
      byId.set(rec.id, rec);
      list.push(rec);
    }
    if (list.length === 0) throw new Error('no in-scope instruments in master');
    const byTs = new Map<string, InstrumentRecord>();
    for (const r of list) {
      const ts = r.tradingSymbol.trim().toUpperCase();
      if (ts && !byTs.has(ts)) byTs.set(ts, r);
    }
    for (const r of list) {
      if (r.tk && !byTs.has(r.tk)) byTs.set(r.tk, r);
    }
    this.byId = byId;
    this.byTs = byTs;
    this.list = list;
    this.book = book;
    this.source = source;
    this.loadedAt = Date.now();
  }

  /** Never rejects. Resolves after the first load attempt (file / cache+download) has settled. */
  async start(): Promise<void> {
    if (this.opts.file) {
      try {
        const raw = JSON.parse(readFileSync(this.opts.file, 'utf8')) as unknown;
        if (!Array.isArray(raw)) throw new Error('master file is not a JSON array');
        this.setRows(raw as RawScrip[], 'file');
        this.log.info('instrument master loaded from file', { rows: this.size });
      } catch (e) {
        this.lastError = safeText(e);
        this.log.error('instrument master file failed — using built-in table', { err: this.lastError });
      }
      return;
    }
    // fast start from the cache, then refresh from the network
    const cached = this.readCache();
    if (cached) {
      try {
        this.setRows(cached.rows, 'cache');
        this.log.info('instrument master loaded from cache', { rows: this.size, ageH: Math.round((Date.now() - cached.fetchedAt) / 3600000) });
      } catch (e) {
        this.log.warn('instrument cache unusable', { err: safeText(e) });
      }
    }
    await this.refresh();
    if (!this.stopped) {
      this.timer = setInterval(() => void this.refresh(), this.opts.refreshMs);
      this.timer.unref?.();
    }
  }

  /** Download + swap. Keeps the current data on any failure. */
  async refresh(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(this.opts.url, { signal: AbortSignal.timeout(this.opts.timeoutMs), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_DOWNLOAD_BYTES) throw new Error('master too large');
      const raw = (await res.json()) as unknown;
      if (!Array.isArray(raw)) throw new Error('master is not a JSON array');
      // filter first so the (large) raw array can be collected, and cache only the in-scope rows
      const kept: RawScrip[] = [];
      for (const r of raw as RawScrip[]) if (r && typeof r === 'object' && (r.exch_seg === 'NFO' || r.exch_seg === 'BFO' || r.exch_seg === 'MCX' ? angelContract(r) : classifyRow(r))) kept.push(slim(r));
      this.setRows(kept, 'download');
      this.lastError = undefined;
      this.log.info('instrument master downloaded', { rows: this.size });
      this.writeCache({ v: 5, src: this.opts.url, fetchedAt: Date.now(), rows: kept });
      return true;
    } catch (e) {
      this.lastError = safeText(e);
      this.log.warn('instrument master download failed', { err: this.lastError, using: this.source });
      return false;
    }
  }

  private readCache(): CacheFile | null {
    try {
      const p = this.cachePath();
      if (!existsSync(p)) return null;
      const j = JSON.parse(readFileSync(p, 'utf8')) as CacheFile;
      return j && j.v === 5 && j.src === this.opts.url && Array.isArray(j.rows) ? j : null;
    } catch {
      return null;
    }
  }

  private writeCache(c: CacheFile): void {
    try {
      mkdirSync(this.opts.dataDir, { recursive: true });
      const gi = path.join(this.opts.dataDir, '.gitignore');
      if (!existsSync(gi)) writeFileSync(gi, '*\n');
      const tmp = this.cachePath() + `.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(c));
      renameSync(tmp, this.cachePath());
    } catch (e) {
      this.log.warn('could not write instrument cache', { err: safeText(e) });
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  resolve(id: string): InstrumentRecord | undefined {
    if (id.startsWith('NFO:') || id.startsWith('BFO:') || id.startsWith('MCX:')) return this.book.resolve(id);
    return this.byId.get(id);
  }

  /** Case-insensitive search; rank: exact ticker > ticker prefix > name prefix > substring. `q` may be "NSE:REL" to filter by exchange. Futures and options join in (see mergeSearch). */
  search(q: string, limit = 20): HubSymbol[] {
    return mergeSearch(searchRecords(this.list, q, limit), this.book.search(q, limit), q, limit);
  }

  /** the option chain's data (undefined until the master has any contracts) */
  get fno(): FnoSource | undefined {
    return this.book.size > 0 ? fnoSource(this.book, (id) => this.byId.get(id)) : undefined;
  }

  /** futures / options that were opened earlier, by stream key (the share list is looked up by id, not by token) */
  byToken(exchangeType: number, token: string): InstrumentRecord | undefined {
    return exchangeType === NFO_EXCHANGE_TYPE || exchangeType === BFO_EXCHANGE_TYPE || exchangeType === MCX_EXCHANGE_TYPE ? this.book.bySeen(exchangeType, token) : undefined;
  }

  /** a broker's raw trading symbol (e.g. "NIFTY30DEC2524000CE" or "RELIANCE-EQ") → canonical record */
  resolveByTradingSymbol(ts: string): InstrumentRecord | undefined {
    const key = ts.trim().toUpperCase();
    if (!key) return undefined;
    return this.book.byTradingSymbol(key) ?? this.byTs.get(key) ?? this.byId.get(`NSE:${key}`) ?? this.byId.get(`BSE:${key}`);
  }
}

function slim(r: RawScrip): RawScrip {
  return {
    token: r.token,
    symbol: r.symbol,
    name: r.name,
    expiry: r.expiry,
    lotsize: r.lotsize,
    instrumenttype: r.instrumenttype,
    exch_seg: r.exch_seg,
    tick_size: r.tick_size,
    ...(r.strike !== undefined ? { strike: r.strike } : {}),
  };
}
