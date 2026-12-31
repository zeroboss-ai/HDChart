// Kotak Neo as a "bring your own broker" source of live Indian market data.
//
// What the visitor gives: the Neo API consumer key (token), mobile number, UCC, an authenticator (TOTP) code and the MPIN.
// Flow (from the official kotakneoapi 3.0.13 SDK):
//   POST {mis}/login/1.0/tradeApiLogin     { mobileNumber, ucc, totp }    headers Authorization=<consumer key>, neo-fin-key=neotradeapi
//   POST {mis}/login/1.0/tradeApiValidate  { mpin }                       headers Authorization, sid, Auth=<view token>, neo-fin-key
//   → trade token, sid, dataCenter, baseUrl, feedUrl;   history / quotes / instrument list then only need Authorization=<consumer key>.
//
// Written from that SDK source and its docstrings. NEVER run against a live Kotak account from here. Response shapes the SDK
// does not show (candles, quotes, index rows) are parsed defensively; anything unrecognised is an error, never a guessed price.

import type { BrokerInfo, CandleRow, OiLeg } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';
import { convertRows } from '../angel/aggregate';
import { totp as makeTotp } from '../totp';
import { TokenBucket } from '../util/bucket';
import { registerSecret, safeText } from '../util/log';
import { formatIstMinute } from '../util/time';
import { columns, eachCsvRow, parseCsv } from './csv';
import { DerivativeBook, istDateOfEpoch, parseExpiryText, strikeText } from './derivatives';
import { BrokerError } from './errors';
import { next0600Ist } from './groww';
import { kotakTrade } from './kotakTrade';
import { checkCandleTimes } from './guard';
import { callJson, detailOf, fetchBytes } from './http';
import { KotakStream, SEG_NAME, isIndexToken } from './kotakStream';
import { chunk, firstNumber, isObj, legOf, numberish } from './oi';
import { guardEvents } from './priceguard';
import { ListMaster, SEG, makeRecord } from './symbols';
import type { BrokerDef, BrokerLink, CandleBackend, ConnectContext, OiSource } from './types';

export const KOTAK_INFO: BrokerInfo = {
  id: 'kotak',
  name: 'Kotak Neo',
  tagline: 'Live ticks, depth and history from your Kotak Neo account',
  fields: [
    {
      key: 'consumerKey',
      label: 'Consumer key (API token)',
      kind: 'secret',
      required: true,
      stays: 'server',
      pattern: '^[A-Za-z0-9._~+/=-]{8,2048}$',
      maxLen: 2048,
      help: 'The token of the application you created in Kotak Neo\'s TradeAPI / API dashboard.',
    },
    {
      key: 'mobile',
      label: 'Registered mobile number',
      kind: 'text',
      required: true,
      stays: 'server',
      pattern: '^(\\+?91)?[6-9][0-9]{9}$',
      maxLen: 14,
      inputMode: 'numeric',
      placeholder: '10-digit number',
      help: 'The mobile number registered with Kotak. +91 is added for you.',
    },
    { key: 'ucc', label: 'UCC (client code)', kind: 'text', required: true, stays: 'server', pattern: '^[A-Za-z0-9]{3,20}$', maxLen: 20, help: 'Your Unique Client Code, shown in your Kotak Neo profile.' },
    {
      key: 'totp',
      label: 'Authenticator code or secret',
      kind: 'totp',
      required: true,
      stays: 'browser',
      pattern: '^([0-9]{6}|[A-Za-z2-7 =-]{16,128})$',
      maxLen: 128,
      inputMode: 'text',
      help: 'The 6-digit code from the authenticator app you registered for Kotak\'s TradeAPI. If you kept the secret text from that registration, paste it instead — the code is then made inside this browser and the secret never leaves it. Otherwise type the current 6-digit code.',
    },
    { key: 'mpin', label: 'MPIN', kind: 'secret', required: true, stays: 'server', pattern: '^[0-9]{4,6}$', maxLen: 6, inputMode: 'numeric', help: 'The MPIN you use in the Kotak Neo app.' },
  ],
  steps: [
    'In Kotak Neo open TradeAPI (API dashboard) and create an application; copy its token — that is the consumer key.',
    'Register an authenticator app for TradeAPI login (TOTP) in the same place, and keep the secret text if it shows one.',
    'Enter your registered mobile number, UCC, the current 6-digit authenticator code (or the secret) and your MPIN.',
  ],
  cost: 'Included with a Kotak Neo account as far as Kotak\'s public information says — please confirm the current terms with Kotak.',
  feed: 'stream',
  feedNote: 'Live tick stream (Kotak SFeed WebSocket).',
  loginLife: 'One trading day. To sign in again automatically HD Chart needs a fresh code, so it can only do that if you saved the authenticator secret (not a typed 6-digit code).',
  docsUrl: 'https://github.com/Kotak-Neo/kotak-neo-api',
  verified: 'docs',
  caveats: [
    'Written from Kotak\'s official Python SDK, but never run against a live Kotak account. Compare one chart with the Neo app before relying on it.',
    'Several Kotak response layouts (candles, quotes, index list) are read defensively. If something shows no data, the message will say what Kotak returned.',
    'Wrong MPIN or authenticator codes can lock your Kotak login. HD Chart limits attempts, but check your details before pressing Connect.',
    'Your mobile, UCC, MPIN and consumer key pass through this server once to sign in; they are kept in its memory only (never saved to disk or logged).',
  ],
};

