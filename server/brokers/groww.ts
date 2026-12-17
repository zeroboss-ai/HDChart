// Groww as a "bring your own broker" source of Indian market data.
//
// What the visitor gives: the Groww Trade API key plus EITHER the authenticator code (TOTP-token keys) OR the API secret
// (key + secret keys). Flow (from the official growwapi 1.5.0 Python SDK and the growwjs package):
//   POST {api}/v1/token/api/access   Authorization: Bearer <api key>
//        { key_type:'totp', totp }                       — or —   { key_type:'approval', checksum: sha256(secret + timestamp), timestamp }
//   → { token, ... }; every data call then sends  Authorization: Bearer <token>  and  x-api-version: 1.0
//   LTP     GET /v1/live-data/ltp?segment=CASH&exchange_symbols=NSE_RELIANCE,NSE_TCS     (≤ 50 symbols)
//   Candles GET /v1/historical/candles?exchange&segment&groww_symbol&start_time&end_time&candle_interval
//   Symbols https://growwapi-assets.groww.in/instruments/instrument.csv  (public)
//
// Written from those SDKs; NEVER run against a live Groww account. Live prices are POLLED (see growwPoll.ts), not streamed.
// Response shapes the SDKs do not show (candle rows, index prices) are read defensively; anything unrecognised is an error.

import { createHash } from 'node:crypto';
import type { BrokerInfo, CandleRow, OiLeg } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { convertRows } from '../angel/aggregate';
import { TokenBucket } from '../util/bucket';
import { registerSecret, safeText } from '../util/log';
import { DAY_SEC, formatIstMinute, istMidnight } from '../util/time';
import { columns, eachCsvRow, keepCsvLines, parseCsv } from './csv';
import { DerivativeBook, parseExpiryText } from './derivatives';
import { BrokerError } from './errors';
import { growwTrade } from './growwTrade';
import { checkCandleTimes } from './guard';
import { GrowwPoller } from './growwPoll';
import { callJson, detailOf, fetchBytes } from './http';
import { candleList, candleRow } from './kotak';
import { firstNumber, isObj, legOf } from './oi';
import { ListMaster, SEG, canonicalIndexTicker, makeRecord } from './symbols';
import type { BrokerDef, BrokerLink, CandleBackend, ConnectContext, OiSource } from './types';

export const GROWW_INFO: BrokerInfo = {
  id: 'groww',
  name: 'Groww',
  tagline: 'Near-live prices and history from your Groww Trade API subscription',
  fields: [
    {
      key: 'apiKey',
      label: 'API key',
      kind: 'secret',
      required: true,
      stays: 'server',
      pattern: '^[A-Za-z0-9._~+/=-]{20,3000}$',
      maxLen: 3000,
      help: 'The key you generated on Groww\'s Trade API page (the long text).',
    },
    {
      key: 'totp',
      label: 'Authenticator code or secret',
      kind: 'totp',
      required: false,
      stays: 'browser',
      pattern: '^([0-9]{6}|[A-Za-z2-7 =-]{16,128})$',
      maxLen: 128,
      inputMode: 'text',
      help: 'For a TOTP-style key: the current 6-digit code from your authenticator app, or the secret text from when you set it up (then the code is made inside this browser and the secret never leaves it).',
    },
    {
      key: 'apiSecret',
      label: 'API secret',
      kind: 'secret',
      required: false,
      stays: 'server',
      pattern: '^[A-Za-z0-9._~+/=-]{8,300}$',
      maxLen: 300,
      help: 'Only for a key + secret style key: the secret shown with it. Leave empty if you use the authenticator code.',
    },
  ],
  anyOf: ['totp', 'apiSecret'],
  steps: [
    'On Groww\'s Trade API page, subscribe to the Trade API plan and generate an API key.',
    'TOTP-style key: set up the authenticator app Groww shows, then enter the current 6-digit code (or paste the secret text). Key + secret style: enter the API secret instead.',
    'Paste the API key above and press Connect.',
  ],
  cost: 'Needs Groww\'s paid Trade API plan for market data — about ₹499 per month + tax or ₹4,999 per year when this was written. Please confirm current pricing and terms with Groww.',
  feed: 'polled',
  feedNote: 'Prices are asked for about every 1.5 seconds — near-live, not tick-by-tick, and no market depth.',
  loginLife: 'Until about 6 AM IST the next morning. If you saved the authenticator secret or API secret, HD Chart signs in again by itself.',
  docsUrl: 'https://groww.in/trade-api/docs',
  verified: 'docs',
  caveats: [
    'Written from Groww\'s official Python and Node SDKs, but never run against a live Groww account. Compare one chart with the Groww app before relying on it.',
    'Groww\'s own tick stream is not used: prices are polled, so some trades between two polls never appear, and there is no market depth.',
    'Without Groww\'s paid Trade API plan Groww refuses market data; HD Chart then shows Groww\'s own message.',
    'How much history Groww allows per request, and whether index prices are served, are read from documentation and may differ. If a chart cannot load, the error text is Groww\'s.',
    'Your API key, authenticator secret or API secret pass through this server once to sign in; they are kept in its memory only (never saved to disk or logged).',
  ],
};

