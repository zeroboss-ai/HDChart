// Open interest in the app: pure helpers for the option chain's OI columns, the OI chart and the summary strip (no network, no DOM —
// unit-tested in oi.test.ts). The numbers come from the hub (GET /api/in/fno/oi, see shared/protocol.ts) in SHARES; the screen can show
// them in lots as well.

import type { FnoOi, OiLeg, OiRow } from '../../shared/protocol';

export type Unit = 'qty' | 'lots';

/** the change in open interest since the previous close, when the broker sent the previous close's figure */
export function oiChange(leg: OiLeg | undefined): number | undefined {
  if (!leg || leg.prev === undefined || !Number.isFinite(leg.prev)) return undefined;
  return leg.oi - leg.prev;
}

/** the leg's number in the chosen unit (shares, or lots of `lot` shares) */
export function inUnit(n: number, unit: Unit, lot: number | undefined): number {
  return unit === 'lots' && lot && lot > 0 ? n / lot : n;
}

/**
 * "12.40 L", "1.25 Cr", "8.3 K", "950" — the way Indian screens write big numbers (lakh = 1,00,000; crore = 1,00,00,000).
 * A signed variant ("+1.20 L") is for changes. Zero is "0". Not a number → "—".
 */
export function fmtOi(n: number | undefined, signed = false): string {
  if (n === undefined || !Number.isFinite(n)) return '—';
  const sign = n < 0 ? '−' : signed && n > 0 ? '+' : '';
  const a = Math.abs(n);
  let body: string;
  if (a >= 1e7) body = `${trim(a / 1e7, a >= 1e8 ? 1 : 2)} Cr`;
  else if (a >= 1e5) body = `${trim(a / 1e5, a >= 1e6 ? 1 : 2)} L`;
  else if (a >= 1e3) body = `${trim(a / 1e3, a >= 1e4 ? 1 : 2)} K`;
  else body = String(Math.round(a * 10) / 10);
  return a === 0 ? '0' : sign + body;
}

const trim = (x: number, digits: number): string => String(Number(x.toFixed(digits)));

/** Put/call ratio by open interest: all puts ÷ all calls. Undefined with no calls (a ratio of nothing). */
export function pcr(rows: readonly OiRow[]): number | undefined {
  let c = 0;
  let p = 0;
  for (const r of rows) {
    c += r.ce?.oi ?? 0;
    p += r.pe?.oi ?? 0;
  }
  return c > 0 ? p / c : undefined;
}

export function totals(rows: readonly OiRow[]): { ce: number; pe: number; ceChg?: number; peChg?: number } {
  let ce = 0;
  let pe = 0;
  let ceChg = 0;
  let peChg = 0;
  let ceHas = false;
  let peHas = false;
  for (const r of rows) {
    ce += r.ce?.oi ?? 0;
    pe += r.pe?.oi ?? 0;
    const a = oiChange(r.ce);
    const b = oiChange(r.pe);
    if (a !== undefined) {
      ceChg += a;
      ceHas = true;
    }
    if (b !== undefined) {
      peChg += b;
      peHas = true;
    }
  }
  return { ce, pe, ...(ceHas ? { ceChg } : {}), ...(peHas ? { peChg } : {}) };
}

/**
 * Max pain: the expiry price at which option buyers, taken together, would lose the most (and sellers pay out the least).
 * For every listed strike K as a possible settlement price: calls pay out max(0, K − S) per share at strike S, puts max(0, S − K).
 * Ties go to the lower strike. Undefined with no open interest at all.
 */
export function maxPain(rows: readonly OiRow[]): number | undefined {
  const live = rows.filter((r) => (r.ce?.oi ?? 0) > 0 || (r.pe?.oi ?? 0) > 0);
  if (live.length === 0) return undefined;
  let best: number | undefined;
  let bestPay = Infinity;
  for (const k of rows.map((r) => r.strike)) {
    let pay = 0;
    for (const r of live) {
      if (k > r.strike) pay += (r.ce?.oi ?? 0) * (k - r.strike);
      if (k < r.strike) pay += (r.pe?.oi ?? 0) * (r.strike - k);
    }
    if (pay < bestPay) {
      bestPay = pay;
      best = k;
    }
  }
  return best;
}

/** the strike with the most open interest on one side (the usual "resistance" for calls and "support" for puts); undefined when none has any */
export function peakStrike(rows: readonly OiRow[], side: 'ce' | 'pe', by: 'oi' | 'change' = 'oi'): number | undefined {
  let best: number | undefined;
  let top = 0;
  for (const r of rows) {
    const v = by === 'oi' ? (r[side]?.oi ?? 0) : (oiChange(r[side]) ?? 0);
    if (v > top) {
      top = v;
      best = r.strike;
    }
  }
  return best;
}

export type Buildup = 'long-buildup' | 'short-buildup' | 'long-unwinding' | 'short-covering';

