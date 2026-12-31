// Upstox as a "bring your own broker" source of live Indian market data.
//
// What the visitor gives: an Upstox *Analytics Token* (read-only market-data token, free, valid for a year) — or a normal access
// token. What this adapter does with it: symbol list from Upstox's public instrument files, history from the Historical Candle V3
// API, last price from Market Quote V3, ticks from the Market Data Feed V3 stream (see upstoxStream.ts).
//
// Written from Upstox's docs and the official upstox-js-sdk source. NEVER run against a live account from here — see `caveats`.

import { gunzipSync } from 'node:zlib';
import type { BrokerInfo, OiLeg } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { convertRows } from '../angel/aggregate';
import { TokenBucket } from '../util/bucket';
import { registerSecret, safeText } from '../util/log';
import { DAY_SEC, formatIstMinute, istMidnight } from '../util/time';
import { BrokerError } from './errors';
import { upstoxTrade } from './upstoxTrade';
import { callJson, fetchBytes } from './http';
import { chunk, firstNumber, isObj, legOf } from './oi';
import { JsonArrayScanner } from './jsonstream';
import { guardEvents } from './priceguard';
import { DerivativeBook, istDateOfEpoch, parseExpiryText, type RawContract } from './derivatives';
import { ListMaster, SEG, canonicalIndexTicker, makeRecord } from './symbols';
import type { BrokerDef, BrokerLink, CandleBackend, ConnectContext, OiSource } from './types';
import { UpstoxStream } from './upstoxStream';

export const UPSTOX_INFO: BrokerInfo = {
  id: 'upstox',
  name: 'Upstox',
  tagline: 'Live ticks, history and market depth — free with your Upstox account',
  fields: [
    {
      key: 'token',
      label: 'Analytics Token',
      kind: 'secret',
      required: true,
      stays: 'server',
      pattern: '^[A-Za-z0-9._~+/=-]{20,2500}$',
      maxLen: 2500,
      help: 'The long token from your Upstox developer app (Analytics Token — read-only, no orders). A normal access token also works but expires every day.',
    },
  ],
  steps: [
    'Log in at upstox.com and open the Developer Apps page (account.upstox.com/developer/apps).',
    'Create an app (any name; a redirect URL such as https://127.0.0.1 is fine).',
    'Open the app and generate its Analytics Token.',
    'Paste the token here. That is all — no mobile number, PIN or authenticator code is needed.',
  ],
  cost: 'Free. The Analytics Token is included with an Upstox account.',
  feed: 'stream',
  feedNote: 'Live tick stream (Upstox WebSocket).',
  loginLife: 'About one year for the Analytics Token — save it on this device and you will not need to enter it again.',
  docsUrl: 'https://upstox.com/developer/api-documentation/',
  verified: 'docs',
  caveats: [
    'Written from Upstox\'s documentation and official SDK, but never run against a live Upstox account. Compare one chart with the Upstox app before relying on it.',
    'Upstox allows one Analytics Token per account — generating a new one replaces the old one, so this device\'s saved token would stop working.',
    'Upstox rate limits are 50 requests per second and 500 per minute; HD Chart stays well under that.',
  ],
};

// ------------------------------------------------------------------------------------------------ instrument list

const SEGMENT_RE = /"segment"\s*:\s*"(NSE_EQ|NSE_INDEX|BSE_EQ|BSE_INDEX|NSE_FO)"/;
const MAX_FILE_BYTES = 120 * 1024 * 1024;
const MASTER_MAX_AGE_MS = 12 * 3_600_000;