// ------------------------------------------------------------------------------------------------ instruments

/** Indices are subscribed by NAME on Kotak (inputtoken "nse_cm|Nifty 50"). Names are from Kotak's SDK docs; unverified. */
const INDEX_TABLE: ReadonlyArray<{ seg: 'nse_cm' | 'bse_cm'; ticker: string; token: string }> = [
  { seg: 'nse_cm', ticker: 'NIFTY', token: 'Nifty 50' },
  { seg: 'nse_cm', ticker: 'BANKNIFTY', token: 'Nifty Bank' },
  { seg: 'nse_cm', ticker: 'FINNIFTY', token: 'Nifty Fin Service' },
  { seg: 'nse_cm', ticker: 'MIDCPNIFTY', token: 'NIFTY MID SELECT' },
  { seg: 'nse_cm', ticker: 'NIFTYNXT50', token: 'Nifty Next 50' },
  { seg: 'nse_cm', ticker: 'INDIA_VIX', token: 'India VIX' },
  { seg: 'nse_cm', ticker: 'NIFTY_IT', token: 'Nifty IT' },
  { seg: 'nse_cm', ticker: 'NIFTY_MIDCAP_100', token: 'Nifty Midcap 100' },
  { seg: 'bse_cm', ticker: 'SENSEX', token: 'SENSEX' },
  { seg: 'bse_cm', ticker: 'BANKEX', token: 'BANKEX' },
];

export function kotakIndexRecords(): InstrumentRecord[] {
  const out: InstrumentRecord[] = [];
  for (const i of INDEX_TABLE) {
    const nse = i.seg === 'nse_cm';
    const r = makeRecord({ exchange: nse ? 'NSE' : 'BSE', kind: 'index', ticker: i.ticker, name: i.token, token: i.token, tradingSymbol: i.token, exchangeType: nse ? SEG.NSE_CM : SEG.BSE_CM });
    if (r) out.push(r);
  }
  return out;
}

/** Parse one Kotak scrip-master CSV (nse_cm or bse_cm) into stock records. Exported for tests. */
export function parseKotakCsv(text: string, seg: 'nse_cm' | 'bse_cm'): InstrumentRecord[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const col = columns(rows[0]);
  const iTok = col('pSymbol');
  const iName = col('pSymbolName');
  const iTrd = col('pTrdSymbol');
  const iDesc = col('pDesc');
  const iGroup = col('pGroup');
  const iTick = col('dTickSize');
  if (iTok < 0 || (iName < 0 && iTrd < 0)) throw new BrokerError('Kotak\'s instrument file has an unexpected layout.', 'server');
  const nse = seg === 'nse_cm';
  const eq: InstrumentRecord[] = [];
  const other: InstrumentRecord[] = [];
  for (let n = 1; n < rows.length; n++) {
    const r = rows[n];
    const token = (r[iTok] ?? '').trim();
    if (!/^\d{1,9}$/.test(token)) continue; // stock tokens are numbers; anything else is not a cash instrument row
    const trd = iTrd >= 0 ? (r[iTrd] ?? '').trim() : '';
    const group = iGroup >= 0 ? (r[iGroup] ?? '').trim().toUpperCase() : '';
    if (group === 'IN' || group === 'INDEX') continue;
    let ticker = (iName >= 0 ? (r[iName] ?? '').trim() : '') || trd.replace(/-(EQ|BE|BZ|SM|ST)$/i, '');
    ticker = ticker.replace(/\s+/g, '');
    if (!ticker) continue;
    const rawTick = iTick >= 0 ? Number(r[iTick]) : NaN;
    const rec = makeRecord({
      exchange: nse ? 'NSE' : 'BSE',
      kind: 'stock',
      ticker,
      name: (iDesc >= 0 ? (r[iDesc] ?? '').trim() : '') || ticker,
      token,
      tradingSymbol: trd || ticker,
      exchangeType: nse ? SEG.NSE_CM : SEG.BSE_CM,
      tickSize: Number.isFinite(rawTick) && rawTick > 0 ? (rawTick >= 1 ? rawTick / 100 : rawTick) : undefined,
    });
    if (!rec) continue;
    (group === 'EQ' || /-EQ$/i.test(trd) ? eq : other).push(rec);
  }
  return [...eq, ...other];
}

/**
 * A Kotak futures-and-options expiry cell → "2025-12-30". UNVERIFIED: Kotak's NSE files are said to count seconds from 1 January 1980
 * (the exchange's own convention), so that is tried first, then the Unix epoch, then ordinary date text. Only a date within a sensible
 * window (a year back to six years ahead) is accepted — a wrong guess is rejected, never used.
 */
