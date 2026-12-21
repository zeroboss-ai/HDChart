// One-tap option strategies for the Trader page: which contracts make a straddle, a strangle or an iron fly around the money, how many units,
// and the paper orders that open them. Pure functions (the chain and the prices come in as arguments), unit-tested.

import type { ChainRow } from '../../shared/protocol';
import { SHORT_MARGIN_PCT, type PaperRequest } from '../data/paper';
import { expiryShort, strikeLabel } from '../data/fno';
import type { PayoffLeg } from './payoff';

export type StrategyKind = 'single' | 'straddle' | 'strangle' | 'ironfly';
export type TradeSide = 'BUY' | 'SELL';

export interface PlannedLeg {
  sym: string;
  side: TradeSide;
  right: 'CE' | 'PE';
  strike: number;
  /** units in one lot of this contract */
  lot: number;
  /** units to trade (lots × lot) */
  qty: number;
}

export interface StrategyPlan {
  kind: StrategyKind;
  side: TradeSide;
  lots: number;
  label: string;
  /** sold legs first, so the premium they bring in is counted when the bought legs are checked against the cash */
  legs: PlannedLeg[];
}

export type PlanResult = { ok: true; plan: StrategyPlan } | { ok: false; message: string };

/** a strangle's two strikes sit this many strikes away from the money */
export const STRANGLE_STEPS = 2;
/** an iron fly's protective strikes are never nearer the money than this many strikes */
export const WING_MIN_STEPS = 2;
/** the wing distance when the straddle's price is not known yet, in strikes */
export const WING_DEFAULT_STEPS = 4;
export const MAX_LOTS = 100;

export const KIND_NAME: Record<StrategyKind, string> = { single: 'option', straddle: 'straddle', strangle: 'strangle', ironfly: 'iron fly' };