interface UpstoxRow {
  instrument_key?: unknown;
  trading_symbol?: unknown;
  name?: unknown;
  short_name?: unknown;
  segment?: unknown;
  instrument_type?: unknown;
  tick_size?: unknown;
  // futures and options rows
  underlying_symbol?: unknown;
  underlying_type?: unknown;
  lot_size?: unknown;
  strike_price?: unknown;
  expiry?: unknown;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/** One row of Upstox's instrument file → our record (or null). Exported for tests. */
export function upstoxRecord(r: UpstoxRow): InstrumentRecord | null {
  const seg = str(r.segment);
  const key = str(r.instrument_key);
  if (!key.includes('|')) return null;
  const isIndex = seg.endsWith('_INDEX');
  const nse = seg.startsWith('NSE');
  if (!nse && !seg.startsWith('BSE')) return null;
  const sym = str(r.trading_symbol);
  const name = str(r.name) || str(r.short_name) || sym;
  const ticker = isIndex ? canonicalIndexTicker(name || sym) : sym;
  // Upstox lists tick_size in paise (5 = ₹0.05); a value below 1 is already rupees
  const rawTick = Number(r.tick_size);
  const tickSize = Number.isFinite(rawTick) && rawTick > 0 ? (rawTick >= 1 ? rawTick / 100 : rawTick) : undefined;
  return makeRecord({
    exchange: nse ? 'NSE' : 'BSE',
    kind: isIndex ? 'index' : 'stock',
    ticker,
    name,
    token: key,
    tradingSymbol: sym || ticker,
    exchangeType: nse ? SEG.NSE_CM : SEG.BSE_CM,
    tickSize,
  });
}

/**
 * One NSE_FO row → a futures / options contract, or null. UNVERIFIED (from Upstox's published instrument-file description): instrument_type
 * FUT | CE | PE, underlying_symbol, lot_size, strike_price (rupees), expiry as a millisecond timestamp, instrument_key "NSE_FO|<token>".
 */
export function upstoxContract(r: UpstoxRow): RawContract | null {
  if (str(r.segment) !== 'NSE_FO') return null;
  const type = str(r.instrument_type).toUpperCase();
  if (type !== 'FUT' && type !== 'CE' && type !== 'PE') return null;
  const key = str(r.instrument_key);
  if (!key.includes('|')) return null;
  const expiry = istDateOfEpoch(Number(r.expiry)) ?? parseExpiryText(str(r.expiry));
  const trading = str(r.trading_symbol);
  // "NIFTY 24000 CE 30 DEC 25" starts with the underlying, which is the fallback when the column is missing
  const underlying = str(r.underlying_symbol) || trading.split(/\s+/)[0] || '';
  const lot = Number(r.lot_size);
  if (!expiry || !underlying || !(lot > 0)) return null;
  const rawTick = Number(r.tick_size);
  const tickSize = Number.isFinite(rawTick) && rawTick > 0 ? (rawTick >= 1 ? rawTick / 100 : rawTick) : 0.05;
  const c: RawContract = { underlying, expiry, kind: type, token: key, tradingSymbol: trading || key, lotSize: Math.round(lot), tickSize, index: str(r.underlying_type).toUpperCase().includes('INDEX') };
  if (type !== 'FUT') {
    const strike = Number(r.strike_price);
    if (!(strike > 0)) return null;
    c.strike = strike;
  }
  return c;
}

/** Stream one downloaded instrument file (.json.gz or plain .json) and keep the cash and index rows (returned) and, when a book is given, the NSE futures and options (added to it). */
export function parseUpstoxFile(bytes: Buffer, book?: DerivativeBook): InstrumentRecord[] {
  const text = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: MAX_FILE_BYTES }) : bytes;
  const scanner = new JsonArrayScanner();
  const eq: InstrumentRecord[] = [];
  const other: InstrumentRecord[] = [];
  // feed in 1 MiB slices so no single huge string is built
  for (let i = 0; i < text.length; i += 1 << 20) {
    scanner.feed(text.subarray(i, i + (1 << 20)), (objText) => {
      if (!SEGMENT_RE.test(objText)) return;
      let row: UpstoxRow;
      try {
        row = JSON.parse(objText) as UpstoxRow;
      } catch {
        return;
      }
      if (str(row.segment) === 'NSE_FO') {
        const c = book ? upstoxContract(row) : null;
        if (book) {
          if (c) book.add(c);
          else book.skipped++;
        }
        return;
      }
      const rec = upstoxRecord(row);
      if (!rec) return;
      // when two rows share a ticker, the plain "EQ" series should win (ListMaster keeps the first one it sees)
      (str(row.instrument_type) === 'EQ' || rec.kind === 'index' ? eq : other).push(rec);
    });
  }
  return [...eq, ...other];
}

