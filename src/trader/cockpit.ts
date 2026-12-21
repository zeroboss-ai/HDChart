// The position cockpit's maths: the legs of the open option positions, which ones each "Exit" group means, what exiting, adding or rolling a
// leg would order, and the numbers in the summary (credit captured, margin, max profit / loss, breakevens). Pure functions — the prices and
// the chain come in as arguments, so every rule here is unit-tested and the screen only draws and clicks.
//
// Everything is about PAPER positions (the book keeps contract ids and lots). Positions at a broker are shown read-only elsewhere.

import type { ChainRow } from '../../shared/protocol';
import { parseContractId } from '../data/fno';
import { SHORT_MARGIN_PCT, type PaperRequest } from '../data/paper';
import { summarise, type PayoffLeg, type PayoffSummary } from './payoff';
import { closeRequest } from './strategy';

export interface Leg {
  sym: string;
  right: 'CE' | 'PE';
  strike: number;
  /** ISO date, e.g. 2026-12-22 */
  expiry: string;
  /** units, negative = short */
  qty: number;
  /** units in one lot; 0 when the book does not know it */
  lot: number;
  avg: number;
  ltp: number | undefined;
  /** lots held (units ÷ lot); 0 when the lot size is not known */
  lots: number;
  short: boolean;
  /** open profit or loss in rupees; undefined while there is no price */
  pnl: number | undefined;
}

type Held = { sym: string; qty: number; avg: number; lot?: number };

/** the open option positions of one underlying (every expiry) as legs: sold ones first, then by expiry, calls before puts, low strike to high */
export function legsOf(positions: readonly Held[], underlying: string, price: (sym: string) => number | undefined): Leg[] {
  const out: Leg[] = [];
  const u = underlying.toUpperCase();
  for (const p of positions) {
    const c = parseContractId(p.sym);
    if (!c || c.underlying !== u || p.qty === 0) continue;
    const lot = p.lot !== undefined && Number.isInteger(p.lot) && p.lot >= 1 ? p.lot : 0;
    const ltp = price(p.sym);
    const known = ltp !== undefined && Number.isFinite(ltp) && ltp > 0;
    out.push({
      sym: p.sym,
      right: c.right,
      strike: c.strike,
      expiry: c.expiry,
      qty: p.qty,
      lot,
      avg: p.avg,
      ltp: known ? ltp : undefined,
      lots: lot > 0 && Math.abs(p.qty) % lot === 0 ? Math.abs(p.qty) / lot : 0,
      short: p.qty < 0,
      pnl: known ? (ltp - p.avg) * p.qty : undefined,
    });
  }
  return out.sort((a, b) => Number(b.short) - Number(a.short) || a.expiry.localeCompare(b.expiry) || (a.right === b.right ? 0 : a.right === 'CE' ? -1 : 1) || a.strike - b.strike);
}

// ------------------------------------------------------------------------------------------------ exit groups

export type Scope = 'all' | 'calls' | 'puts' | 'losing' | 'winning' | 'sold' | 'bought';

export const SCOPES: ReadonlyArray<{ id: Scope; label: string; hint: string }> = [
  { id: 'all', label: 'Everything', hint: 'Every open leg' },
  { id: 'calls', label: 'All calls', hint: 'Every call, sold and bought' },
  { id: 'puts', label: 'All puts', hint: 'Every put, sold and bought' },
  { id: 'losing', label: 'Losing legs', hint: 'Legs that are down right now' },
  { id: 'winning', label: 'Winning legs', hint: 'Legs that are up right now' },
  { id: 'sold', label: 'Sold legs', hint: 'Buys back every option you sold' },
  { id: 'bought', label: 'Bought legs', hint: 'Sells every option you bought (your hedges)' },
];

const IN_SCOPE: Record<Scope, (l: Leg) => boolean> = {
  all: () => true,
  calls: (l) => l.right === 'CE',
  puts: (l) => l.right === 'PE',
  losing: (l) => l.pnl !== undefined && l.pnl < 0,
  winning: (l) => l.pnl !== undefined && l.pnl > 0,
  sold: (l) => l.short,
  bought: (l) => !l.short,
};

export const scopeLegs = (legs: readonly Leg[], scope: Scope): Leg[] => legs.filter(IN_SCOPE[scope]);

/** `hedge` is a bought option that limits the loss of the sold option `short`: same expiry and side, further out of the money */
const protects = (hedge: Leg, short: Leg): boolean =>
  !hedge.short && short.short && hedge.expiry === short.expiry && hedge.right === short.right && (short.right === 'CE' ? hedge.strike > short.strike : hedge.strike < short.strike);