/** the row for the protective strike: the one nearest `atm ± width`, but at least WING_MIN_STEPS strikes out; -1 when the chain is too short */
function wingRow(rows: readonly ChainRow[], atm: number, dir: 1 | -1, width: number, right: 'CE' | 'PE'): number {
  const target = rows[atm].strike + dir * width;
  let best = -1;
  let bestD = Infinity;
  for (let i = atm + dir * WING_MIN_STEPS; i >= 0 && i < rows.length; i += dir) {
    if (!rows[i][right === 'CE' ? 'ce' : 'pe']) continue;
    const d = Math.abs(rows[i].strike - target);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export interface PlanOptions {
  /** the price of the money straddle (call + put), when known: an iron fly's wings sit about that far from the money */
  straddlePrice?: number;
  expiry?: string;
}

export function planStrategy(kind: StrategyKind, side: TradeSide, rows: readonly ChainRow[], atm: number, lots: number, opts: PlanOptions = {}): PlanResult {
  const no = (message: string): PlanResult => ({ ok: false, message });
  if (!Number.isInteger(lots) || lots < 1) return no('Lots must be a whole number, at least 1.');
  if (lots > MAX_LOTS) return no(`Quick trade is limited to ${MAX_LOTS} lots at a time.`);
  if (atm < 0 || atm >= rows.length) return no('The strike nearest the money is not known yet — waiting for the price of the underlying.');
  if (kind === 'ironfly' && side === 'BUY') return no('An iron fly is sold: you collect the premium and the bought wings cap the loss.');
  const mid = rows[atm];
  const legs: PlannedLeg[] = [];
  const add = (row: ChainRow | undefined, right: 'CE' | 'PE', s: TradeSide): string | null => {
    const l = row?.[right === 'CE' ? 'ce' : 'pe'];
    if (!row || !l) return `There is no ${right === 'CE' ? 'call' : 'put'} at ${row ? strikeLabel(row.strike) : 'that'} strike.`;
    legs.push({ sym: l.id, side: s, right, strike: row.strike, lot: l.lot, qty: lots * l.lot });
    return null;
  };
  let err: string | null = null;
  let label = '';
  const when = opts.expiry ? ` ${expiryShort(opts.expiry)}` : '';
  const verb = side === 'SELL' ? 'Sell' : 'Buy';
  if (kind === 'straddle') {
    err = add(mid, 'CE', side) ?? add(mid, 'PE', side);
    label = `${verb} ${strikeLabel(mid.strike)} straddle${when}`;
  } else if (kind === 'strangle') {
    const up = rows[atm + STRANGLE_STEPS];
    const down = rows[atm - STRANGLE_STEPS];
    if (!up || !down) return no('The chain does not reach far enough on both sides of the money for a strangle.');
    err = add(up, 'CE', side) ?? add(down, 'PE', side);
    label = `${verb} ${strikeLabel(down.strike)}/${strikeLabel(up.strike)} strangle${when}`;
  } else {
    const width = opts.straddlePrice && opts.straddlePrice > 0 ? opts.straddlePrice : (rows[Math.min(rows.length - 1, atm + WING_DEFAULT_STEPS)].strike - mid.strike) || 0;
    const up = wingRow(rows, atm, 1, width, 'CE');
    const down = wingRow(rows, atm, -1, width, 'PE');
    if (up < 0 || down < 0) return no('The chain does not reach far enough on both sides of the money for the protective wings of an iron fly.');
    err = add(mid, 'CE', 'SELL') ?? add(mid, 'PE', 'SELL') ?? add(rows[up], 'CE', 'BUY') ?? add(rows[down], 'PE', 'BUY');
    label = `Sell ${strikeLabel(mid.strike)} iron fly (${strikeLabel(rows[down].strike)}–${strikeLabel(rows[up].strike)})${when}`;
  }
  if (err) return no(err);
  legs.sort((a, b) => (a.side === b.side ? 0 : a.side === 'SELL' ? -1 : 1));
  return { ok: true, plan: { kind, side, lots, label, legs } };
}

export interface PlanCost {
  /** money in (positive) or out (negative) when every leg fills at the given prices, per the whole quantity; undefined while a price is missing */
  net: number | undefined;
  /** every leg has a price */
  complete: boolean;
  /** margin the paper book will block for the sold legs (a rough stand-in for the exchange's margin) */
  margin: number;
}

/** what the plan costs or brings in at the prices known now */
export function planCost(plan: StrategyPlan, price: (sym: string) => number | undefined): PlanCost {
  let net = 0;
  let complete = true;
  let margin = 0;
  for (const l of plan.legs) {
    const p = price(l.sym);
    if (p === undefined || !Number.isFinite(p) || p <= 0) complete = false;
    else net += (l.side === 'SELL' ? 1 : -1) * p * l.qty;
    if (l.side === 'SELL') margin += l.qty * l.strike * SHORT_MARGIN_PCT;
  }
  return { net: complete ? Math.round(net * 100) / 100 : undefined, complete, margin: Math.round(margin) };
}

/** the plan as payoff legs, to preview its shape before it is placed; only when every price is known */
export function planPayoffLegs(plan: StrategyPlan, price: (sym: string) => number | undefined): PayoffLeg[] | null {
  const out: PayoffLeg[] = [];
  for (const l of plan.legs) {
    const p = price(l.sym);
    if (p === undefined || !Number.isFinite(p) || p <= 0) return null;
    out.push({ right: l.right, strike: l.strike, qty: l.side === 'SELL' ? -l.qty : l.qty, entry: p });
  }
  return out;
}

/** the paper orders for a plan: market orders at the last prices, as one batch (see PaperBook.placeMany) */
export function planRequests(plan: StrategyPlan, price: (sym: string) => number | undefined): Array<{ req: PaperRequest; last?: number }> {
  return plan.legs.map((l) => ({
    req: { sym: l.sym, side: l.side, qty: l.qty, price: 0, product: 'INTRADAY', type: 'MARKET', lot: l.lot, mpx: l.strike },
    last: price(l.sym),
  }));
}

/** the order that closes a position at market: the opposite side, the same units */
export function closeRequest(p: { sym: string; qty: number; lot?: number; mpx?: number }): PaperRequest {
  return { sym: p.sym, side: p.qty > 0 ? 'SELL' : 'BUY', qty: Math.abs(p.qty), price: 0, product: 'INTRADAY', type: 'MARKET', ...(p.lot !== undefined && p.mpx !== undefined ? { lot: p.lot, mpx: p.mpx } : {}) };
}
