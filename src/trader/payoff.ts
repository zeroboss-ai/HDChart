// Profit and loss of option positions at EXPIRY, for the Trader page's payoff chart and the strategy review. Pure maths, no screen code.
//
// At expiry a call is worth max(0, price − strike) and a put max(0, strike − price), so the total is a chain of straight lines that bend only at
// the strikes. That makes the exact maximum, minimum and breakevens easy to find without sampling. It is the value AT EXPIRY only (no time value,
// no Greeks, no volatility): today's profit and loss, before expiry, is a smoother curve this does not draw.

import { parseContractId } from '../data/fno';

export interface PayoffLeg {
  right: 'CE' | 'PE';
  strike: number;
  /** units, negative = short */
  qty: number;
  /** premium per unit at which the position was opened */
  entry: number;
}

/** what one leg earns (or loses) at expiry if the underlying finishes at `spot` */
export function legPnl(leg: PayoffLeg, spot: number): number {
  const intrinsic = leg.right === 'CE' ? Math.max(0, spot - leg.strike) : Math.max(0, leg.strike - spot);
  return (intrinsic - leg.entry) * leg.qty + 0; // (+ 0 turns a "minus zero" into a plain zero)
}

export function totalPnl(legs: readonly PayoffLeg[], spot: number): number {
  let s = 0;
  for (const l of legs) s += legPnl(l, spot);
  return s;
}

export interface PayoffSummary {
  /** the best result at any price; null = unlimited */
  maxProfit: number | null;
  /** the worst result at any price (a negative number); null = unlimited */
  maxLoss: number | null;
  /** prices where the result crosses zero, low to high */
  breakevens: number[];
}

const EPS = 1e-7;

export function summarise(legs: readonly PayoffLeg[]): PayoffSummary {
  const live = legs.filter((l) => l.qty !== 0);
  if (live.length === 0) return { maxProfit: 0, maxLoss: 0, breakevens: [] };
  const strikes = [...new Set(live.map((l) => l.strike))].sort((a, b) => a - b);
  const xs = [0, ...strikes];
  const ys = xs.map((x) => totalPnl(live, x));
  // beyond the highest strike only the calls still change with the price: each long call adds one unit per unit of price, each short one takes one away
  const tail = live.filter((l) => l.right === 'CE').reduce((s, l) => s + l.qty, 0);
  if (Math.abs(tail) < EPS && ys.every((y) => Math.abs(y) < EPS)) return { maxProfit: 0, maxLoss: 0, breakevens: [] }; // legs that cancel out exactly

  let maxProfit: number | null = Math.max(...ys);
  let maxLoss: number | null = Math.min(...ys);
  if (tail > EPS) maxProfit = null;
  if (tail < -EPS) maxLoss = null;

  const be: number[] = [];
  const add = (x: number): void => {
    if (!be.some((b) => Math.abs(b - x) < 1e-6)) be.push(x);
  };
  for (let i = 0; i < xs.length; i++) {
    const y = ys[i];
    if (Math.abs(y) < EPS) add(xs[i]);
    if (i + 1 < xs.length) {
      const y2 = ys[i + 1];
      if ((y < -EPS && y2 > EPS) || (y > EPS && y2 < -EPS)) add(xs[i] + ((0 - y) * (xs[i + 1] - xs[i])) / (y2 - y));
    }
  }
  const last = ys[ys.length - 1];
  if (Math.abs(tail) > EPS && Math.abs(last) > EPS && Math.sign(last) !== Math.sign(tail)) add(xs[xs.length - 1] - last / tail);
  return { maxProfit, maxLoss, breakevens: be.filter((x) => x > 0).sort((a, b) => a - b) };
}

/** a sensible price range to draw: around the price and every strike and breakeven, with some room on both sides */
export function payoffRange(legs: readonly PayoffLeg[], spot: number | undefined, breakevens: readonly number[] = []): { lo: number; hi: number } {
  const pts = [...legs.map((l) => l.strike), ...breakevens];
  if (spot !== undefined && Number.isFinite(spot) && spot > 0) pts.push(spot);
  if (pts.length === 0) return { lo: 0, hi: 1 };
  let lo = Math.min(...pts);
  let hi = Math.max(...pts);
  const ref = spot && spot > 0 ? spot : (lo + hi) / 2;
  const pad = Math.max((hi - lo) * 0.3, ref * 0.04);
  lo = Math.max(0, lo - pad);
  hi = hi + pad;
  return { lo, hi };
}

/** the curve to draw: the result at each strike and at both ends of the range — the lines bend only there, so these points are the whole curve */
export function payoffPoints(legs: readonly PayoffLeg[], lo: number, hi: number): Array<{ x: number; y: number }> {
  const xs = new Set<number>([lo, hi]);
  for (const l of legs) if (l.strike > lo && l.strike < hi) xs.add(l.strike);
  return [...xs].sort((a, b) => a - b).map((x) => ({ x, y: totalPnl(legs, x) }));
}

/**
 * The open option positions of one underlying and expiry as payoff legs. `positions` are the paper positions (quantity in units, negative =
 * short, `avg` the average price). Shares, futures, other underlyings and other expiries are left out.
 */
export function legsFromPositions(positions: ReadonlyArray<{ sym: string; qty: number; avg: number }>, underlying: string, expiry: string): PayoffLeg[] {
  const out: PayoffLeg[] = [];
  for (const p of positions) {
    const c = parseContractId(p.sym);
    if (!c || c.underlying !== underlying.toUpperCase() || c.expiry !== expiry || p.qty === 0) continue;
    out.push({ right: c.right, strike: c.strike, qty: p.qty, entry: p.avg });
  }
  return out.sort((a, b) => a.strike - b.strike || (a.right === b.right ? 0 : a.right === 'CE' ? -1 : 1));
}
