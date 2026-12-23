// The free, delayed PUBLIC feed: Yahoo Finance's web chart API, used with no login so that NSE/BSE prices (about 15 minutes behind)
// and forex show up for every visitor, before and without a broker connection.
//
// READ THIS FIRST — what this is and is not:
//   * It is an UNOFFICIAL web API. Yahoo publishes no contract for it, can change or block it at any time, and says its data is for
//     personal use. The hub therefore labels everything that comes from it ("Yahoo Finance, unofficial") and the owner can switch it
//     off with DELAYED_FEED=0. NSE/BSE have their own licence for delayed data; this does not replace it.
//   * It is NOT live. NSE/BSE prices are measured against the exchange time Yahoo reports (usually ~15 min old) and shown as such.
//   * It was written from memory of the response shapes and has NEVER been run against Yahoo from here (the build sandbox cannot reach
//     it). Every shape is validated; anything unexpected becomes an error, never a guessed price.
//
// Moving parts: symbol mapping (PublicMaster), response parsers, a candle backend, a polled quote stream (DelayedPoller, one request per
// symbol per poll, paced) and createYahooLink() which bundles them as a PublicLink the hub holds once for all visitors.
//
// What it serves: NSE/BSE stocks and indices (Angel One's public instrument file decides which exist), forex pairs, and — shared/markets.ts —
// US and world stocks and indices (the built-in list, plus any ticker typed in). Forex, US and world symbols never need a broker login.

import type { CandleRow, HubSymbol } from '../../shared/protocol';
import { MARKET_EXCHANGES, WORLD_SESSIONS, isMarketCode, isSessionOpen, marketSymbol, zoneParts, type WorldSessionId } from '../../shared/markets';
import type { TickFrame } from '../angel/frames';
import { convertRows, type ZoneAlign } from '../angel/aggregate';
import type { InstrumentRecord } from '../angel/instruments';
import type { HubConfig } from '../config';
import { TokenBucket } from '../util/bucket';
import type { Logger } from '../util/log';
import { safeText } from '../util/log';
import { DAY_SEC, istMidnight, istMinuteOfDay, istWeekdayMon0 } from '../util/time';
import { BrokerError } from './errors';
import { checkCandleTimes } from './guard';
import { callJson } from './http';
import { makeRecord, searchRecords, toHubSymbol } from './symbols';
import { fetchTradingViewCandles, fetchTradingViewLiveQuote, resolveTradingViewSymbol } from './tradingview';
import type { CandleBackend, PublicLink, SymbolMaster, UpstreamEvents, UpstreamLike, UpstreamState, UpSub } from './types';

/** exchangeType used for forex records (the real exchanges use SEG.*; this one is ours) */
export const FX_SEG = 6;
/** exchangeType used for US and world records: the token is the Yahoo symbol itself */
export const WORLD_SEG = 7;

/** Honest, identifiable client string — Yahoo can tell who is asking and block this hub by name if it wants to. */
export const YAHOO_USER_AGENT = 'Mozilla/5.0 (compatible; HDChart-delayed-feed/1.0)';

// ------------------------------------------------------------------------------------------------ forex symbols

const CURRENCY_NAMES: Record<string, string> = {
  USD: 'US Dollar',
  EUR: 'Euro',
  GBP: 'British Pound',
  JPY: 'Japanese Yen',
  CHF: 'Swiss Franc',
  AUD: 'Australian Dollar',
  CAD: 'Canadian Dollar',
  NZD: 'New Zealand Dollar',
  INR: 'Indian Rupee',
  SGD: 'Singapore Dollar',
  HKD: 'Hong Kong Dollar',
  CNY: 'Chinese Yuan',
  AED: 'UAE Dirham',
  SAR: 'Saudi Riyal',
  ZAR: 'South African Rand',
  TRY: 'Turkish Lira',
  MXN: 'Mexican Peso',
  SEK: 'Swedish Krona',
  NOK: 'Norwegian Krone',
  DKK: 'Danish Krone',
  PLN: 'Polish Zloty',
  THB: 'Thai Baht',
  KRW: 'South Korean Won',
  XAU: 'Gold',
  XAG: 'Silver',
};

/** the pairs search lists first (any other pair of the currencies above can still be opened by typing FX:AAABBB) */
const FX_FEATURED = [
  'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'USDCAD', 'NZDUSD',
  'EURGBP', 'EURJPY', 'GBPJPY', 'EURCHF', 'AUDJPY', 'EURAUD', 'EURCAD', 'GBPCHF', 'CADJPY', 'CHFJPY', 'AUDNZD', 'NZDJPY',
  'USDINR', 'EURINR', 'GBPINR', 'JPYINR', 'AUDINR',
  'USDSGD', 'USDHKD', 'USDCNY', 'USDAED', 'USDZAR', 'USDTRY', 'USDMXN',
  'XAUUSD', 'XAGUSD',
];