export function kotakExpiry(cell: string, nowMs: number): string | undefined {
  const t = cell.trim();
  if (!t) return undefined;
  const n = Number(t);
  const lo = nowMs - 400 * 86_400_000;
  const hi = nowMs + 6 * 366 * 86_400_000;
  const inWindow = (iso: string | undefined): iso is string => {
    if (!iso) return false;
    const ms = Date.parse(`${iso}T12:00:00+05:30`);
    return ms >= lo && ms <= hi;
  };
  if (Number.isFinite(n) && n >= 1e8) {
    for (const base of [315_532_800, 0]) {
      const d = istDateOfEpoch(n + base);
      if (inWindow(d)) return d;
    }
    return undefined;
  }
  const d = parseExpiryText(t);
  return inWindow(d) ? d : undefined;
}

/**
 * Read Kotak's nse_fo scrip master into `book`. UNVERIFIED column names (from Kotak's scrip-master description): pSymbol (token),
 * pSymbolName (underlying), pTrdSymbol, pOptionType (CE / PE / XX), pInstType (FUTIDX / FUTSTK / OPTIDX / OPTSTK), lLotSize,
 * lExpiryDate, "dStrikePrice;" (stored ×100), dTickSize. Because the strike scaling and the symbol layout are exactly what is easy to
 * get wrong, an option's strike must AGREE with the end of its trading symbol ("…24000CE") under one of the two scalings, or the row is
 * skipped and counted — HD Chart would rather show a smaller chain than label a contract with the wrong strike.
 */
export function parseKotakFoCsv(text: string, book: DerivativeBook, nowMs: number, exchange: 'NFO' | 'BFO' | 'MCX' = 'NFO'): void {
  eachCsvRow(text, (r, c) => {
    const get = (name: string): string => (c(name) >= 0 ? (r[c(name)] ?? '').trim() : '');
    const token = get('pSymbol');
    const underlying = get('pSymbolName');
    const trading = get('pTrdSymbol');
    const right = get('pOptionType').toUpperCase();
    const inst = get('pInstType').toUpperCase();
    const isOpt = right === 'CE' || right === 'PE';
    const isFut = !isOpt && inst.startsWith('FUT');
    const expiry = kotakExpiry(get('lExpiryDate') || get('pExpiryDate'), nowMs);
    const lot = Number(get('lLotSize'));
    const rawTick = Number(get('dTickSize'));
    const bad = (): void => void book.skipped++;
    if (!/^\d{1,9}$/.test(token) || !underlying || !expiry || !(lot > 0) || (!isOpt && !isFut)) return bad();
    const tickSize = Number.isFinite(rawTick) && rawTick > 0 ? (rawTick >= 1 ? rawTick / 100 : rawTick) : 0.05;
    const base = { underlying, expiry, token, tradingSymbol: trading || token, lotSize: Math.round(lot), tickSize, index: inst.endsWith('IDX'), exchange };
    if (isFut) {
      book.add({ ...base, kind: 'FUT' });
      return;
    }
    const rawStrike = Number(get('dStrikePrice'));
    const tail = trading.replace(/[^A-Za-z0-9.]/g, '').toUpperCase();
    const strike = [rawStrike / 100, rawStrike].find((k) => k > 0 && Number.isFinite(k) && tail.endsWith(`${strikeText(k)}${right}`));
    if (strike === undefined) return bad();
    book.add({ ...base, kind: right as 'CE' | 'PE', strike });
  });
  // a file whose columns are not the ones above simply adds nothing; the caller logs how many rows were skipped
}

