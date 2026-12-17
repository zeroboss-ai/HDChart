// The straddle price through the day: the at-the-money call's price plus the put's, bar by bar. Pure functions — the candles come in as arguments.
//
// It is a line of the two legs' CLOSING prices added together (not a true OHLC candle: a bar's high of the call and of the put need not happen at
// the same moment, so their sum has no honest high or low). A bar needs both legs to have traded; bars where one leg is missing are left out.

import type { ChainRow } from '../../shared/protocol';
import type { Candle } from '../types';

export interface SeriesPoint {
  /** bar open time, UNIX seconds */
  t: number;
  v: number;
}

const IST_OFFSET = 19_800;
const dayOf = (t: number): number => Math.floor((t + IST_OFFSET) / 86_400);

/** call close + put close for every bar both legs have, oldest first */
export function straddleSeries(ce: readonly Candle[], pe: readonly Candle[]): SeriesPoint[] {
  const put = new Map<number, number>();
  for (const c of pe) if (Number.isFinite(c.c) && c.c > 0) put.set(c.t, c.c);
  const out: SeriesPoint[] = [];
  for (const c of ce) {
    const p = put.get(c.t);
    if (p !== undefined && Number.isFinite(c.c) && c.c > 0) out.push({ t: c.t, v: round2(c.c + p) });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** only the most recent trading day (Indian time) — "through the day" */
export function lastSession(points: readonly SeriesPoint[]): SeriesPoint[] {
  if (points.length === 0) return [];
  const d = dayOf(points[points.length - 1].t);
  return points.filter((p) => dayOf(p.t) === d);
}

/** put the live price (call + put now) into the bar that is open: it replaces that bar's value, or adds the bar if it has just begun */
export function withLive(points: readonly SeriesPoint[], live: number | undefined, nowSec: number, barSec: number): SeriesPoint[] {
  if (live === undefined || !Number.isFinite(live) || live <= 0 || barSec <= 0) return [...points];
  const bar = Math.floor(nowSec / barSec) * barSec;
  const last = points[points.length - 1];
  if (!last) return [{ t: bar, v: round2(live) }];
  if (bar < last.t) return [...points];
  if (bar === last.t) return [...points.slice(0, -1), { t: bar, v: round2(live) }];
  if (dayOf(bar) !== dayOf(last.t)) return [{ t: bar, v: round2(live) }]; // a new session: the line starts over
  return [...points, { t: bar, v: round2(live) }];
}

export interface SeriesStats {
  open: number;
  last: number;
  change: number;
  changePct: number;
  high: number;
  low: number;
}

export function seriesStats(points: readonly SeriesPoint[]): SeriesStats | null {
  if (points.length === 0) return null;
  let high = -Infinity;
  let low = Infinity;
  for (const p of points) {
    if (p.v > high) high = p.v;
    if (p.v < low) low = p.v;
  }
  const open = points[0].v;
  const last = points[points.length - 1].v;
  return { open, last, change: round2(last - open), changePct: open > 0 ? round2(((last - open) / open) * 100) : 0, high, low };
}

/** the price of the straddle at the money right now: the call's price plus the put's, undefined while either is not known */
export function atmStraddlePrice(rows: readonly ChainRow[], atm: number, price: (sym: string) => number | undefined): number | undefined {
  const r = rows[atm];
  if (!r?.ce || !r.pe) return undefined;
  const c = price(r.ce.id);
  const p = price(r.pe.id);
  if (c === undefined || p === undefined || !(c > 0) || !(p > 0)) return undefined;
  return round2(c + p);
}

/** how far the market expects the price to move by expiry — roughly the straddle's price, as points and as a share of the price */
export function expectedMove(straddle: number | undefined, spot: number | undefined): { pts: number; pct: number } | undefined {
  if (straddle === undefined || spot === undefined || !(straddle > 0) || !(spot > 0)) return undefined;
  return { pts: round2(straddle), pct: round2((straddle / spot) * 100) };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