/** Build the record of one forex pair, or undefined when it is not "two known currencies" (metals only against USD). */
export function fxRecord(pair: string): InstrumentRecord | undefined {
  const p = pair.toUpperCase();
  if (!/^[A-Z]{6}$/.test(p)) return undefined;
  const base = p.slice(0, 3);
  const quote = p.slice(3);
  if (!CURRENCY_NAMES[base] || !CURRENCY_NAMES[quote] || base === quote) return undefined;
  const metal = (c: string): boolean => c === 'XAU' || c === 'XAG';
  if (metal(quote) || (metal(base) && quote !== 'USD')) return undefined; // metals only as "XAUUSD", never as the quote currency
  const tick = quote === 'JPY' || quote === 'KRW' ? 0.001 : base === 'XAU' || base === 'XAG' ? 0.01 : quote === 'INR' ? 0.0025 : 0.00001;
  // Yahoo returns 404 for XAUUSD=X / XAGUSD=X, whereas COMEX Gold/Silver futures (GC=F, SI=F) serve active quotes and candles.
  const yToken = base === 'XAU' ? 'GC=F' : base === 'XAG' ? 'SI=F' : `${p}=X`;
  const rec = makeRecord({
    exchange: 'FX',
    kind: 'forex',
    ticker: p,
    name: `${CURRENCY_NAMES[base]} / ${CURRENCY_NAMES[quote]}`,
    token: yToken,
    tradingSymbol: yToken,
    exchangeType: FX_SEG,
    tickSize: tick,
  });
  return rec ?? undefined;
}

let fxCache: InstrumentRecord[] | undefined;
function fxFeatured(): InstrumentRecord[] {
  fxCache ??= FX_FEATURED.map((p) => fxRecord(p)).filter((r): r is InstrumentRecord => !!r);
  return fxCache;
}

/** forex search: ranks like every other search; "EUR/USD", "eur usd" and "FX:EUR" all work */
export function searchFx(q: string, limit: number): HubSymbol[] {
  let query = q.trim().toUpperCase();
  const colon = query.indexOf(':');
  if (colon > 0) {
    if (query.slice(0, colon) !== 'FX') return [];
    query = query.slice(colon + 1);
  }
  query = query.replace(/[\s/_-]+/g, '');
  if (!query) return [];
  // the shared ranking, then the featured order within each rank (so "EUR" lists EUR/USD before EUR/AUD)
  const order = new Map(fxFeatured().map((r, i) => [r.id, i]));
  const hits = searchRecords(fxFeatured(), query, 50).sort((a, b) => {
    const rank = (h: HubSymbol): number => (h.ticker === query ? 0 : h.ticker.startsWith(query) ? 1 : h.name.toUpperCase().startsWith(query) ? 2 : 3);
    return rank(a) - rank(b) || (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99);
  });
  // a pair that is not featured but is two known currencies ("CHFINR") is still reachable by typing it in full
  if (query.length === 6 && !hits.some((h) => h.ticker === query)) {
    const rec = fxRecord(query);
    if (rec) hits.unshift(toHubSymbol(rec));
  }
  return hits.slice(0, limit);
}

// ------------------------------------------------------------------------------------------------ Indian symbols

/** index tickers (HD Chart's short names) → Yahoo symbols. Recalled, UNVERIFIED; an index missing here simply has no delayed data. */
const YAHOO_INDEX: Record<string, string> = {
  NIFTY: '^NSEI',
  BANKNIFTY: '^NSEBANK',
  SENSEX: '^BSESN',
  INDIA_VIX: '^INDIAVIX',
  NIFTYNXT50: '^NSMIDCP',
  FINNIFTY: 'NIFTY_FIN_SERVICE.NS',
  NIFTY_IT: '^CNXIT',
};

// ------------------------------------------------------------------------------------------------ US and world symbols

/** The record of a US/world id ("US:AAPL", "LSE:SHEL", "TSE:7203"), from the built-in list or a plausible typed-in ticker; undefined for anything else. */
export function marketRecord(id: string): InstrumentRecord | undefined {
  const m = marketSymbol(id);
  if (!m) return undefined;
  const rec = makeRecord({
    exchange: m.ex,
    kind: m.kind,
    ticker: m.ticker,
    name: m.name,
    token: m.y, // the token of a US/world record IS its Yahoo symbol
    tradingSymbol: m.y,
    exchangeType: WORLD_SEG,
    tickSize: MARKET_EXCHANGES[m.ex].tick,
  });
  return rec ?? undefined;
}