async function loadMaster(ctx: ConnectContext): Promise<ListMaster> {
  const base = ctx.cfg.brokers.upstox.assetsBase;
  const timeoutMs = Math.max(ctx.cfg.timing.instrumentTimeoutMs, 60_000);
  const book = new DerivativeBook(ctx.now);
  const get = async (ex: 'NSE' | 'BSE'): Promise<InstrumentRecord[]> => parseUpstoxFile(await fetchBytes(ctx.fetchImpl, `${base}/market-quote/instruments/exchange/${ex}.json.gz`, { timeoutMs, what: `Upstox ${ex} instrument list`, maxBytes: MAX_FILE_BYTES }), ex === 'NSE' ? book : undefined);
  const [nse, bse] = await Promise.allSettled([get('NSE'), get('BSE')]);
  if (nse.status === 'rejected') throw nse.reason instanceof BrokerError ? nse.reason : new BrokerError('Could not load Upstox\'s instrument list.', 'server');
  if (bse.status === 'rejected') ctx.log.warn('Upstox BSE instrument list unavailable — continuing with NSE only', { err: safeText(bse.reason, 100) });
  const list = [...nse.value, ...(bse.status === 'fulfilled' ? bse.value : [])];
  if (list.length === 0) throw new BrokerError('Upstox\'s instrument list looked empty.', 'server');
  ctx.log.info('Upstox instruments loaded', { n: list.length, contracts: book.size, skippedContracts: book.skipped });
  return new ListMaster(list, book);
}

// ------------------------------------------------------------------------------------------------ candles

/** our native interval → Upstox (unit, interval). 1h is asked as 60 minutes so its bars start at the 09:15 session open like every other minute bar (unverified for hours). */
const UNIT: Record<string, [string, number]> = {
  '1m': ['minutes', 1],
  '3m': ['minutes', 3],
  '5m': ['minutes', 5],
  '10m': ['minutes', 10],
  '15m': ['minutes', 15],
  '30m': ['minutes', 30],
  '1h': ['minutes', 60],
  '1d': ['days', 1],
};

const ymd = (sec: number): string => formatIstMinute(sec).slice(0, 10);

class UpstoxCandles implements CandleBackend {
  readonly key = 'upstox';
  readonly native = ['1m', '3m', '5m', '10m', '15m', '30m', '1h', '1d'] as const;
  private readonly bucket: TokenBucket;

  constructor(
    private readonly ctx: ConnectContext,
    private readonly token: string,
    private readonly onAuth: (why: string) => void,
    rps: number,
  ) {
    this.bucket = new TokenBucket(rps, Math.max(2, rps * 2), ctx.now);
  }

  /** documented limits: minutes ≤15 → 1 month, other minutes and hours → 1 quarter, days → 10 years */
  maxDays(base: string): number {
    if (base === '1d') return 3650;
    const m = UNIT[base]?.[1] ?? 1;
    return m <= 15 ? 30 : 90;
  }
  pace(): Promise<void> {
    return this.bucket.take();
  }
  authFailed(reason: string): void {
    this.onAuth(reason);
  }
  close(): void {
    this.bucket.close();
  }

  private get(path: string): Promise<unknown> {
    return callJson(this.ctx.fetchImpl, `${this.ctx.cfg.brokers.upstox.apiBase}${path}`, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
      timeoutMs: this.ctx.cfg.timing.restTimeoutMs,
      what: 'Upstox candles',
    });
  }

  async fetch(rec: InstrumentRecord, base: string, from: number, to: number): Promise<{ rows: import('../../shared/protocol').CandleRow[]; dropped: number }> {
    const u = UNIT[base];
    if (!u) throw new BrokerError(`unsupported interval ${base}`, 'bad_request');
    const [unit, n] = u;
    const key = encodeURIComponent(rec.token);
    const today = istMidnight(Math.floor(this.ctx.now() / 1000));
    const fromDay = istMidnight(from);
    const toDay = istMidnight(to);
    const out: import('../../shared/protocol').CandleRow[] = [];
    let dropped = 0;
    const take = (j: unknown): void => {
      const candles = ((j as { data?: { candles?: unknown } } | null)?.data ?? {}).candles;
      const c = convertRows(candles);
      out.push(...c.rows);
      dropped += c.dropped;
    };
    // Upstox keeps "today" in a separate (intraday) endpoint; the history endpoint ends yesterday
    const histEnd = Math.min(toDay, today - DAY_SEC);
    if (fromDay <= histEnd) take(await this.get(`/v3/historical-candle/${key}/${unit}/${n}/${ymd(histEnd)}/${ymd(fromDay)}`));
    if (toDay >= today) {
      try {
        take(await this.get(`/v3/historical-candle/intraday/${key}/${unit}/${n}`));
      } catch (e) {
        // a failing "today" call must not throw away the history already fetched — except when the login is dead
        if (e instanceof BrokerError && (e.kind === 'auth' || out.length === 0)) throw e;
      }
    }
    return { rows: out, dropped };
  }
}

// ------------------------------------------------------------------------------------------------ connect