async function loadMaster(ctx: ConnectContext, base: string, consumerKey: string): Promise<ListMaster> {
  const timeoutMs = Math.max(ctx.cfg.timing.instrumentTimeoutMs, 30_000);
  const idx = await callJson(ctx.fetchImpl, `${base}/script-details/1.0/masterscrip/file-paths`, { headers: { Authorization: consumerKey }, timeoutMs: ctx.cfg.timing.restTimeoutMs, what: 'Kotak instrument list' });
  const paths = (idx as { data?: { filesPaths?: unknown } } | null)?.data?.filesPaths;
  if (!Array.isArray(paths)) throw new BrokerError('Kotak did not list its instrument files.', 'server');
  const fileOf = async (seg: string): Promise<string> => {
    const url = paths.find((p): p is string => typeof p === 'string' && p.toLowerCase().includes(seg));
    if (!url) throw new BrokerError(`Kotak has no ${seg} instrument file.`, 'server');
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new BrokerError('Kotak returned an unexpected file address.', 'server');
    return (await fetchBytes(ctx.fetchImpl, u.toString(), { timeoutMs, what: `Kotak ${seg} instrument file`, maxBytes: 60 * 1024 * 1024 })).toString('utf8');
  };
  const load = async (seg: 'nse_cm' | 'bse_cm'): Promise<InstrumentRecord[]> => parseKotakCsv(await fileOf(seg), seg);
  const book = new DerivativeBook(ctx.now);
  const loadFo = async (): Promise<void> => parseKotakFoCsv(await fileOf('nse_fo'), book, ctx.now(), 'NFO');
  const loadBfo = async (): Promise<void> => parseKotakFoCsv(await fileOf('bse_fo'), book, ctx.now(), 'BFO');
  const loadMcx = async (): Promise<void> => parseKotakFoCsv(await fileOf('mcx_fo'), book, ctx.now(), 'MCX');
  const [nse, bse, fo, bfo, mcx] = await Promise.allSettled([load('nse_cm'), load('bse_cm'), loadFo(), loadBfo(), loadMcx()]);
  if (fo.status === 'rejected') ctx.log.warn('Kotak NSE futures & options file unavailable — charts for shares and indices still work', { err: safeText(fo.reason, 100) });
  if (bfo.status === 'rejected') ctx.log.warn('Kotak BSE futures & options (SENSEX/BANKEX) file unavailable', { err: safeText(bfo.reason, 100) });
  if (mcx.status === 'rejected') ctx.log.warn('Kotak MCX commodity file (GOLD/SILVER/CRUDEOIL/NATURALGAS) unavailable', { err: safeText(mcx.reason, 100) });
  if (nse.status === 'rejected') throw nse.reason instanceof BrokerError ? nse.reason : new BrokerError('Could not load Kotak\'s instrument list.', 'server');
  if (bse.status === 'rejected') ctx.log.warn('Kotak BSE instrument file unavailable — continuing with NSE only', { err: safeText(bse.reason, 100) });
  const list = [...kotakIndexRecords(), ...nse.value, ...(bse.status === 'fulfilled' ? bse.value : [])];
  if (nse.value.length === 0) throw new BrokerError('Kotak\'s instrument list looked empty.', 'server');
  ctx.log.info('Kotak instruments loaded', { n: list.length, contracts: book.size, skippedContracts: book.skipped });
  return new ListMaster(list, book);
}

// ------------------------------------------------------------------------------------------------ candles

/** our interval → Kotak's, with the documented maximum range (days) of one request */
const IVAL: Record<string, { code: string; maxDays: number }> = {
  '1m': { code: '1min', maxDays: 30 },
  '3m': { code: '3min', maxDays: 30 },
  '5m': { code: '5min', maxDays: 30 },
  '10m': { code: '10min', maxDays: 60 },
  '15m': { code: '15min', maxDays: 60 },
  '30m': { code: '30min', maxDays: 90 },
  '1h': { code: '60min', maxDays: 90 },
  '1d': { code: 'D', maxDays: 180 },
};

const ymd = (sec: number): string => formatIstMinute(sec).slice(0, 10);

const KEYS = {
  t: ['time', 'timestamp', 'datetime', 'date', 'ts', 't', 'candle_time', 'candletime'],
  o: ['open', 'o'],
  h: ['high', 'h'],
  l: ['low', 'l'],
  c: ['close', 'c'],
  v: ['volume', 'vol', 'v'],
};

function pick(o: Record<string, unknown>, names: string[]): unknown {
  const lower = new Map(Object.keys(o).map((k) => [k.toLowerCase(), k]));
  for (const n of names) {
    const k = lower.get(n);
    if (k !== undefined) return o[k];
  }
  return undefined;
}

/** find the candle list in whatever envelope Kotak used: [..], {data:[..]}, {data:{candles:[..]}}, {candles:[..]} … */
export function candleList(j: unknown): unknown[] | undefined {
  if (Array.isArray(j)) return j;
  if (!j || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  for (const k of ['data', 'candles', 'result', 'history']) {
    const v = o[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      const inner = candleList(v);
      if (inner) return inner;
    }
  }
  return undefined;
}

/** one candle as an array [time, o, h, l, c, v] — from an array, or from an object with the usual key names */
export function candleRow(c: unknown): unknown[] | null {
  if (Array.isArray(c)) return c;
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  let t = pick(o, KEYS.t);
  if (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.trim())) t = `${t.trim()}T00:00:00`; // a date-only stamp is that day's IST midnight
  const row = [t, pick(o, KEYS.o), pick(o, KEYS.h), pick(o, KEYS.l), pick(o, KEYS.c), pick(o, KEYS.v) ?? 0];
  return row.slice(0, 5).some((x) => x === undefined) ? null : row;
}

class KotakCandles implements CandleBackend {
  readonly key = 'kotak';
  readonly native = ['1m', '3m', '5m', '10m', '15m', '30m', '1h', '1d'] as const;
  private readonly bucket: TokenBucket;

  constructor(
    private readonly ctx: ConnectContext,
    private readonly base: () => string,
    private readonly consumerKey: string,
    private readonly onAuth: (why: string) => void,
  ) {
    this.bucket = new TokenBucket(ctx.cfg.rps, ctx.cfg.burst, ctx.now);
  }