/** how an exchange's candles are bucketed (session open, local midnight, Monday 00:00 local) */
function zoneOf(rec: InstrumentRecord): ZoneAlign | undefined {
  if (!isMarketCode(rec.exchange)) return undefined;
  const s = WORLD_SESSIONS[MARKET_EXCHANGES[rec.exchange].session];
  return { tz: s.tz, open: s.open };
}

const NSE_TICKER_RE = /^[A-Z0-9][A-Z0-9&-]{0,19}$/;
const BSE_CODE_RE = /^\d{5,7}$/;

/** The Yahoo symbol of a record, or undefined when Yahoo does not carry it (futures, MCX, unmapped indices). */
export function yahooSymbolOf(rec: InstrumentRecord): string | undefined {
  if (rec.exchange === 'FX' || isMarketCode(rec.exchange)) return rec.tradingSymbol;
  if (rec.kind === 'index') return rec.exchange === 'NSE' || rec.exchange === 'BSE' ? YAHOO_INDEX[rec.ticker] : undefined;
  if (rec.kind !== 'stock') return undefined;
  if (rec.exchange === 'NSE') return NSE_TICKER_RE.test(rec.ticker) ? `${rec.ticker}.NS` : undefined;
  if (rec.exchange === 'BSE') return BSE_CODE_RE.test(rec.token) ? `${rec.token}.BO` : NSE_TICKER_RE.test(rec.ticker) ? `${rec.ticker}.BO` : undefined;
  return undefined;
}

/**
 * The symbol list of the public feed: Angel One's public instrument file (NSE/BSE stocks and indices Yahoo carries) plus forex.
 * Remembers what it resolved, so the poller can map a stream subscription (exchangeType + token) back to a Yahoo symbol.
 */
/** when a symbol's price is worth asking for: 'in' = NSE/BSE hours, 'fx' = the forex week, or the exchange session of a US/world symbol */
export type PollHours = 'in' | 'fx' | WorldSessionId;

export class PublicMaster implements SymbolMaster {
  private readonly bySub = new Map<string, { y: string; hours: PollHours }>();

  constructor(private readonly base: SymbolMaster) {}

  private remember(r: InstrumentRecord, y: string, hours: PollHours): void {
    this.bySub.set(`${r.exchangeType}|${r.token}`, { y, hours });
  }

  resolve(id: string): InstrumentRecord | undefined {
    if (id.startsWith('FX:')) {
      const r = fxRecord(id.slice(3));
      if (r) this.remember(r, r.tradingSymbol, 'fx');
      return r;
    }
    const mr = marketRecord(id);
    if (mr) {
      const m = marketSymbol(id);
      this.remember(mr, mr.tradingSymbol, m?.session === 'fx24x5' ? 'fx' : MARKET_EXCHANGES[mr.exchange as keyof typeof MARKET_EXCHANGES].session);
      return mr;
    }
    const r = this.base.resolve(id);
    if (!r) return undefined;
    const y = yahooSymbolOf(r);
    if (!y) return undefined;
    this.remember(r, y, 'in');
    return r;
  }

  /** NSE/BSE stocks and indices Yahoo carries (no forex) */
  searchIndia(q: string, limit = 20): HubSymbol[] {
    const lim = Math.min(50, Math.max(1, Math.floor(limit) || 20));
    const colon = q.indexOf(':');
    if (colon > 0 && q.slice(0, colon).trim().toUpperCase() === 'FX') return [];
    const eq: HubSymbol[] = [];
    for (const h of this.base.search(q, lim * 4)) {
      if (eq.length >= lim) break;
      const r = this.base.resolve(h.id);
      if (r && yahooSymbolOf(r)) eq.push(h);
    }
    return eq;
  }

  search(q: string, limit = 20): HubSymbol[] {
    const lim = Math.min(50, Math.max(1, Math.floor(limit) || 20));
    const fx = searchFx(q, lim);
    const eq = this.searchIndia(q, lim);
    const fxSlots = Math.min(fx.length, Math.max(1, Math.floor(lim / 2)));
    return [...eq.slice(0, lim - fxSlots), ...fx.slice(0, fxSlots)].slice(0, lim);
  }

  yahooOf(exchangeType: number, token: string): string | undefined {
    return this.bySub.get(`${exchangeType}|${token}`)?.y;
  }

  /** the hours a subscribed symbol trades in (to decide how often to ask for its price) */
  hoursOf(exchangeType: number, token: string): PollHours | undefined {
    return this.bySub.get(`${exchangeType}|${token}`)?.hours;
  }
}

// ------------------------------------------------------------------------------------------------ when is each market trading