// ------------------------------------------------------------------------------------------------ instruments

export interface GrowwMaster {
  master: ListMaster;
  /** token (groww_symbol, e.g. "NSE-RELIANCE") → the exchange symbol the price endpoint wants ("NSE_RELIANCE") */
  ltpKey: Map<string, string>;
}

/** "NSE-NIFTY-27Mar25-22000-CE" / "NSE-BAJAJ-AUTO-27Mar25-FUT" → its parts (UNVERIFIED layout, recalled from Groww's docs) */
const GROWW_FNO_SYMBOL = /^NSE-(.+)-(\d{1,2}[A-Za-z]{3}\d{2,4})(?:-(\d+(?:\.\d+)?)-(CE|PE)|-(FUT))$/;

/**
 * Read the NSE futures and options out of Groww's instrument.csv into `book`. UNVERIFIED column names (from Groww's published instrument-file
 * description): exchange, trading_symbol, groww_symbol, instrument_type (FUT / CE / PE), segment (FNO), underlying_symbol, expiry_date,
 * strike_price (rupees), lot_size, tick_size. The contract's token is its groww_symbol, like a share's.
 *
 * Every contract is read TWICE — from the groww_symbol text and from the columns — and a row where the two disagree about expiry, strike
 * or side is skipped and counted: a wrong strike on a chart is worse than a missing one. Where only one source is readable it is used.
 */
export function parseGrowwFno(text: string, book: DerivativeBook): void {
  eachCsvRow(
    text,
    (r, c) => {
      const get = (name: string): string => (c(name) >= 0 ? (r[c(name)] ?? '').trim() : '');
      if (get('segment').toUpperCase() !== 'FNO' || get('exchange').toUpperCase() !== 'NSE') return;
      const type = get('instrument_type').toUpperCase();
      if (type !== 'FUT' && type !== 'CE' && type !== 'PE') return;
      const trading = get('trading_symbol');
      const token = get('groww_symbol');
      const lot = Number(get('lot_size'));
      const rawTick = Number(get('tick_size'));
      // (A) from the symbol text
      const m = GROWW_FNO_SYMBOL.exec(token);
      const fromSym = m ? { underlying: m[1], expiry: parseExpiryText(m[2].replace(/^(\d)([A-Za-z])/, '0$1$2')), strike: m[3] === undefined ? undefined : Number(m[3]), kind: (m[5] ? 'FUT' : m[4]) as 'FUT' | 'CE' | 'PE' } : undefined;
      // (B) from the columns
      const colStrike = Number(get('strike_price'));
      const fromCols = { underlying: get('underlying_symbol'), expiry: parseExpiryText(get('expiry_date')), strike: colStrike > 0 ? colStrike : undefined, kind: type };
      const agree = (k: 'expiry' | 'strike' | 'kind'): boolean => !fromSym || fromSym[k] === undefined || fromCols[k] === undefined || fromSym[k] === fromCols[k];
      const underlying = fromSym?.underlying || fromCols.underlying;
      const expiry = fromSym?.expiry ?? fromCols.expiry;
      const strike = fromSym?.strike ?? fromCols.strike;
      const kind = fromSym?.kind ?? fromCols.kind;
      if (!trading || !token || !underlying || !expiry || !(lot > 0) || !agree('expiry') || !agree('strike') || !agree('kind') || (kind !== 'FUT' && !(strike && strike > 0)) || kind !== type) {
        book.skipped++;
        return;
      }
      const tickSize = Number.isFinite(rawTick) && rawTick > 0 ? (rawTick >= 1 ? rawTick / 100 : rawTick) : 0.05;
      book.add({ underlying, expiry, kind, ...(kind === 'FUT' ? {} : { strike }), token, tradingSymbol: trading, lotSize: Math.round(lot), tickSize });
    },
    (line) => line.includes(',FNO,') || line.includes(',"FNO",'),
  );
}

