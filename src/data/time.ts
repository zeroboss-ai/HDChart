// Bar bucketing and market-session maths. THE place that decides which bar a timestamp belongs to.
// It must agree with how the data sources align their candles:
//  - crypto / sim: UTC-aligned (4h = 00,04,08…; 1d = 00:00 UTC; 1w = Monday 00:00 UTC) — Binance convention
//  - NSE/BSE: intraday bars are aligned to the 09:15 IST session open and never span two days
//    (1h = 09:15,10:15,…,15:15 [last bar is only 15 min]; 4h = 09:15 and 13:15), 1d = IST midnight,
//    1w = Monday 00:00 IST. (Matches server/angel/aggregate.ts per docs/specs/server.md.)
// India has no DST, so IST is a fixed +05:30 offset.
//  - US / world exchanges (shared/markets.ts): the same rules in the exchange's OWN time zone, daylight saving included —
//    intraday bars start at the exchange's open (US 1h = 09:30,10:30,…), 1d = the exchange's local midnight, 1w = Monday 00:00 local.
//    (Matches server/angel/aggregate.ts' zone-aware bucketing.)

import { WORLD_SESSIONS, isWorldSession, zoneParts, zonedDayStart, zonedWeekStart } from '../../shared/markets';
import type { Interval, MarketSession, SymbolInfo } from '../types';
import { INTERVAL_SECONDS } from '../types';

export const IST_OFFSET = 19800;
const DAY = 86400;
const WEEK = 604800;
/** 1970-01-05 00:00 UTC is a Monday (the epoch itself is a Thursday) */
const MONDAY_ANCHOR = 4 * DAY;
/** ticks this long after the official close are folded into the last bar (closing auction prints) */
const CLOSE_GRACE = 5 * 60;

interface SessionDef {
  open: number; // seconds after local midnight (IST, or the exchange's own zone when `tz` is set)
  close: number;
  /** IANA time zone of a US/world exchange; absent = India (fixed IST) */
  tz?: string;
}
const SESSIONS: Partial<Record<MarketSession, SessionDef>> = {
  nse: { open: 9 * 3600 + 15 * 60, close: 15 * 3600 + 30 * 60 },
  bse: { open: 9 * 3600 + 15 * 60, close: 15 * 3600 + 30 * 60 },
  // UNVERIFIED: MCX commodity hours differ by product (to 23:30 or 23:55); v1 targets NSE/BSE.
  mcx: { open: 9 * 3600, close: 23 * 3600 + 30 * 60 },
};
for (const [id, w] of Object.entries(WORLD_SESSIONS)) SESSIONS[id as MarketSession] = { open: w.open, close: w.close, tz: w.tz };

export function isExchangeSession(session: MarketSession): boolean {
  return SESSIONS[session] !== undefined;
}

/** is this one of the US / world exchange sessions (as opposed to India, crypto, forex, demo)? */
export function isWorldMarketSession(session: MarketSession): boolean {
  return isWorldSession(session);
}

export interface IstParts {
  /** UNIX seconds of the IST midnight that starts this local day */
  dayStart: number;
  /** seconds since IST midnight */
  offset: number;
  /** 0 = Sunday … 6 = Saturday (IST calendar) */
  dow: number;
}

export function istParts(tSec: number): IstParts {
  const x = tSec + IST_OFFSET;
  const dayIdx = Math.floor(x / DAY);
  return { dayStart: dayIdx * DAY - IST_OFFSET, offset: x - dayIdx * DAY, dow: (dayIdx + 4) % 7 };
}

function isWeekday(dow: number): boolean {
  return dow >= 1 && dow <= 5;
}

/** calendar parts of an instant in the session's own zone (IST for India, the exchange's zone for US/world) */
function partsIn(s: SessionDef, tSec: number): IstParts {
  if (!s.tz) return istParts(tSec);
  const p = zoneParts(s.tz, tSec);
  return { dayStart: p.dayStart, offset: p.offset, dow: p.dow };
}

/** Monday 00:00 (session's local time) of the week containing `tSec` */
function weekStartIn(s: SessionDef, tSec: number): number {
  if (s.tz) return zonedWeekStart(s.tz, tSec);
  const p = istParts(tSec);
  return p.dayStart - ((p.dow + 6) % 7) * DAY;
}