/** Forex trades round the clock from Sunday ~22:00 UTC to Friday ~22:00 UTC. */
export function isFxOpen(nowMs: number): boolean {
  const t = Math.floor(nowMs / 1000);
  const day = Math.floor(t / DAY_SEC);
  const dow = (day + 3) % 7; // 0 = Monday
  const secOfDay = t - day * DAY_SEC;
  const h = secOfDay / 3600;
  if (dow === 5) return false; // Saturday
  if (dow === 4) return h < 22; // Friday until 22:00 UTC
  if (dow === 6) return h >= 22; // Sunday from 22:00 UTC
  return true;
}

/** The delayed Indian prices keep moving until about 15:45 IST; allow until 15:50 to catch the final print. */
export function inDelayedWindow(nowMs: number): boolean {
  const sec = Math.floor(nowMs / 1000);
  if (istWeekdayMon0(sec) > 4) return false;
  const m = istMinuteOfDay(sec);
  return m >= 9 * 60 && m <= 15 * 60 + 50;
}

/** Delayed prices keep moving for a while after the bell, so keep asking for this long after an exchange closes. */
const AFTER_CLOSE_GRACE_SEC = 20 * 60;

/** Is it worth asking Yahoo for this symbol's price at the normal pace right now? (Otherwise it is asked for rarely.) */
export function isPollingHours(hours: PollHours, nowMs: number): boolean {
  if (hours === 'fx') return isFxOpen(nowMs);
  if (hours === 'in') return inDelayedWindow(nowMs);
  return isSessionOpen(hours, nowMs / 1000, AFTER_CLOSE_GRACE_SEC);
}

// ------------------------------------------------------------------------------------------------ response parsing