/** the JWT's own `exp` (seconds) if the token carries one; otherwise unknown */
function tokenExpiryMs(token: string, nowMs: number): number | undefined {
  try {
    const part = token.split('.')[1];
    if (!part) return undefined;
    const exp = (JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { exp?: unknown }).exp;
    const ms = typeof exp === 'number' ? exp * 1000 : NaN;
    return Number.isFinite(ms) && ms > nowMs ? ms : undefined;
  } catch {
    return undefined;
  }
}

const REST_RPS = 5; // 500 requests/minute is Upstox's cap; 5/s sustained is 300/min

/**
 * Open interest from Upstox: the whole chain of an expiry in ONE call (`/v2/option/chain` — it carries today's and the previous close's open
 * interest), and market quotes (`/v2/market-quote/quotes`, today's open interest only) for whatever that call did not cover (the future, or
 * everything if the chain call fails). Field names are from Upstox's documentation, not checked against the live service.
 */
export function upstoxOiSource(rest: (path: string, what: string) => Promise<unknown>, take: () => Promise<void>): OiSource {
  const QUOTE_KEYS = 100;
  return {
    maxContracts: 600,
    async read(req) {
      const out = new Map<string, OiLeg>();
      const want = new Map<string, string>(); // instrument key → symbol id
      for (const r of req.recs) want.set(r.token, r.id);

      if (req.spot && /^\d{4}-\d{2}-\d{2}$/.test(req.expiry)) {
        try {
          await take();
          const j = await rest(`/v2/option/chain?instrument_key=${encodeURIComponent(req.spot.token)}&expiry_date=${encodeURIComponent(req.expiry)}`, 'Upstox option chain');
          const rows = (j as { data?: unknown } | null)?.data;
          if (Array.isArray(rows)) {
            for (const row of rows) {
              if (!isObj(row)) continue;
              for (const side of ['call_options', 'put_options'] as const) {
                const o = row[side];
                if (!isObj(o)) continue;
                const key = typeof o.instrument_key === 'string' ? o.instrument_key : '';
                const id = want.get(key);
                const md = isObj(o.market_data) ? o.market_data : undefined;
                if (!id || !md) continue;
                const leg = legOf({ oi: firstNumber(md, ['oi']), prev: firstNumber(md, ['prev_oi']), ltp: firstNumber(md, ['ltp']), pc: firstNumber(md, ['close_price']), vol: firstNumber(md, ['volume']) });
                if (leg) out.set(id, leg);
              }
            }
          }
        } catch (e) {
          if (e instanceof BrokerError && e.kind === 'auth') throw e; // a dead login is not a reason to try the quote call
          // anything else: the market-quote call below covers it
        }
      }

      const rest2 = req.recs.filter((r) => !out.has(r.id));
      for (const part of chunk(rest2, QUOTE_KEYS)) {
        try {
          await take();
          const j = await rest(`/v2/market-quote/quotes?instrument_key=${part.map((r) => encodeURIComponent(r.token)).join(',')}`, 'Upstox quotes');
          const data = (j as { data?: unknown } | null)?.data;
          if (!isObj(data)) continue;
          for (const q of Object.values(data)) {
            if (!isObj(q)) continue;
            const id = want.get(typeof q.instrument_token === 'string' ? q.instrument_token : '');
            if (!id) continue;
            const ohlc = isObj(q.ohlc) ? q.ohlc : undefined;
            const leg = legOf({ oi: firstNumber(q, ['oi']), ltp: firstNumber(q, ['last_price']), pc: firstNumber(ohlc, ['close']), vol: firstNumber(q, ['volume']) });
            if (leg) out.set(id, leg);
          }
        } catch (e) {
          if (out.size === 0 || (e instanceof BrokerError && e.kind === 'auth')) throw e;
          break; // keep what arrived before the hiccup
        }
      }
      return out;
    },
  };
}