/**
 * Is this instant inside regular trading hours for the symbol (24/7 markets: always true)?
 * Exchange holidays are NOT modelled (no reliable free calendar) — on a holiday the feed simply
 * stays silent and the status badge says so.
 */
export function isTradingTime(session: MarketSession, tSec: number): boolean {
  const s = SESSIONS[session];
  if (!s) return true;
  const p = partsIn(s, tSec);
  return isWeekday(p.dow) && p.offset >= s.open && p.offset < s.close;
}

/** Like isTradingTime but also accepts the short closing-auction grace window. Used for tick intake. */
export function isTickAccepted(session: MarketSession, tSec: number): boolean {
  const s = SESSIONS[session];
  if (!s) return true;
  const p = partsIn(s, tSec);
  return isWeekday(p.dow) && p.offset >= s.open && p.offset < s.close + CLOSE_GRACE;
}

/**
 * Open time (UNIX s) of the bar containing `tSec`, or null if the instant is outside the session
 * (pre-open, after close, weekend) for exchange-traded symbols.
 */
export function barOpen(session: MarketSession, interval: Interval, tSec: number): number | null {
  const step = INTERVAL_SECONDS[interval];
  const s = SESSIONS[session];
  if (!s) {
    // 24/7 markets, UTC aligned
    if (interval === '1w') return Math.floor((tSec - MONDAY_ANCHOR) / WEEK) * WEEK + MONDAY_ANCHOR;
    return Math.floor(tSec / step) * step;
  }
  const p = partsIn(s, tSec);
  if (!isWeekday(p.dow)) return null;
  if (interval === '1d') return p.dayStart;
  if (interval === '1w') return weekStartIn(s, tSec);
  if (p.offset < s.open || p.offset >= s.close + CLOSE_GRACE) return null;
  const sessionLen = s.close - s.open;
  const lastIdx = Math.ceil(sessionLen / step) - 1;
  const idx = Math.min(Math.floor((p.offset - s.open) / step), lastIdx);
  return p.dayStart + s.open + idx * step;
}

/** End time (UNIX s) of a bar that opened at `open` (the last bar of a session is shorter). */
export function barEnd(session: MarketSession, interval: Interval, open: number): number {
  const step = INTERVAL_SECONDS[interval];
  const s = SESSIONS[session];
  if (!s) return interval === '1w' ? open + WEEK : open + step;
  if (s.tz) {
    // a local day or week is not always 24 h / 7 × 24 h where daylight saving applies
    const p = zoneParts(s.tz, open);
    if (interval === '1d') return zonedDayStart(s.tz, p.day + 1);
    if (interval === '1w') return zonedDayStart(s.tz, p.day + 7);
    return Math.min(open + step, p.dayStart + s.close);
  }
  if (interval === '1d') return open + DAY;
  if (interval === '1w') return open + WEEK;
  const p = istParts(open);
  return Math.min(open + step, p.dayStart + s.close);
}

/** Approximate number of bars of `interval` in one calendar day — used to size history requests. */
export function barsPerDay(session: MarketSession, interval: Interval): number {
  const step = INTERVAL_SECONDS[interval];
  const s = SESSIONS[session];
  if (!s) return DAY / step;
  if (interval === '1d') return 1;
  if (interval === '1w') return 1 / 5;
  return (Math.ceil((s.close - s.open) / step) * 5) / 7; // per calendar day (5 trading days of 7)
}

/** Forex trades from Sunday ~22:00 UTC to Friday ~22:00 UTC (the free feed's own notion; mirrors server/brokers/yahoo.ts). */
export function isFxOpen(nowMs: number): boolean {
  const t = Math.floor(nowMs / 1000);
  const day = Math.floor(t / DAY);
  const dow = (day + 3) % 7; // 0 = Monday
  const h = (t - day * DAY) / 3600;
  if (dow === 5) return false;
  if (dow === 4) return h < 22;
  if (dow === 6) return h >= 22;
  return true;
}

export type MarketPhase = 'open' | 'closed' | 'always';
export function marketPhase(session: MarketSession, nowMs: number): MarketPhase {
  if (session === 'fx24x5') return isFxOpen(nowMs) ? 'always' : 'closed';
  if (!SESSIONS[session]) return 'always';
  return isTradingTime(session, nowMs / 1000) ? 'open' : 'closed';
}

export function sessionOfSymbol(sym: Pick<SymbolInfo, 'session'>): MarketSession {
  return sym.session;
}