interface ChartResult {
  meta: Record<string, unknown>;
  timestamp: unknown[];
  quote: Record<string, unknown[]> | undefined;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Pick the one result out of {chart:{result:[…],error}} and check it is about the symbol we asked for. Throws BrokerError. */
export function parseChart(j: unknown, wanted: string): ChartResult {
  const chart = (j as { chart?: { result?: unknown; error?: unknown } } | null)?.chart;
  if (!chart || typeof chart !== 'object') throw new BrokerError('Yahoo Finance sent an answer HD Chart could not read.', 'server');
  const err = chart.error as { code?: unknown; description?: unknown } | null | undefined;
  if (err && typeof err === 'object') {
    const code = typeof err.code === 'string' ? err.code : '';
    const text = typeof err.description === 'string' ? err.description : code;
    if (/not found|no data|delisted/i.test(`${code} ${text}`)) throw new BrokerError('Yahoo Finance has no data for this symbol.', 'bad_request');
    throw new BrokerError(`Yahoo Finance: ${safeText(text || 'error', 120)}`, 'server');
  }
  const first = Array.isArray(chart.result) ? (chart.result[0] as Record<string, unknown> | undefined) : undefined;
  const meta = first?.meta as Record<string, unknown> | undefined;
  if (!first || !meta || typeof meta !== 'object') throw new BrokerError('Yahoo Finance returned no data for this symbol.', 'bad_request');
  const sym = typeof meta.symbol === 'string' ? meta.symbol : '';
  if (sym && sym.toUpperCase() !== wanted.toUpperCase()) throw new BrokerError('Yahoo Finance answered for a different symbol, so it was ignored.', 'bad_request');
  const q = (first.indicators as { quote?: unknown } | undefined)?.quote;
  const quote = Array.isArray(q) && q[0] && typeof q[0] === 'object' ? (q[0] as Record<string, unknown[]>) : undefined;
  return { meta, timestamp: Array.isArray(first.timestamp) ? first.timestamp : [], quote };
}

export interface DelayedQuote {
  ltp: number;
  /** exchange time of this price, UNIX ms (as Yahoo reports it) */
  ts: number;
  prevClose?: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
}

/** Latest price of a daily-chart answer. Rejects a missing/impossible price or time instead of guessing. */
export function parseQuote(j: unknown, wanted: string, nowMs: number): DelayedQuote {
  const { meta, timestamp, quote } = parseChart(j, wanted);
  const ltp = num(meta.regularMarketPrice);
  const t = num(meta.regularMarketTime);
  if (ltp === undefined || ltp <= 0) throw new BrokerError('Yahoo Finance gave no usable price for this symbol.', 'bad_request');
  if (t === undefined || t < 946_684_800 || t * 1000 > nowMs + 10 * 60_000) throw new BrokerError('Yahoo Finance gave a price with an impossible time, so it was ignored.', 'bad_request');
  const out: DelayedQuote = { ltp, ts: Math.round(t * 1000) };
  const pc = num(meta.chartPreviousClose) ?? num(meta.previousClose);
  if (pc !== undefined && pc > 0) out.prevClose = pc;
  const hi = num(meta.regularMarketDayHigh);
  const lo = num(meta.regularMarketDayLow);
  if (hi !== undefined && lo !== undefined && hi >= lo && lo > 0) {
    out.high = hi;
    out.low = lo;
  }
  const vol = num(meta.regularMarketVolume);
  if (vol !== undefined && vol > 0) out.volume = vol;
  // the day's own opening price is the first value of the (single) daily candle
  if (timestamp.length > 0 && quote) {
    const o = num(quote.open?.[0]);
    if (o !== undefined && o > 0) out.open = o;
  }
  return out;
}

/** Turn a Yahoo candle answer into [t(sec), o, h, l, c, v] rows. Null rows (halts, gaps) are skipped; impossible ones are dropped. */
export function parseCandles(j: unknown, wanted: string): { rows: CandleRow[]; dropped: number } {
  const { timestamp, quote } = parseChart(j, wanted);
  if (timestamp.length === 0) return { rows: [], dropped: 0 };
  if (!quote) throw new BrokerError('Yahoo Finance sent candles without prices.', 'server');
  const { open, high, low, close, volume } = quote;
  if (![open, high, low, close].every(Array.isArray) || open.length !== timestamp.length || close.length !== timestamp.length) {
    throw new BrokerError('Yahoo Finance sent candles in a layout HD Chart could not read.', 'server');
  }
  const raw: unknown[][] = [];
  for (let i = 0; i < timestamp.length; i++) {
    const o = open[i];
    const h = high[i];
    const l = low[i];
    const c = close[i];
    if (o === null || h === null || l === null || c === null) continue; // Yahoo marks a minute with no trades as null: a gap is the honest picture
    raw.push([timestamp[i], o, h, l, c, Array.isArray(volume) && num(volume[i]) !== undefined ? volume[i] : 0]);
  }
  const res = convertRows(raw);
  return { rows: res.rows, dropped: res.dropped };
}

// ------------------------------------------------------------------------------------------------ HTTP

export interface YahooHttp {
  /** GET /v8/finance/chart/<symbol>?<query> → parsed JSON. Throws BrokerError (never 'auth': a refusal is "server"). */
  chart(symbol: string, query: Record<string, string>, what: string): Promise<unknown>;
}

export function makeYahooHttp(cfg: HubConfig, fetchImpl: typeof fetch, bucket: TokenBucket): YahooHttp {
  return {
    async chart(symbol, query, what) {
      await bucket.take();
      const url = `${cfg.delayed.baseUrl}/v8/finance/chart/${encodeURIComponent(symbol)}?${new URLSearchParams(query).toString()}`;
      try {
        return await callJson(fetchImpl, url, { headers: { 'User-Agent': YAHOO_USER_AGENT, Accept: 'application/json' }, timeoutMs: cfg.timing.restTimeoutMs, what });
      } catch (e) {
        if (!(e instanceof BrokerError)) throw e;
        if (e.status === 404) throw new BrokerError('Yahoo Finance has no data for this symbol.', 'bad_request', 404);
        // the callers treat 'auth' as "your login ended", which has no meaning for a public feed
        if (e.kind === 'auth') throw new BrokerError(`Yahoo Finance refused this server (HTTP ${e.status ?? 403}) — it may block cloud hosts.`, 'server', e.status);
        throw e;
      }
    },
  };
}

// ------------------------------------------------------------------------------------------------ candles

/** our interval → Yahoo's, with the longest span of one request and how far back Yahoo serves that interval (days; recalled, UNVERIFIED) */
const IVAL: Record<string, { code: string; maxDays: number; lookbackDays: number }> = {
  '1m': { code: '1m', maxDays: 7, lookbackDays: 29 },
  '5m': { code: '5m', maxDays: 30, lookbackDays: 59 },
  '15m': { code: '15m', maxDays: 30, lookbackDays: 59 },
  '30m': { code: '30m', maxDays: 30, lookbackDays: 59 },
  '1h': { code: '60m', maxDays: 90, lookbackDays: 720 },
  '1d': { code: '1d', maxDays: 3000, lookbackDays: 36500 },
};

export class YahooCandles implements CandleBackend {
  readonly key = 'yahoo';
  readonly native = ['1m', '5m', '15m', '30m', '1h', '1d'] as const;

  constructor(
    private readonly http: YahooHttp,
    private readonly master: PublicMaster,
    private readonly now: () => number,
  ) {}

  maxDays(base: string): number {
    return IVAL[base]?.maxDays ?? 7;
  }
  async pace(): Promise<void> {
    /* the HTTP layer paces every request itself (one bucket shared with the price poller) */
  }
  authFailed(): void {
    /* nothing to renew: there is no login */
  }
  alignment(rec: InstrumentRecord): 'ist' | 'utc' | ZoneAlign {
    if (rec.exchange === 'FX' || rec.kind === 'future') return 'utc';
    return zoneOf(rec) ?? 'ist';
  }