export const upstoxBroker: BrokerDef = {
  info: UPSTOX_INFO,

  async connect(fields, ctx): Promise<BrokerLink> {
    const token = fields.token;
    registerSecret(token);
    const api = ctx.cfg.brokers.upstox.apiBase;
    const auth = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
    const rest = (path: string, what: string): Promise<unknown> => callJson(ctx.fetchImpl, `${api}${path}`, { headers: auth, timeoutMs: ctx.cfg.timing.restTimeoutMs, what });

    const priceOf = (j: unknown): number => {
      const data = (j as { data?: unknown } | null)?.data;
      const first = data && typeof data === 'object' ? Object.values(data as Record<string, unknown>)[0] : undefined;
      const v = Number((first as { last_price?: unknown } | undefined)?.last_price);
      if (!Number.isFinite(v) || v <= 0) throw new BrokerError('Upstox returned no price.', 'bad_request');
      return v;
    };

    // 1) prove the token works (one cheap market-data call) while the instrument list loads
    const probe = async (): Promise<void> => {
      try {
        priceOf(await rest(`/v3/market-quote/ltp?instrument_key=${encodeURIComponent('NSE_INDEX|Nifty 50')}`, 'Upstox login check'));
      } catch (e) {
        if (e instanceof BrokerError && e.kind === 'auth') throw new BrokerError('Upstox rejected this token. Check that it was copied completely and has not expired or been replaced.', 'auth', e.status);
        // a price-less answer outside market hours is still a valid login; only transport or auth problems matter
        if (e instanceof BrokerError && e.kind === 'bad_request' && e.message.includes('no price')) return;
        throw e;
      }
    };
    const [, master] = await Promise.all([probe(), ctx.masters.get('upstox:master', MASTER_MAX_AGE_MS, () => loadMaster(ctx))]);

    let link: BrokerLink;
    const candles = new UpstoxCandles(ctx, token, (why) => link.onInvalid?.(why), REST_RPS);
    const ltpBucket = new TokenBucket(REST_RPS, 5, ctx.now);
    const guardBucket = new TokenBucket(REST_RPS, 5, ctx.now);
    const checkedFoEx = new Set<number>();
    const isFoEx = (ex: number): boolean => ex === 2 || ex === 4 || ex === 5;
    const fetchLtp = async (rec: InstrumentRecord, bucket: TokenBucket): Promise<number> => {
      await bucket.take();
      return priceOf(await rest(`/v3/market-quote/ltp?instrument_key=${encodeURIComponent(rec.token)}`, 'Upstox price'));
    };
    const exp = tokenExpiryMs(token, ctx.now());

    const authorize = async (): Promise<string> => {
      const j = await rest('/v3/feed/market-data-feed/authorize', 'Upstox stream login');
      const d = (j as { data?: Record<string, unknown> } | null)?.data ?? {};
      const raw = d.authorized_redirect_uri ?? d.authorizedRedirectUri;
      let u: URL;
      try {
        u = new URL(typeof raw === 'string' ? raw : '');
      } catch {
        throw new BrokerError('Upstox did not return a stream address.', 'server');
      }
      // only ever connect to an Upstox host over TLS (or to the configured API host, which tests point at a local server)
      const apiHost = new URL(api).hostname;
      const ok = (u.protocol === 'wss:' && u.hostname.endsWith('.upstox.com')) || u.hostname === apiHost;
      if (!ok || (u.protocol !== 'wss:' && u.protocol !== 'ws:')) throw new BrokerError('Upstox returned an unexpected stream address.', 'server');
      return u.toString();
    };

    link = {
      broker: 'upstox',
      label: 'Upstox · market data',
      master,
      candles,
      trade: upstoxTrade({ base: api, token }),
      oi: upstoxOiSource(rest, () => ltpBucket.take()),
      ...(exp !== undefined ? { expiresAt: exp } : {}),
      feedNote: UPSTOX_INFO.feedNote,
      ltp: (rec) => fetchLtp(rec, ltpBucket),
      makeUpstream: (events) =>
        new UpstoxStream({
          cfg: ctx.cfg,
          log: ctx.log,
          now: ctx.now,
          authorize,
          // Cash stocks stay guarded against a wrong scale factor. F&O contracts pass every tick straight through with zero hold/drop,
          // checking only the first contract per F&O exchange in the background.
          events: guardEvents(events, {
            log: ctx.log,
            now: ctx.now,
            holdFirst: (ex) => !isFoEx(ex),
            shouldCheck: (ex) => {
              if (!isFoEx(ex)) return true;
              if (checkedFoEx.has(ex)) return false;
              checkedFoEx.add(ex);
              return true;
            },
            shouldBlock: (_ltp, _rest, ex) => !isFoEx(ex),
            verify: async (ex, tok) => {
              const r = master.byToken(ex, tok);
              return r ? fetchLtp(r, guardBucket) : undefined;
            },
            label: (ex, tok) => master.byToken(ex, tok)?.id ?? tok,
          }),
        }),
      close() {
        candles.close();
        ltpBucket.close();
        guardBucket.close();
      },
    };
    return link;
  },
};