/** Parse Groww's instrument.csv into NSE/BSE cash stocks and indices (and, into the contract store, the NSE futures and options). Exported for tests. */
export function parseGrowwCsv(text: string, now: () => number = Date.now): GrowwMaster {
  const book = new DerivativeBook(now);
  parseGrowwFno(text, book);
  // the file also lists every option and future contract: for the share list keep only cash-segment lines before parsing anything
  const rows = parseCsv(keepCsvLines(text, (l) => l.includes(',CASH,') || l.includes(',"CASH",')));
  if (rows.length < 1) throw new BrokerError('Groww\'s instrument file looked empty.', 'server');
  const col = columns(rows[0]);
  const iEx = col('exchange');
  const iTs = col('trading_symbol');
  const iGs = col('groww_symbol');
  const iName = col('name');
  const iType = col('instrument_type');
  const iSeg = col('segment');
  const iSeries = col('series');
  const iTick = col('tick_size');
  if (iEx < 0 || iTs < 0 || iGs < 0 || iType < 0 || iSeg < 0) throw new BrokerError('Groww\'s instrument file has an unexpected layout.', 'server');
  const eq: InstrumentRecord[] = [];
  const other: InstrumentRecord[] = [];
  const idx: InstrumentRecord[] = [];
  const ltpKey = new Map<string, string>();
  for (let n = 1; n < rows.length; n++) {
    const r = rows[n];
    if ((r[iSeg] ?? '').trim().toUpperCase() !== 'CASH') continue;
    const exch = (r[iEx] ?? '').trim().toUpperCase();
    if (exch !== 'NSE' && exch !== 'BSE') continue;
    const type = (r[iType] ?? '').trim().toUpperCase();
    if (type !== 'EQ' && type !== 'IDX') continue;
    const trading = (r[iTs] ?? '').trim();
    const growwSymbol = (r[iGs] ?? '').trim();
    if (!trading || !growwSymbol) continue;
    const name = iName >= 0 ? (r[iName] ?? '').trim() : '';
    const nse = exch === 'NSE';
    const isIdx = type === 'IDX';
    const rawTick = iTick >= 0 ? Number(r[iTick]) : NaN;
    const rec = makeRecord({
      exchange: nse ? 'NSE' : 'BSE',
      kind: isIdx ? 'index' : 'stock',
      ticker: isIdx ? canonicalIndexTicker(trading) : trading.replace(/\s+/g, ''),
      name: name || trading,
      token: growwSymbol,
      tradingSymbol: trading,
      exchangeType: nse ? SEG.NSE_CM : SEG.BSE_CM,
      tickSize: Number.isFinite(rawTick) && rawTick > 0 ? (rawTick >= 1 ? rawTick / 100 : rawTick) : undefined, // ≥ 1 is paise
    });
    if (!rec) continue;
    ltpKey.set(growwSymbol, `${exch}_${trading}`);
    const series = iSeries >= 0 ? (r[iSeries] ?? '').trim().toUpperCase() : '';
    (isIdx ? idx : series === 'EQ' || series === '' ? eq : other).push(rec);
  }
  if (eq.length === 0) throw new BrokerError('Groww\'s instrument list looked empty.', 'server');
  return { master: new ListMaster([...idx, ...eq, ...other], book), ltpKey };
}

// ------------------------------------------------------------------------------------------------ candles

/** our interval → Groww's candle_interval, with a cautious longest request span (days) — see the caveat about unverified windows */
const IVAL: Record<string, { code: string; maxDays: number }> = {
  '1m': { code: '1minute', maxDays: 7 },
  '5m': { code: '5minute', maxDays: 15 },
  '10m': { code: '10minute', maxDays: 30 },
  '15m': { code: '15minute', maxDays: 30 },
  '30m': { code: '30minute', maxDays: 30 },
  '1h': { code: '1hour', maxDays: 90 },
  '1d': { code: '1day', maxDays: 170 },
};

/** Groww wants "yyyy-MM-dd HH:mm:ss" in IST */
const stamp = (sec: number): string => `${formatIstMinute(sec)}:00`;