  async fetch(rec: InstrumentRecord, base: string, from: number, to: number): Promise<{ rows: CandleRow[]; dropped: number }> {
    const iv = IVAL[base];
    if (!iv) throw new BrokerError(`unsupported interval ${base}`, 'bad_request');
    const y = yahooSymbolOf(rec);
    if (!y) throw new BrokerError('The free delayed feed does not carry this symbol.', 'bad_request');
    const tvSym = resolveTradingViewSymbol(y, rec.exchange);
    if (tvSym) {
      let rows = await fetchTradingViewCandles(tvSym, base, from, to);
      if (base === '1d') {
        const seen = new Map<number, CandleRow>();
        for (const r of rows) {
          const t = Math.round(r[0] / DAY_SEC) * DAY_SEC;
          seen.set(t, [t, r[1], r[2], r[3], r[4], r[5]]);
        }
        rows = [...seen.values()].sort((p, q) => p[0] - q[0]);
      }
      if (rows.length > 0 || y === 'NSEIX:NIFTY1!') return { rows, dropped: 0 };
    }
    // Yahoo refuses intraday requests that reach too far back: ask only for what it serves, and answer "nothing" for the rest
    const earliest = Math.floor(this.now() / 1000) - iv.lookbackDays * DAY_SEC;
    const a = Math.max(from, earliest);
    if (a >= to) return { rows: [], dropped: 0 };
    const j = await this.http.chart(y, { period1: String(a), period2: String(to), interval: iv.code, includePrePost: 'false' }, 'Yahoo Finance candles');
    const res = parseCandles(j, y);
    const fx = rec.exchange === 'FX' || rec.kind === 'future';
    const zone = fx ? undefined : zoneOf(rec);
    let rows = res.rows;
    if (base === '1d') {
      // daily candles are stamped by their open: pin them to the calendar day the client draws (IST midnight; forex UTC midnight; a US/world
      // exchange: midnight of the exchange's own calendar day, which is what the app uses for that market too)
      const seen = new Map<number, CandleRow>();
      for (const r of rows) {
        const t = fx ? Math.round(r[0] / DAY_SEC) * DAY_SEC : zone ? zoneParts(zone.tz, r[0]).dayStart : istMidnight(r[0]);
        seen.set(t, [t, r[1], r[2], r[3], r[4], r[5]]);
      }
      rows = [...seen.values()].sort((p, q) => p[0] - q[0]);
    }
    // The "do these times fit NSE hours" test is for Indian symbols. Yahoo sends real UNIX times, so for US/world symbols only the
    // "inside the range we asked for" half applies (passing '1d' skips the market-hours half, which would need exchange hours we only recalled).
    if (zone) checkCandleTimes(rows, '1d', a, to, 'Yahoo Finance');
    else if (!fx) checkCandleTimes(rows, base, a, to, 'Yahoo Finance');
    return { rows, dropped: res.dropped };
  }

  /** exposed for tests */
  symbolOf(rec: InstrumentRecord): string | undefined {
    return yahooSymbolOf(rec) ?? this.master.yahooOf(rec.exchangeType, rec.token);
  }
}

// ------------------------------------------------------------------------------------------------ polled stream

interface Watched {
  exchangeType: number;
  token: string;
  ysym: string;
  hours: PollHours;
  nextAt: number;
  fails: number;
  last?: { ltp: number; ts: number };
}

export interface DelayedPollerOptions {
  cfg: HubConfig;
  log: Logger;
  events: UpstreamEvents;
  http: YahooHttp;
  master: PublicMaster;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** how many price requests one polling round has in flight at once */
const POLL_PARALLEL = 3;

export class DelayedPoller implements UpstreamLike {
  private state: UpstreamState = 'idle';
  private readonly watched = new Map<string, Watched>();
  private readonly wantedSubs = new Map<string, UpSub>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private seq = 0;
  private everOk = false;
  private failedCycles = 0;
  private pauseUntil = 0;
  private pauseMs = 0;
  badFrames = 0;
  private readonly now: () => number;

  constructor(private readonly o: DelayedPollerOptions) {
    this.now = o.now ?? Date.now;
  }

  get status(): UpstreamState {
    return this.state;
  }
  get subCount(): number {
    return this.wantedSubs.size;
  }
  /** symbols actually being asked for (tests) */
  get watching(): number {
    return this.watched.size;
  }

  start(): void {
    if (this.state !== 'idle' && this.state !== 'closed') return;
    this.state = 'connecting';
    this.schedule(0);
  }

  close(): void {
    if (this.state === 'closed') return;
    const was = this.state;
    this.state = 'closed';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (was !== 'idle') this.o.events.state('down');
  }