  maxDays(base: string): number {
    return IVAL[base]?.maxDays ?? 30;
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

  async fetch(rec: InstrumentRecord, base: string, from: number, to: number): Promise<{ rows: CandleRow[]; dropped: number }> {
    const iv = IVAL[base];
    if (!iv) throw new BrokerError(`unsupported interval ${base}`, 'bad_request');
    const seg = SEG_NAME[rec.exchangeType];
    if (!seg) throw new BrokerError('Kotak candles are available for NSE / BSE shares and NSE / BSE / MCX futures and options only.', 'bad_request');
    const q = new URLSearchParams({ neosymbol: `${seg}|${rec.token}`, interval: iv.code, fromdate: ymd(from), todate: ymd(to) });
    const j = await callJson(this.ctx.fetchImpl, `${this.base()}/market-data/1.0/historical/details?${q.toString()}`, {
      headers: { Authorization: this.consumerKey },
      timeoutMs: this.ctx.cfg.timing.restTimeoutMs,
      what: 'Kotak candles',
    });
    const list = candleList(j);
    if (!list) throw new BrokerError(`Kotak candles: ${safeText(detailOf(j) || 'unrecognised response', 120)}`, 'bad_request');
    const rows = list.map(candleRow).filter((r): r is unknown[] => r !== null);
    const res = convertRows(rows);
    const dropped = res.dropped + (list.length - rows.length);
    // candles came back but none could be read: say so, instead of returning an empty chart that looks like "no data"
    if (list.length > 0 && res.rows.length === 0) throw new BrokerError('Kotak returned candles in a layout HD Chart could not read.', 'bad_request');
    checkCandleTimes(res.rows, base, from, to, 'Kotak');
    return { rows: res.rows, dropped };
  }
}

// ------------------------------------------------------------------------------------------------ login + link

/** first positive number stored under a price-like key, searched a few levels deep (the quote layout is not in the SDK) */
export function findLtp(j: unknown, depth = 0): number | undefined {
  if (depth > 4 || j === null || j === undefined) return undefined;
  if (Array.isArray(j)) {
    for (const x of j.slice(0, 3)) {
      const v = findLtp(x, depth + 1);
      if (v !== undefined) return v;
    }
    return undefined;
  }
  if (typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (/^(ltp|last_?traded_?price|last_?price)$/i.test(k)) {
      const v = Number(o[k]);
      if (Number.isFinite(v) && v > 0) return v;
    }
  }
  for (const k of ['data', 'message', 'quote', 'quotes', 'result']) {
    const v = findLtp(o[k], depth + 1);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** the first row list inside a Kotak answer (a bare list, or under data / message / quotes / result) */
function quoteRows(j: unknown, depth = 0): Record<string, unknown>[] {
  if (Array.isArray(j)) return j.filter(isObj);
  if (!isObj(j) || depth > 2) return [];
  for (const k of ['data', 'message', 'quotes', 'result']) {
    const r = quoteRows(j[k], depth + 1);
    if (r.length) return r;
  }
  return [];
}

/** a number stored under any of these names, ignoring case, underscores and dashes ("open_int", "OpenInterest", "openInt" all match "openint") */
function looseNumber(o: Record<string, unknown>, names: readonly string[]): number | undefined {
  const want = new Set(names);
  for (const k of Object.keys(o)) {
    if (want.has(k.toLowerCase().replace(/[_\- ]/g, ''))) {
      const v = numberish(o[k]);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

/**
 * Parse Kotak Neo's `market-data/1.0/watchlist/option-chain` response (`data.call[]`, `data.put[]`, `data.fut[]`).
 * Each entry carries `inst.neoSymbol` ("nse_fo|38271"), `quote: { ltp, pc, vol }`, and `oi: { cur, prev, chg }` (real full-day OI!).
 */
function parseKotakOptionChain(j: unknown, wanted: Map<string, string>): Map<string, OiLeg> {
  const out = new Map<string, OiLeg>();
  const d = (isObj(j) && isObj(j.data) ? j.data : isObj(j) ? j : undefined) as Record<string, unknown> | undefined;
  if (!d) return out;
  const lists = [d.call, d.put, d.fut];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!isObj(raw)) continue;
      const inst = isObj(raw.inst) ? raw.inst : raw;
      const neoSym = typeof inst.neoSymbol === 'string' ? inst.neoSymbol : typeof inst.neo_symbol === 'string' ? inst.neo_symbol : '';
      const token = (neoSym.includes('|') ? neoSym.split('|')[1] : '') || String(inst.exchange_token ?? inst.exchangeToken ?? inst.instrument_token ?? inst.token ?? '');
      const id = wanted.get(token);
      if (!id) continue;
      const oiObj = isObj(raw.oi) ? raw.oi : isObj(raw.openInterest) ? raw.openInterest : isObj(raw.open_interest) ? raw.open_interest : undefined;
      const oi = oiObj ? looseNumber(oiObj, ['cur', 'current', 'oi']) : looseNumber(raw, ['oi', 'openint', 'openinterest']);
      let prev = oiObj ? looseNumber(oiObj, ['prev', 'previous', 'prevoi']) : looseNumber(raw, ['prevoi', 'prevopenint', 'prevopeninterest', 'previousoi']);
      const chg = oiObj ? looseNumber(oiObj, ['chg', 'change', 'oichg', 'oichange']) : looseNumber(raw, ['oichange', 'oichg', 'changeoi']);
      if (prev === undefined && oi !== undefined && chg !== undefined && oi - chg >= 0) prev = oi - chg;
      const q = isObj(raw.quote) ? raw.quote : raw;
      const leg = legOf({
        oi,
        prev,
        ltp: firstNumber(q, ['ltp']),
        pc: firstNumber(q, ['pc', 'prevClose', 'close']) ?? firstNumber(isObj(q.ohlc) ? q.ohlc : undefined, ['close']),
        vol: firstNumber(q, ['vol', 'volume', 'last_volume']),
      });
      if (leg) out.set(id, leg);
    }
  }
  return out;
}

/**
 * Open interest for Kotak Neo:
 * - When `useOptionChain` is enabled (live Kotak), tries `GET /market-data/1.0/watchlist/option-chain` FIRST:
 *   1 single request returns ALL strikes with real full-day `oi.cur` AND `oi.prev` (previous close) in < 1 s.
 * - Falls back seamlessly to batched `GET /script-details/1.0/quotes/neosymbol/.../all` (40 tokens/call).
 */
export function kotakOiSource(
  get: (path: string, what: string) => Promise<unknown>,
  take: () => Promise<void>,
  useOptionChain = false,
): OiSource {
  const BATCH = 40;
  const chainCooldownBySeg = new Map<string, number>();
  return {
    maxContracts: 161,
    async read(req) {
      const out = new Map<string, OiLeg>();
      const wanted = new Map<string, string>();
      const keys: string[] = [];
      let segOpt: 'nse_fo' | 'bse_fo' | 'mcx_fo' = 'nse_fo';
      for (const r of req.recs) {
        const seg = SEG_NAME[r.exchangeType];
        if (!seg) continue;
        if (seg === 'bse_fo') segOpt = 'bse_fo';
        else if (seg === 'mcx_fo') segOpt = 'mcx_fo';
        keys.push(`${seg}|${r.token}`);
        wanted.set(r.token, r.id);
      }
      if (keys.length === 0) return out;
      if (useOptionChain && req.underlying && req.expiry && Date.now() >= (chainCooldownBySeg.get(segOpt) ?? 0)) {
        try {
          await take();
          const qs = new URLSearchParams({ exchange: segOpt, underlying: req.underlying, expiry: req.expiry, instrument_type: 'option', count: '40' });
          const j = await get(`/market-data/1.0/watchlist/option-chain?${qs.toString()}`, 'Kotak option chain OI');
          const parsed = parseKotakOptionChain(j, wanted);
          if (parsed.size > 0) return parsed;
          chainCooldownBySeg.set(segOpt, Date.now() + 5 * 60_000);
        } catch (e) {
          if (e instanceof BrokerError && e.kind === 'auth') throw e;
          // Endpoint unavailable on this segment/host: avoid hammering it on every poll without affecting other segments
          if (e instanceof BrokerError && (e.kind === 'bad_request' || e.status === 404)) chainCooldownBySeg.set(segOpt, Date.now() + 5 * 60_000);
        }
      }
      for (const part of chunk(keys, BATCH)) {
        try {
          await take();
          const j = await get(`/script-details/1.0/quotes/neosymbol/${part.map((k) => encodeURIComponent(k).replace(/%7C/gi, '|')).join(',')}/all`, 'Kotak open interest');
          for (const q of quoteRows(j)) {
            const token = String(q.exchange_token ?? q.exchangeToken ?? q.instrument_token ?? '');
            const id = wanted.get(token);
            if (!id) continue;
            const oiObj = isObj(q.openInterest) ? q.openInterest : isObj(q.open_interest) ? q.open_interest : undefined;
            const oi = looseNumber(q, ['oi', 'openint', 'openinterest']) ?? (oiObj ? looseNumber(oiObj, ['current', 'oi']) : undefined);
            let prev = looseNumber(q, ['prevoi', 'prevopenint', 'prevopeninterest', 'previousoi', 'previousopenint', 'previousopeninterest']) ?? (oiObj ? looseNumber(oiObj, ['previous', 'prev', 'prevoi']) : undefined);
            const chg = looseNumber(q, ['oichange', 'oichg', 'changeoi', 'changeinoi', 'openintchange', 'openinterestchange', 'dayoichange']) ?? (oiObj ? looseNumber(oiObj, ['change', 'chg']) : undefined);
            if (prev === undefined && oi !== undefined && chg !== undefined && oi - chg >= 0) prev = oi - chg;
            const leg = legOf({
              oi,
              prev,
              ltp: firstNumber(q, ['ltp']),
              pc: firstNumber(isObj(q.ohlc) ? q.ohlc : undefined, ['close']),
              vol: firstNumber(q, ['last_volume', 'volume']),
            });
            if (leg) out.set(id, leg);
          }
        } catch (e) {
          if (out.size === 0 || (e instanceof BrokerError && e.kind === 'auth')) throw e;
          break;
        }
      }
      return out;
    },
  };
}

/** "9876543210" / "919876543210" / "+919876543210" → "+919876543210" */
export function normaliseMobile(m: string): string {
  const d = m.replace(/[\s()-]/g, '');
  if (/^\+91\d{10}$/.test(d)) return d;
  if (/^91\d{10}$/.test(d)) return `+${d}`;
  return `+91${d.replace(/^\+/, '')}`;
}

const hostOf = (u: string): string | undefined => {
  try {
    return new URL(u).hostname;
  } catch {
    return undefined;
  }
};

/** Kotak-controlled hosts only (or the hosts the operator configured, which is how tests point at a local server). */
function trustedHost(host: string, ctx: ConnectContext): boolean {
  const c = ctx.cfg.brokers.kotak;
  return host.endsWith('.kotaksecurities.com') || host.endsWith('.kotaksecurities.online') || [c.sessionBase, c.configUrl, c.feedUrl].some((u) => hostOf(u) === host);
}

const TOTP_HINT = ' Authenticator codes last about 30 seconds — enter a fresh one.';

/** https/http → wss/ws, and only for a host the caller trusts; anything else is undefined (never a guessed address). Exported for tests. */
export function toFeedWs(u: string, trusted: (host: string) => boolean): string | undefined {
  try {
    const x = new URL(u);
    const proto = x.protocol === 'https:' ? 'wss:' : x.protocol === 'http:' ? 'ws:' : x.protocol;
    if ((proto !== 'wss:' && proto !== 'ws:') || !trusted(x.hostname)) return undefined;
    x.protocol = proto;
    return x.toString();
  } catch {
    return undefined;
  }
}

function loginError(j: unknown, what: string): BrokerError {
  const d = safeText(detailOf(j) || ((j as { stat?: unknown } | null)?.stat as string | undefined) || '', 160);
  const lower = d.toLowerCase();
  const hint = lower.includes('totp') || lower.includes('otp') ? TOTP_HINT : '';
  return new BrokerError(`Kotak refused the ${what}${d ? `: ${d}` : ''}.${hint}`, 'auth');
}

/** Kotak said "no" with a 4xx: keep its explanation, mark it as a login problem, and add the authenticator hint when it applies. */
function refused(e: unknown): unknown {
  if (e instanceof BrokerError && e.kind === 'bad_request') return new BrokerError(`${e.message}${/totp|otp/i.test(e.message) ? TOTP_HINT : ''}`, 'auth', e.status);
  return e;
}

export const kotakBroker: BrokerDef = {
  info: KOTAK_INFO,

  async connect(fields, ctx): Promise<BrokerLink> {
    const cfg = ctx.cfg.brokers.kotak;
    const consumerKey = fields.consumerKey;
    registerSecret(consumerKey);
    registerSecret(fields.mpin);
    const timeoutMs = ctx.cfg.timing.restTimeoutMs;
    const neoFinKey = 'neotradeapi';

    // 1) mobile + UCC + authenticator code → view token + session id
    const j1 = await callJson(ctx.fetchImpl, `${cfg.sessionBase}/login/1.0/tradeApiLogin`, {
      method: 'POST',
      headers: { Authorization: consumerKey, 'neo-fin-key': neoFinKey },
      json: { mobileNumber: normaliseMobile(fields.mobile), ucc: fields.ucc, totp: fields.totp },
      timeoutMs,
      what: 'Kotak login',
    }).catch((e: unknown) => {
      // a 4xx here is Kotak saying "no" to the details; other errors (network, 5xx) keep their kind
      throw refused(e);
    });
    const d1 = (j1 as { data?: { token?: unknown; sid?: unknown; ucc?: unknown } } | null)?.data;
    if (!d1 || typeof d1.token !== 'string' || typeof d1.sid !== 'string') throw loginError(j1, 'login');
    registerSecret(d1.token);
    registerSecret(d1.sid);

    // 2) MPIN → trade token, data centre, base URL
    const j2 = await callJson(ctx.fetchImpl, `${cfg.sessionBase}/login/1.0/tradeApiValidate`, {
      method: 'POST',
      headers: { Authorization: consumerKey, sid: d1.sid, Auth: d1.token, 'neo-fin-key': neoFinKey },
      json: { mpin: fields.mpin },
      timeoutMs,
      what: 'Kotak MPIN check',
    }).catch((e: unknown) => {
      // a 4xx here is Kotak saying "no" to the details; other errors (network, 5xx) keep their kind
      throw refused(e);
    });
    const d2 = (j2 as { data?: Record<string, unknown> } | null)?.data;
    if (!d2 || typeof d2.token !== 'string' || typeof d2.sid !== 'string') throw loginError(j2, 'MPIN');
    registerSecret(d2.token);
    registerSecret(d2.sid);
    const ucc = typeof d2.ucc === 'string' && d2.ucc ? d2.ucc : typeof d1.ucc === 'string' && d1.ucc ? d1.ucc : fields.ucc;

    // REST base for data calls: the one Kotak assigned to this account, if it is a Kotak host
    let base = cfg.sessionBase;
    if (typeof d2.baseUrl === 'string') {
      try {
        const u = new URL(d2.baseUrl);
        if ((u.protocol === 'https:' || u.protocol === 'http:') && trustedHost(u.hostname, ctx)) base = u.origin;
      } catch {
        /* keep the default */
      }
    }

    // 3) live-feed address (config service → login reply → default) while the instrument list loads
    const feedAddress = async (): Promise<string> => {
      const toWs = (u: string): string | undefined => toFeedWs(u, (h) => trustedHost(h, ctx));
      const dc = typeof d2.dataCenter === 'string' ? d2.dataCenter : '';
      if (dc) {
        try {
          const q = new URLSearchParams({ appVersion: '3.0.13', platform: 'api', environment: 'prod' });
          const j = await callJson(ctx.fetchImpl, `${cfg.configUrl}${cfg.configUrl.includes('?') ? '&' : '?'}${q.toString()}`, { timeoutMs: 5000, what: 'Kotak config' });
          const configs = ((j as { data?: { configs?: Record<string, unknown> } } | null)?.data?.configs ?? {}) as Record<string, unknown>;
          const src = configs[`${dc}_broadcast_source`];
          if (typeof src === 'string' && src) {
            const ep = configs[`${dc}_${src}_broadcast_endpoint`];
            const ok = typeof ep === 'string' ? toWs(ep) : undefined;
            if (ok) return ok;
          }
        } catch (e) {
          ctx.log.warn('Kotak config service unavailable — using the login reply', { err: safeText(e, 80) });
        }
      }
      return (typeof d2.feedUrl === 'string' ? toWs(d2.feedUrl) : undefined) ?? cfg.feedUrl;
    };
    const [feedUrl, master] = await Promise.all([feedAddress(), ctx.masters.get('kotak:master', 12 * 3_600_000, () => loadMaster(ctx, base, consumerKey))]);

    let link: BrokerLink;
    const candles = new KotakCandles(ctx, () => base, consumerKey, (why) => link.onInvalid?.(why));
    const quoteBucket = new TokenBucket(ctx.cfg.rps, ctx.cfg.burst, ctx.now);
    // Separate buckets so OI and stream sanity checks never stall live order LTP lookups or /api/in/quote
    const oiBucket = new TokenBucket(3, 4, ctx.now);
    const guardBucket = new TokenBucket(ctx.cfg.rps, ctx.cfg.burst, ctx.now);
    const checkedFoEx = new Set<number>();
    const fetchLtp = async (rec: InstrumentRecord, bucket: TokenBucket): Promise<number> => {
      const seg = SEG_NAME[rec.exchangeType];
      if (!seg) throw new BrokerError('Kotak quotes are available for NSE / BSE shares and NSE / BSE / MCX futures and options only.', 'bad_request');
      await bucket.take();
      const sym = encodeURIComponent(`${seg}|${rec.token}`).replace(/%7C/gi, '|');
      const j = await callJson(ctx.fetchImpl, `${base}/script-details/1.0/quotes/neosymbol/${sym}/all`, { headers: { Authorization: consumerKey }, timeoutMs, what: 'Kotak price' });
      const v = findLtp(j);
      if (v === undefined) throw new BrokerError(`Kotak price: ${safeText(detailOf(j) || 'unrecognised response', 120)}`, 'bad_request');
      return v;
    };
    const isFoEx = (ex: number): boolean => ex === 2 || ex === 4 || ex === 5;
    link = {
      broker: 'kotak',
      label: `Kotak Neo · ${ucc}`,
      expiresAt: next0600Ist(ctx.now()),
      master,
      candles,
      trade: kotakTrade({ base, consumerKey, token: d2.token, sid: d2.sid }),
      oi: kotakOiSource(
        (path, what) => callJson(ctx.fetchImpl, `${base}${path}`, { headers: { Authorization: consumerKey }, timeoutMs, what }),
        () => oiBucket.take(),
        true,
      ),
      feedNote: KOTAK_INFO.feedNote,
      ltp: (rec) => fetchLtp(rec, quoteBucket),
      makeUpstream: (events) =>
        new KotakStream({
          cfg: ctx.cfg,
          log: ctx.log,
          now: ctx.now,
          feedUrl: () => feedUrl,
          user: ucc,
          auth: d2.sid as string,
          // Cash stocks stay guarded against a wrong scale factor. F&O contracts pass every tick straight through with zero hold/drop,
          // checking only the first contract per F&O exchange in the background (so opening a chain never floods REST or stalls orders).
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
        quoteBucket.close();
        oiBucket.close();
        guardBucket.close();
      },
    };
    return link;
  },
};

// kept for adapters that want to pre-compute a code from a secret server-side (API clients; the browser never sends a secret)
export { makeTotp, isIndexToken };