class GrowwCandles implements CandleBackend {
  readonly key = 'groww';
  readonly native = ['1m', '5m', '10m', '15m', '30m', '1h', '1d'] as const;

  constructor(
    private readonly ctx: ConnectContext,
    private readonly get: (path: string, what: string) => Promise<unknown>,
    private readonly bucket: TokenBucket,
    private readonly onAuth: (why: string) => void,
  ) {}

  maxDays(base: string): number {
    return IVAL[base]?.maxDays ?? 7;
  }
  pace(): Promise<void> {
    return this.bucket.take();
  }
  authFailed(reason: string): void {
    this.onAuth(reason);
  }

  async fetch(rec: InstrumentRecord, base: string, from: number, to: number): Promise<{ rows: CandleRow[]; dropped: number }> {
    const iv = IVAL[base];
    if (!iv) throw new BrokerError(`unsupported interval ${base}`, 'bad_request');
    const daily = base === '1d';
    const fno = rec.exchange === 'NFO'; // a contract: exchange NSE, segment FNO (UNVERIFIED — from Groww's candle-request description)
    const q = new URLSearchParams({
      exchange: fno ? 'NSE' : rec.exchange,
      segment: fno ? 'FNO' : 'CASH',
      groww_symbol: rec.token,
      start_time: daily ? `${formatIstMinute(istMidnight(from)).slice(0, 10)} 00:00:00` : stamp(from),
      end_time: daily ? `${formatIstMinute(istMidnight(to)).slice(0, 10)} 23:59:59` : stamp(to),
      candle_interval: iv.code,
    });
    const j = await this.get(`/v1/historical/candles?${q.toString()}`, 'Groww candles');
    const payload = (j as { payload?: unknown } | null)?.payload ?? j;
    const list = candleList(payload);
    if (!list) throw new BrokerError(`Groww candles: ${safeText(detailOf(j) || 'unrecognised response', 120)}`, 'bad_request');
    const rows = list.map(candleRow).filter((r): r is unknown[] => r !== null);
    const res = convertRows(rows);
    if (list.length > 0 && res.rows.length === 0) throw new BrokerError('Groww returned candles in a layout HD Chart could not read.', 'bad_request');
    checkCandleTimes(res.rows, base, from, to, 'Groww');
    return { rows: res.rows, dropped: res.dropped + (list.length - rows.length) };
  }
}

// ------------------------------------------------------------------------------------------------ login + link

/** Read last prices out of {payload:{"NSE_RELIANCE": 2901.5}} (a number, a numeric string, or an object holding ltp). */
export function parseLtpMap(j: unknown, keys: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  const body = ((j as { payload?: unknown } | null)?.payload ?? j) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return out;
  for (const k of keys) {
    const v = body[k];
    const n = typeof v === 'object' && v !== null ? Number((v as Record<string, unknown>).ltp ?? (v as Record<string, unknown>).last_price) : Number(v);
    if (Number.isFinite(n) && n > 0) out.set(k, n);
  }
  return out;
}

/**
 * Open interest from Groww's quote call, which answers for ONE contract per request — so a snapshot is kept small (the contracts nearest
 * the money) and runs a few requests at a time through the login's shared request pacer. Field names (`open_interest`,
 * `previous_open_interest`, `oi_day_change`) are from Groww's documentation, not checked against the live service.
 */
export function growwOiSource(get: (path: string, what: string) => Promise<unknown>, take: () => Promise<void>, parallel = 4): OiSource {
  return {
    maxContracts: 31,
    async read(req) {
      const out = new Map<string, OiLeg>();
      let firstError: unknown;
      let next = 0;
      const recs = req.recs.filter((r) => r.exchangeType === 2 && r.tradingSymbol);
      const worker = async (): Promise<void> => {
        for (;;) {
          const r = recs[next++];
          if (!r) return;
          try {
            await take();
            const q = new URLSearchParams({ exchange: 'NSE', segment: 'FNO', trading_symbol: r.tradingSymbol });
            const j = await get(`/v1/live-data/quote?${q.toString()}`, 'Groww open interest');
            const p = isObj((j as { payload?: unknown } | null)?.payload) ? ((j as { payload: Record<string, unknown> }).payload) : isObj(j) ? j : {};
            const oi = firstNumber(p, ['open_interest', 'openInterest', 'oi']);
            let prev = firstNumber(p, ['previous_open_interest', 'prev_open_interest', 'previous_oi']);
            const chg = firstNumber(p, ['oi_day_change']);
            if (prev === undefined && chg !== undefined && oi !== undefined) prev = oi - chg;
            const leg = legOf({ oi, prev, ltp: firstNumber(p, ['last_price', 'ltp']), pc: firstNumber(isObj(p.ohlc) ? p.ohlc : undefined, ['close']), vol: firstNumber(p, ['volume']) });
            if (leg) out.set(r.id, leg);
          } catch (e) {
            if (e instanceof BrokerError && e.kind === 'auth') throw e;
            firstError ??= e;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, recs.length)) }, worker));
      if (out.size === 0 && firstError) throw firstError;
      return out;
    },
  };
}