/**
 * The sold legs that are covered by a hedge now but would not be once `exits` (symbol → lots leaving) are done: what "leaves a short option
 * without cover" means. A rough guide — a hedge that covers two sold strikes is counted for each of them.
 */
export function coverGaps(legs: readonly Leg[], exits: ReadonlyMap<string, number>): Leg[] {
  const left = (l: Leg): number => Math.max(0, l.lots - (exits.get(l.sym) ?? 0));
  const gaps: Leg[] = [];
  for (const s of legs) {
    if (!s.short || s.lots === 0) continue;
    const remain = left(s);
    if (remain <= 0) continue;
    const hedges = legs.filter((h) => protects(h, s));
    const before = hedges.reduce((n, h) => n + h.lots, 0);
    const after = hedges.reduce((n, h) => n + left(h), 0);
    if (before >= s.lots && after < remain) gaps.push(s);
  }
  return gaps;
}

export interface ScopeInfo {
  scope: Scope;
  legs: Leg[];
  /** the profit or loss these legs have now (the legs without a price are left out; see `complete`) */
  pnl: number;
  complete: boolean;
  /** sold legs that would be left without cover */
  gaps: Leg[];
}

export function scopeInfo(legs: readonly Leg[], scope: Scope): ScopeInfo {
  const picked = scopeLegs(legs, scope);
  const exits = new Map(picked.map((l) => [l.sym, l.lots] as const));
  return {
    scope,
    legs: picked,
    pnl: picked.reduce((s, l) => s + (l.pnl ?? 0), 0),
    complete: picked.every((l) => l.pnl !== undefined),
    gaps: coverGaps(legs, exits),
  };
}

// ------------------------------------------------------------------------------------------------ orders

export interface ExitPick {
  leg: Leg;
  lots: number;
}
export type Items = Array<{ req: PaperRequest; last: number }>;
export type ItemsResult = { ok: true; items: Items } | { ok: false; message: string };

const name = (l: Leg): string => `${l.strike} ${l.right}`;

/** how many lots "Exit ½" takes: half, rounded down — none (the button is off) for a single lot */
export const halfLots = (l: Leg): number => Math.floor(l.lots / 2);

/**
 * The market orders that close these lots: sold legs are bought back FIRST and bought legs sold after, so a hedge never goes while the option
 * it protects is still open. All of them go in as one batch (see PaperBook.placeMany).
 */
export function exitItems(picks: readonly ExitPick[], price: (sym: string) => number | undefined): ItemsResult {
  if (picks.length === 0) return { ok: false, message: 'There is nothing to exit.' };
  const items: Items = [];
  const ordered = [...picks].sort((a, b) => Number(b.leg.short) - Number(a.leg.short));
  for (const { leg, lots } of ordered) {
    if (leg.lot < 1 || leg.lots < 1) return { ok: false, message: `The lot size of ${name(leg)} is not known, so it cannot be exited from here.` };
    if (!Number.isInteger(lots) || lots < 1 || lots > leg.lots) return { ok: false, message: `${name(leg)}: choose between 1 and ${leg.lots} lots.` };
    const last = price(leg.sym);
    if (last === undefined || !Number.isFinite(last) || last <= 0) return { ok: false, message: `There is no price for ${name(leg)} yet — wait for it, then exit.` };
    items.push({ req: closeRequest({ sym: leg.sym, qty: leg.qty < 0 ? -lots * leg.lot : lots * leg.lot, lot: leg.lot, mpx: leg.strike }), last });
  }
  return { ok: true, items };
}

/** one more lot (or n) in the direction the leg already has: sold stays sold, bought stays bought */
export function addItems(leg: Leg, lots: number, price: (sym: string) => number | undefined): ItemsResult {
  if (leg.lot < 1) return { ok: false, message: `The lot size of ${name(leg)} is not known, so more cannot be added from here.` };
  const last = price(leg.sym);
  if (last === undefined || !Number.isFinite(last) || last <= 0) return { ok: false, message: `There is no price for ${name(leg)} yet.` };
  return { ok: true, items: [{ req: { sym: leg.sym, side: leg.short ? 'SELL' : 'BUY', qty: lots * leg.lot, price: 0, product: 'INTRADAY', type: 'MARKET', lot: leg.lot, mpx: leg.strike }, last }] };
}