/**
 * What a price move together with an open-interest move says — the four standard readings:
 * price up + OI up = long buildup, price down + OI up = short buildup, price down + OI down = long unwinding, price up + OI down = short covering.
 * Undefined when either is missing or flat.
 */
export function buildup(priceChange: number | undefined, oiDelta: number | undefined): Buildup | undefined {
  if (priceChange === undefined || oiDelta === undefined || !Number.isFinite(priceChange) || !Number.isFinite(oiDelta)) return undefined;
  if (priceChange === 0 || oiDelta === 0) return undefined;
  if (oiDelta > 0) return priceChange > 0 ? 'long-buildup' : 'short-buildup';
  return priceChange < 0 ? 'long-unwinding' : 'short-covering';
}

export const BUILDUP_TEXT: Record<Buildup, string> = {
  'long-buildup': 'Long buildup',
  'short-buildup': 'Short buildup',
  'long-unwinding': 'Long unwinding',
  'short-covering': 'Short covering',
};

/** true for the two readings that are bullish for the price (long buildup, short covering) */
export const buildupBullish = (b: Buildup): boolean => b === 'long-buildup' || b === 'short-covering';

/**
 * The rows to draw in a chart: `n` strikes on each side of the row nearest `price` (all rows when `n` is 0 or there is no price).
 * Rows without any open interest at either end are kept (they are real strikes with nothing open).
 */
export function windowAround(rows: readonly OiRow[], price: number | undefined, n: number): OiRow[] {
  if (!n || n < 0 || rows.length === 0 || price === undefined || !Number.isFinite(price) || price <= 0) return [...rows];
  let at = 0;
  let d = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const x = Math.abs(rows[i].strike - price);
    if (x < d) {
      d = x;
      at = i;
    }
  }
  return rows.slice(Math.max(0, at - n), Math.min(rows.length, at + n + 1));
}

/** the strike in `rows` closest to `price` (the middle row when there is no price); undefined when empty */
export function nearestStrike(rows: readonly OiRow[], price: number | undefined): number | undefined {
  if (rows.length === 0) return undefined;
  if (price === undefined || !Number.isFinite(price) || price <= 0) return rows[Math.floor(rows.length / 2)].strike;
  let best = rows[0].strike;
  let d = Math.abs(best - price);
  for (let i = 1; i < rows.length; i++) {
    const x = Math.abs(rows[i].strike - price);
    if (x < d) {
      d = x;
      best = rows[i].strike;
    }
  }
  return best;
}

/** keep only rows within [minStrike, maxStrike] (either bound optional) */
export function filterStrikeRange(rows: readonly OiRow[], minStrike: number | null, maxStrike: number | null): OiRow[] {
  if (minStrike === null && maxStrike === null) return [...rows];
  return rows.filter((r) => (minStrike === null || r.strike >= minStrike) && (maxStrike === null || r.strike <= maxStrike));
}

/** whole IST days remaining until an expiry date string "YYYY-MM-DD" (0 on expiry day) */
export function daysToExpiry(expiry: string, nowMs = Date.now()): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiry);
  if (!m) return undefined;
  const expDay = Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
  const istToday = Math.floor((nowMs + 5.5 * 3_600_000) / 86_400_000);
  return Math.max(0, expDay - istToday);
}

/** the largest value a bar will show in a set of rows, for scaling (never 0, so a flat chart does not divide by it) */
export function barMax(rows: readonly OiRow[], by: 'oi' | 'change'): number {
  let m = 0;
  for (const r of rows) {
    for (const leg of [r.ce, r.pe]) {
      const v = by === 'oi' ? (leg?.oi ?? 0) : Math.abs(oiChange(leg) ?? 0);
      if (v > m) m = v;
    }
  }
  return m || 1;
}

/** a bar's length as a share of the largest one, 0–1 (with a hairline for anything above zero so a small but real value is still visible) */
export function barShare(value: number, max: number): number {
  if (!Number.isFinite(value) || value === 0 || max <= 0) return 0;
  return Math.min(1, Math.max(0.01, Math.abs(value) / max));
}

/** the same data keyed by strike, for the chain table to look up each row */
export function byStrike(oi: FnoOi | null | undefined): Map<number, OiRow> {
  const m = new Map<number, OiRow>();
  for (const r of oi?.rows ?? []) m.set(r.strike, r);
  return m;
}

/** "12 Dec, 3:45 pm" style short clock time for "updated …" notes */
export function clockLabel(ms: number): string {
  const d = new Date(ms + 5.5 * 3_600_000); // IST, whatever the browser's zone
  const h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  const s = String(d.getUTCSeconds()).padStart(2, '0');
  return `${String(h % 12 || 12)}:${m}:${s} ${h < 12 ? 'am' : 'pm'}`;
}

/** "nice" tick values from 0 to at least `max` (about 4 steps) */
export function niceTicks(max: number): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.999; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