/** UNIX ms of the next 06:00 IST strictly after `nowMs` (Groww's daily token reset) */
export function next0600Ist(nowMs: number): number {
  const sec = Math.floor(nowMs / 1000);
  const t = istMidnight(sec) + 6 * 3600;
  return (t > sec ? t : t + DAY_SEC) * 1000;
}

function parseExpiry(v: unknown, nowMs: number): number | undefined {
  const t = typeof v === 'number' ? (v > 1e11 ? v : v * 1000) : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) && t > nowMs && t < nowMs + 3 * DAY_SEC * 1000 ? t : undefined;
}

const TOTP_HINT = ' Authenticator codes last about 30 seconds — enter a fresh one.';

function refused(e: unknown, keyType: 'totp' | 'approval'): BrokerError {
  if (e instanceof BrokerError && (e.kind === 'bad_request' || e.kind === 'auth')) {
    const hint = keyType === 'totp' && /totp|otp|code/i.test(e.message) ? TOTP_HINT : '';
    return new BrokerError(`${e.message}${hint}`, 'auth', e.status);
  }
  return e instanceof BrokerError ? e : new BrokerError(safeText(e, 100), 'server');
}

export const growwBroker: BrokerDef = {
  info: GROWW_INFO,

  async connect(fields, ctx): Promise<BrokerLink> {
    const base = ctx.cfg.brokers.groww.apiBase;
    const timeoutMs = ctx.cfg.timing.restTimeoutMs;
    const apiKey = fields.apiKey;
    registerSecret(apiKey);
    if (fields.apiSecret) registerSecret(fields.apiSecret);
    const headers = (bearer: string): Record<string, string> => ({ Authorization: `Bearer ${bearer}`, Accept: 'application/json', 'x-api-version': '1.0', 'x-client-platform': 'hdchart' });

    // 1) API key + (authenticator code | API secret) → today's access token
    const login = async (keyType: 'totp' | 'approval'): Promise<unknown> => {
      const nowSec = Math.floor(ctx.now() / 1000);
      const json =
        keyType === 'totp'
          ? { key_type: 'totp', totp: fields.totp }
          : { key_type: 'approval', checksum: createHash('sha256').update(`${fields.apiSecret}${nowSec}`).digest('hex'), timestamp: nowSec };
      try {
        return await callJson(ctx.fetchImpl, `${base}/v1/token/api/access`, { method: 'POST', headers: headers(apiKey), json, timeoutMs, what: 'Groww login' });
      } catch (e) {
        throw refused(e, keyType);
      }
    };
    let j1: unknown;
    if (fields.totp && fields.apiSecret) {
      // the visitor filled both because they were unsure which kind of key they have: try the code first, then the secret
      try {
        j1 = await login('totp');
      } catch (e) {
        if (!(e instanceof BrokerError) || e.kind !== 'auth') throw e;
        // if the secret fails too, the code's refusal is the more useful message (a wrong code is the likelier slip)
        j1 = await login('approval').catch(() => {
          throw e;
        });
      }
    } else j1 = await login(fields.totp ? 'totp' : 'approval');
    const d1 = j1 as { token?: unknown; expiry?: unknown } | null;
    if (!d1 || typeof d1.token !== 'string' || d1.token.length < 10) {
      throw new BrokerError(`Groww did not give an access token${detailOf(j1) ? `: ${safeText(detailOf(j1), 120)}` : ''}.`, 'auth');
    }
    const token = d1.token;
    registerSecret(token);
    const expiresAt = parseExpiry(d1.expiry, ctx.now()) ?? next0600Ist(ctx.now());

    // one request pacer for everything this login does (Groww's limit is per account, not per call type)
    const bucket = new TokenBucket(4, 6, ctx.now);
    const get = (path: string, what: string): Promise<unknown> => callJson(ctx.fetchImpl, `${base}${path}`, { headers: headers(token), timeoutMs, what });
    // keys: "NSE_RELIANCE" for a share; "FNO|NSE_NIFTY2532722000CE" for a contract (the endpoint takes one segment per call)
    const ltpRaw = async (keys: string[]): Promise<Map<string, number>> => {
      const out = new Map<string, number>();
      const bySeg: Record<'CASH' | 'FNO', string[]> = { CASH: [], FNO: [] };
      for (const k of keys) (k.startsWith('FNO|') ? bySeg.FNO : bySeg.CASH).push(k.startsWith('FNO|') ? k.slice(4) : k);
      for (const segment of ['CASH', 'FNO'] as const) {
        const list = bySeg[segment];
        if (list.length === 0) continue;
        await bucket.take();
        const q = new URLSearchParams({ segment, exchange_symbols: list.join(',') });
        for (const [k, v] of parseLtpMap(await get(`/v1/live-data/ltp?${q.toString()}`, 'Groww price'), list)) out.set(segment === 'FNO' ? `FNO|${k}` : k, v);
      }
      return out;
    };

    // 2) symbol list, and — at the same time — one price request: it shows early if the account has no market-data plan
    const probe = ltpRaw(['NSE_RELIANCE']).then(
      () => undefined,
      (e: unknown) => e,
    );
    const loaded = await ctx.masters.get<GrowwMaster>('groww:master', ctx.cfg.timing.masterMaxAgeMs, async () => {
      const bytes = await fetchBytes(ctx.fetchImpl, ctx.cfg.brokers.groww.instrumentsUrl, { timeoutMs: Math.max(ctx.cfg.timing.instrumentTimeoutMs, 60_000), what: 'Groww instrument list', maxBytes: 120 * 1024 * 1024 });
      const m = parseGrowwCsv(bytes.toString('utf8'), ctx.now);
      ctx.log.info('Groww instruments loaded', { n: m.master.list.length, contracts: m.master.book?.size ?? 0, skippedContracts: m.master.book?.skipped ?? 0 });
      return m;
    });
    const pe = await probe;
    if (pe instanceof BrokerError && pe.kind === 'auth') {
      throw new BrokerError(`Groww accepted the login but refused a price request: ${safeText(pe.message, 140)} Market data needs Groww's paid Trade API plan.`, 'auth', pe.status);
    }
    if (pe) ctx.log.warn('Groww price probe failed (continuing)', { err: safeText(pe, 80) });

    // what the price endpoint calls a symbol: a share by the list built from the file, a contract by its trading symbol
    const priceKey = (exchangeType: number, token: string): string | undefined => {
      if (exchangeType === 2) {
        const r = loaded.master.byToken(exchangeType, token);
        return r ? `FNO|NSE_${r.tradingSymbol}` : undefined;
      }
      return loaded.ltpKey.get(token);
    };

    let link: BrokerLink;
    const candles = new GrowwCandles(ctx, get, bucket, (why) => link.onInvalid?.(why));
    link = {
      broker: 'groww',
      label: 'Groww · API key',
      master: loaded.master,
      candles,
      trade: growwTrade({ base, token }),
      oi: growwOiSource(get, () => bucket.take()),
      expiresAt,
      feedNote: `Prices are asked for about every ${(ctx.cfg.timing.pollMs / 1000).toFixed(1)} seconds — near-live, not tick-by-tick, and no market depth.`,
      async ltp(rec) {
        const key = priceKey(rec.exchangeType, rec.token);
        if (!key) throw new BrokerError('Groww has no price for that symbol.', 'bad_request');
        const v = (await ltpRaw([key])).get(key);
        if (v === undefined) throw new BrokerError('Groww returned no price for that symbol.', 'bad_request');
        return v;
      },
      makeUpstream: (events) =>
        new GrowwPoller({
          cfg: ctx.cfg,
          log: ctx.log,
          events,
          now: ctx.now,
          fetchLtp: ltpRaw,
          keyOf: priceKey,
        }),
      close() {
        bucket.close();
      },
    };
    return link;
  },
};