  subscribe(subs: UpSub[]): void {
    for (const s of subs) {
      this.wantedSubs.set(`${s.mode}|${s.exchangeType}|${s.token}`, s);
      const id = `${s.exchangeType}|${s.token}`;
      if (this.watched.has(id)) continue;
      const ysym = this.o.master.yahooOf(s.exchangeType, s.token);
      if (!ysym) {
        this.badFrames++;
        continue;
      }
      if (this.watched.size >= this.o.cfg.delayed.maxWatched) {
        this.o.events.upstreamError(`The free delayed feed follows at most ${this.o.cfg.delayed.maxWatched} symbols at once across all visitors, so ${ysym} was not added.`);
        continue;
      }
      this.watched.set(id, { exchangeType: s.exchangeType, token: s.token, ysym, hours: this.o.master.hoursOf(s.exchangeType, s.token) ?? (s.exchangeType === FX_SEG ? 'fx' : 'in'), nextAt: 0, fails: 0 });
    }
    if (this.state === 'open' || this.state === 'connecting') this.schedule(0);
  }

  unsubscribe(subs: UpSub[]): void {
    for (const s of subs) this.wantedSubs.delete(`${s.mode}|${s.exchangeType}|${s.token}`);
    const live = new Set([...this.wantedSubs.values()].map((s) => `${s.exchangeType}|${s.token}`));
    for (const id of [...this.watched.keys()]) if (!live.has(id)) this.watched.delete(id);
  }

  private get closed(): boolean {
    return this.state === 'closed';
  }

  private schedule(ms: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.cycle(), Math.max(0, ms));
    this.timer.unref?.();
  }

  /** how long to wait between two requests for one symbol */
  private cadence(w: Watched, t: number): number {
    // the configured gap, stretched when many symbols are watched so that all of them together stay under one request per `spreadMs`
    const poll = Math.max(this.o.cfg.delayed.pollMs, this.watched.size * this.o.cfg.delayed.spreadMs);
    const trading = isPollingHours(w.hours, t);
    return (trading ? poll : Math.max(poll, 5 * 60_000)) * (1 + Math.random() * 0.1);
  }

  private async cycle(): Promise<void> {
    if (this.closed || this.running) return;
    this.running = true;
    try {
      const t0 = this.now();
      if (t0 < this.pauseUntil) return;
      const due = [...this.watched.values()].filter((w) => w.nextAt <= t0).sort((a, b) => a.nextAt - b.nextAt).slice(0, 6);
      let ok = 0;
      const seen: { failed: BrokerError | null; rateLimited: boolean } = { failed: null, rateLimited: false }; // set inside pollOne (a closure, so not plain `let`s)
      /** one symbol: ask, publish, schedule its next look (or its retry) */
      const pollOne = async (w: Watched): Promise<void> => {
        try {
          const tvSym = resolveTradingViewSymbol(w.ysym, w.exchangeType === FX_SEG ? 'FX' : 'US');
          if (tvSym) {
            const tvq = await fetchTradingViewLiveQuote(this.o.fetchImpl ?? fetch, tvSym);
            if (this.closed) return;
            if (tvq && tvq.ltp > 0) {
              const t = this.now();
              this.emit(w, {
                ltp: tvq.ltp,
                ts: tvq.ts,
                ...(tvq.open !== undefined ? { open: tvq.open } : {}),
                ...(tvq.high !== undefined ? { high: tvq.high } : {}),
                ...(tvq.low !== undefined ? { low: tvq.low } : {}),
                ...(tvq.prevClose !== undefined ? { prevClose: tvq.prevClose } : {}),
              });
              w.fails = 0;
              w.nextAt = t + this.cadence(w, t);
              ok++;
              return;
            }
            if (w.ysym === 'NSEIX:NIFTY1!') throw new BrokerError(`No TradingView quote for ${w.ysym}`, 'server');
          }
          const j = await this.o.http.chart(w.ysym, { interval: '1d', range: '1d' }, 'Yahoo Finance price');
          if (this.closed) return;
          const t = this.now();
          this.emit(w, parseQuote(j, w.ysym, t));
          w.fails = 0;
          w.nextAt = t + this.cadence(w, t);
          ok++;
        } catch (e) {
          if (this.closed) return;
          const err = e instanceof BrokerError ? e : new BrokerError(safeText(e, 100), 'server');
          seen.failed = err;
          w.fails++;
          const t = this.now();
          // a symbol Yahoo does not know is retried rarely; a hiccup is retried with growing patience
          w.nextAt = t + (err.kind === 'bad_request' ? 10 * 60_000 : Math.min(5 * 60_000, this.o.cfg.delayed.pollMs * 2 ** Math.min(w.fails, 4)));
          if (err.kind === 'rate') {
            // Yahoo is telling us to slow down: stop everything for a while, longer each time
            this.pauseMs = Math.min(15 * 60_000, Math.max(60_000, this.pauseMs * 2));
            this.pauseUntil = t + this.pauseMs;
            seen.rateLimited = true;
            return;
          }
          if (err.kind === 'bad_request') this.o.events.upstreamError(`${w.ysym}: ${err.message}`);
        }
      };
      // a few at the same time: with one at a time, a watchlist of ten waited ten round trips for its first prices.
      // The shared request budget (`http`'s token bucket) still sets the real pace.
      for (let i = 0; i < due.length && !seen.rateLimited; i += POLL_PARALLEL) {
        if (this.closed) return;
        await Promise.all(due.slice(i, i + POLL_PARALLEL).map(pollOne));
      }
      if (this.closed) return;
      if (ok > 0) {
        this.failedCycles = 0;
        this.pauseMs = 0;
        if (this.state !== 'open') {
          this.state = 'open';
          this.everOk = true;
          this.o.events.state('connected');
        }
      } else if (seen.failed && seen.failed.kind !== 'bad_request') {
        this.failedCycles++;
        this.o.events.upstreamError(seen.failed.message);
        if (this.failedCycles >= 3 && this.state !== 'reconnecting') {
          this.state = 'reconnecting';
          this.o.events.state('reconnecting', seen.failed.message);
        }
      } else if (!this.everOk && this.watched.size === 0 && this.state === 'connecting') {
        this.state = 'open'; // nothing asked for yet: being idle is not a failure
        this.o.events.state('connected');
      }
    } finally {
      this.running = false;
      if (!this.closed) {
        const t = this.now();
        const next = [...this.watched.values()].reduce((m, w) => Math.min(m, w.nextAt), Infinity);
        const wait = Math.max(this.pauseUntil - t, Number.isFinite(next) ? next - t : 5_000, 250);
        this.schedule(Math.min(wait, 30_000));
      }
    }
  }