export interface RollOption {
  key: string;
  /** "Closer 50", "Away 100" … */
  label: string;
  strike: number;
  sym: string;
  /** points from the leg's strike, negative = nearer the price */
  points: number;
  closePx: number | undefined;
  openPx: number | undefined;
  /** cash after the roll, in rupees: positive = money in. undefined while a price is missing */
  net: number | undefined;
}

/**
 * Where a leg can be rolled to: one and two strikes nearer the price, one and two further away, in the expiry the chain shows. Rolling closes
 * the leg and opens the same lots, in the same direction, at the new strike. The cash effect is worked out at the prices given.
 */
export function rollOptions(leg: Leg, rows: readonly ChainRow[], chainExpiry: string, price: (sym: string) => number | undefined): RollOption[] {
  if (leg.expiry !== chainExpiry || leg.lot < 1 || leg.lots < 1) return [];
  const at = rows.findIndex((r) => r.strike === leg.strike);
  if (at < 0) return [];
  const nearer = leg.right === 'CE' ? -1 : 1; // a call comes closer to the price at a lower strike, a put at a higher one
  const closePx = price(leg.sym);
  const units = Math.abs(leg.qty);
  const out: RollOption[] = [];
  for (const [dir, word] of [
    [nearer, 'Closer'],
    [-nearer, 'Away'],
  ] as const) {
    for (const steps of [1, 2]) {
      const row = rows[at + dir * steps];
      const target = row?.[leg.right === 'CE' ? 'ce' : 'pe'];
      if (!row || !target) continue;
      const openPx = price(target.id);
      const ok = closePx !== undefined && openPx !== undefined && closePx > 0 && openPx > 0;
      const points = Math.abs(row.strike - leg.strike);
      out.push({
        key: `${word}${steps}`,
        label: `${word} ${Number.isInteger(points) ? points : points.toFixed(2)}`,
        strike: row.strike,
        sym: target.id,
        points: dir === nearer ? -points : points,
        closePx,
        openPx,
        net: ok ? Math.round((leg.short ? (openPx - closePx) : (closePx - openPx)) * units * 100) / 100 : undefined,
      });
    }
  }
  // closer 2, closer 1, away 1, away 2
  return out.sort((a, b) => a.points - b.points);
}

/** the roll as orders: close the leg, then open the same lots at the new strike */
export function rollItems(leg: Leg, to: RollOption, price: (sym: string) => number | undefined): ItemsResult {
  const closing = exitItems([{ leg, lots: leg.lots }], price);
  if (!closing.ok) return closing;
  const openPx = price(to.sym);
  if (openPx === undefined || !Number.isFinite(openPx) || openPx <= 0) return { ok: false, message: `There is no price for ${to.strike} ${leg.right} yet.` };
  const units = Math.abs(leg.qty);
  return { ok: true, items: [...closing.items, { req: { sym: to.sym, side: leg.short ? 'SELL' : 'BUY', qty: units, price: 0, product: 'INTRADAY', type: 'MARKET', lot: leg.lot, mpx: to.strike }, last: openPx }] };
}

// ------------------------------------------------------------------------------------------------ the summary

export interface Summary {
  n: number;
  /** open profit and loss of the legs that have a price */
  openPnl: number;
  complete: boolean;
  /** premium taken in minus premium paid when the legs were opened, in rupees: positive = net credit */
  netCredit: number;
  /** the open profit as a share of the net credit (0.09 = 9% of it is made); null when the position was opened for a debit */
  captured: number | null;
  /** paper margin blocked for the sold legs (the book's own rule: no credit for hedges) */
  margin: number;
  /** the picture at expiry; null when the legs are in different expiries (there is no single expiry to draw) */
  payoff: PayoffSummary | null;
  expiry: string | null;
}

export function summarize(legs: readonly Leg[]): Summary {
  const netCredit = legs.reduce((s, l) => s - l.qty * l.avg, 0);
  const openPnl = legs.reduce((s, l) => s + (l.pnl ?? 0), 0);
  const expiries = new Set(legs.map((l) => l.expiry));
  const payoffLegs: PayoffLeg[] = legs.map((l) => ({ right: l.right, strike: l.strike, qty: l.qty, entry: l.avg }));
  return {
    n: legs.length,
    openPnl,
    complete: legs.every((l) => l.pnl !== undefined),
    netCredit,
    captured: netCredit > 0 ? openPnl / netCredit : null,
    margin: legs.reduce((s, l) => s + (l.short ? -l.qty * l.strike * SHORT_MARGIN_PCT : 0), 0),
    payoff: legs.length > 0 && expiries.size === 1 ? summarise(payoffLegs) : null,
    expiry: expiries.size === 1 ? [...expiries][0] : null,
  };
}
