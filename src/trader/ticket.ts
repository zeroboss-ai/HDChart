// The chain's trade ticket: you pick a price (or a strike) in the option chain, set the lots once, and press Sell or Buy. This module turns the
// picks into a strategy plan (the same StrategyPlan the review dialog and the paper book already understand). Pure functions, unit-tested.
//
//   Single    one contract: the call or the put you tapped
//   Straddle  the call and the put at ONE strike (tap either price in the row)
//   Strangle  a call at one strike and a put at another (tap a call price, then a put price)
//
// "Wings" (only when selling a straddle or strangle): also buy a call WING_ROWS strikes above the sold call and a put WING_ROWS strikes below the
// sold put, so the loss has a limit. The wing strikes are shown in the review before anything is placed.

import type { ChainRow } from '../../shared/protocol';
import { expiryShort, strikeLabel } from '../data/fno';
import { MAX_LOTS, type PlanResult, type PlannedLeg, type TradeSide } from './strategy';

export type TicketMode = 'single' | 'straddle' | 'strangle';
export const TICKET_MODES: ReadonlyArray<{ id: TicketMode; label: string }> = [
  { id: 'single', label: 'Single' },
  { id: 'straddle', label: 'Straddle' },
  { id: 'strangle', label: 'Strangle' },
];

/** how many strikes beyond a sold strike the protective wing sits */
export const WING_ROWS = 3;

export interface TicketPicks {
  /** Single: the contract tapped */
  single?: { strike: number; right: 'CE' | 'PE' };
  /** Straddle: the strike */
  strike?: number;
  /** Strangle: the call's strike and the put's strike */
  call?: number;
  put?: number;
}

export interface TicketInput {
  mode: TicketMode;
  side: TradeSide;
  lots: number;
  rows: readonly ChainRow[];
  picks: TicketPicks;
  wings: boolean;
  expiry?: string;
}

/** what the ticket still needs from the user, or null when the picks are complete */
export function missingPick(mode: TicketMode, picks: TicketPicks): string | null {
  if (mode === 'single') return picks.single ? null : 'Tap a call or put price in the chain to pick a contract.';
  if (mode === 'straddle') return picks.strike !== undefined ? null : 'Tap a price in the strike’s row to pick a straddle.';
  if (picks.call === undefined && picks.put === undefined) return 'Tap a call price and a put price to pick the two strikes.';
  if (picks.call === undefined) return 'Now tap the call price you want.';
  if (picks.put === undefined) return 'Now tap the put price you want.';
  return null;
}

export const wingsAllowed = (mode: TicketMode, side: TradeSide): boolean => side === 'SELL' && mode !== 'single';

export function planTicket(inp: TicketInput): PlanResult {
  const no = (message: string): PlanResult => ({ ok: false, message });
  const { mode, side, lots, rows, picks } = inp;
  if (!Number.isInteger(lots) || lots < 1) return no('Lots must be a whole number, at least 1.');
  if (lots > MAX_LOTS) return no(`A ticket is limited to ${MAX_LOTS} lots at a time.`);
  const need = missingPick(mode, picks);
  if (need) return no(need);

  const legs: PlannedLeg[] = [];
  const idx = (strike: number): number => rows.findIndex((r) => r.strike === strike);
  const add = (strike: number, right: 'CE' | 'PE', s: TradeSide): string | null => {
    const row = rows[idx(strike)];
    const l = row?.[right === 'CE' ? 'ce' : 'pe'];
    if (!row || !l) return `There is no ${right === 'CE' ? 'call' : 'put'} at ${strikeLabel(strike)}.`;
    legs.push({ sym: l.id, side: s, right, strike: row.strike, lot: l.lot, qty: lots * l.lot });
    return null;
  };
  const wing = (strike: number, right: 'CE' | 'PE'): string | null => {
    const i = idx(strike) + (right === 'CE' ? WING_ROWS : -WING_ROWS);
    const row = rows[i];
    if (!row || !row[right === 'CE' ? 'ce' : 'pe']) return `The chain does not reach ${WING_ROWS} strikes ${right === 'CE' ? 'above' : 'below'} ${strikeLabel(strike)} for the protective ${right === 'CE' ? 'call' : 'put'}. Tick “Hedge wings” off, or pick a strike nearer the money.`;
    return add(row.strike, right, 'BUY');
  };

  const verb = side === 'SELL' ? 'Sell' : 'Buy';
  const when = inp.expiry ? ` ${expiryShort(inp.expiry)}` : '';
  const withWings = inp.wings && wingsAllowed(mode, side);
  const tail = withWings ? ' + wings' : '';
  let err: string | null = null;
  let label = '';
  if (mode === 'single') {
    const s = picks.single as { strike: number; right: 'CE' | 'PE' };
    err = add(s.strike, s.right, side);
    label = `${verb} ${strikeLabel(s.strike)} ${s.right}${when}`;
  } else if (mode === 'straddle') {
    const k = picks.strike as number;
    err = add(k, 'CE', side) ?? add(k, 'PE', side) ?? (withWings ? wing(k, 'CE') ?? wing(k, 'PE') : null);
    label = `${verb} ${strikeLabel(k)} straddle${tail}${when}`;
  } else {
    const c = picks.call as number;
    const p = picks.put as number;
    if (p >= c) return no('A strangle sells the call above the put: pick a put strike below the call strike.');
    err = add(c, 'CE', side) ?? add(p, 'PE', side) ?? (withWings ? wing(c, 'CE') ?? wing(p, 'PE') : null);
    label = `${verb} ${strikeLabel(p)}/${strikeLabel(c)} strangle${tail}${when}`;
  }
  if (err) return no(err);
  legs.sort((a, b) => (a.side === b.side ? 0 : a.side === 'SELL' ? -1 : 1));
  return { ok: true, plan: { kind: mode, side, lots, label, legs } };
}

/** the net premium of the legs per unit (money in is positive), from their prices; undefined while one is missing */
export function combinedPremium(legs: ReadonlyArray<{ sym: string; side: TradeSide }>, price: (sym: string) => number | undefined): number | undefined {
  let s = 0;
  for (const l of legs) {
    const p = price(l.sym);
    if (p === undefined || !Number.isFinite(p) || p <= 0) return undefined;
    s += (l.side === 'SELL' ? 1 : -1) * p;
  }
  return Math.round(s * 100) / 100;
}