  private emit(w: Watched, q: DelayedQuote): void {
    if (w.last && w.last.ltp === q.ltp && w.last.ts === q.ts) return; // Yahoo has not moved on since the last look
    w.last = { ltp: q.ltp, ts: q.ts };
    const f: TickFrame = { kind: 'tick', mode: 2, exchangeType: w.exchangeType, token: w.token, seq: ++this.seq, exchTsMs: q.ts, ltp: q.ltp };
    if (q.open !== undefined) f.open = q.open;
    if (q.high !== undefined) f.high = q.high;
    if (q.low !== undefined) f.low = q.low;
    if (q.prevClose !== undefined) f.close = q.prevClose;
    if (q.volume !== undefined) f.volume = q.volume;
    this.o.events.frame(f);
  }
}

// ------------------------------------------------------------------------------------------------ the link

export interface YahooLinkOptions {
  cfg: HubConfig;
  log: Logger;
  fetchImpl: typeof fetch;
  now: () => number;
  /** the shared Angel One symbol list (a public file) */
  angelMaster: SymbolMaster;
}

export const YAHOO_NOTE = 'Free, delayed prices from Yahoo Finance’s unofficial web API — about 15 minutes behind the exchange for NSE/BSE. Not live, not exchange-licensed, for personal use.';

export function createYahooLink(o: YahooLinkOptions): PublicLink & { readonly master: PublicMaster } {
  const bucket = new TokenBucket(3, 3, o.now); // at most ~3 requests a second to Yahoo, whatever the visitors do
  const http = makeYahooHttp(o.cfg, o.fetchImpl, bucket);
  const master = new PublicMaster(o.angelMaster);
  const candles = new YahooCandles(http, master, o.now);
  return {
    broker: 'yahoo',
    label: 'Yahoo Finance · unofficial, delayed',
    master,
    candles,
    feedNote: YAHOO_NOTE,
    async ltp(rec) {
      const y = yahooSymbolOf(rec);
      if (!y) throw new BrokerError('The free delayed feed does not carry this symbol.', 'bad_request');
      const tvSym = resolveTradingViewSymbol(y, rec.exchange);
      if (tvSym) {
        const tvq = await fetchTradingViewLiveQuote(o.fetchImpl, tvSym);
        if (tvq && tvq.ltp > 0) return tvq.ltp;
        if (y === 'NSEIX:NIFTY1!') throw new BrokerError(`No TradingView quote for ${y}`, 'server');
      }
      return parseQuote(await http.chart(y, { interval: '1d', range: '1d' }, 'Yahoo Finance price'), y, o.now()).ltp;
    },
    makeUpstream: (events) => new DelayedPoller({ cfg: o.cfg, log: o.log, events, http, master, fetchImpl: o.fetchImpl, now: o.now }),
    close() {
      bucket.close();
    },
  };
}
