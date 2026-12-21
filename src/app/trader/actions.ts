// What the position cockpit's buttons DO: place the orders that cut, add to or roll a position in the paper book, tell the person what happened
// (with an Undo), and take the change back. The maths of which orders to place lives in trader/cockpit.ts (pure, unit-tested); this file is the
// thin layer that talks to the book and the toasts.
//
// UNDO is exact for the paper book: before every change a copy of the book is kept, and Undo puts that copy back — cash, positions and realized
// profit all return. It works only while nothing else has touched the book since (another order filling would be undone with it), and it does
// not exist for a real broker: a live order cannot be taken back.

import { signal } from '@preact/signals';
import type { PaperState } from '../../data/paper';
import { addItems, coverGaps, exitItems, rollItems, scopeInfo, scopeLegs, halfLots, type ExitPick, type ItemsResult, type Leg, type RollOption, type Scope } from '../../trader/cockpit';
import { toast } from '../store';
import { paperBook } from '../trade';
import { inr, signed } from './fmt';

interface Taken {
  label: string;
  before: PaperState;
  /** the book right after the change, to tell later whether anything else has changed it */
  after: string;
}
export const lastAction = signal<Taken | null>(null);

type Price = (sym: string) => number | undefined;

const name = (l: Leg): string => `${l.strike} ${l.right}`;

function run(label: string, built: ItemsResult, done: string, note = ''): boolean {
  if (!built.ok) {
    toast('Nothing was changed', built.message, 'warn', 8000);
    return false;
  }
  const before = paperBook.snapshot();
  const r = paperBook.placeMany(built.items);
  if (!r.ok) {
    toast('Nothing was changed', r.message, 'warn', 9000);
    return false;
  }
  lastAction.value = { label, before, after: JSON.stringify(paperBook.state) };
  const booked = Math.round((paperBook.state.realized - before.realized) * 100) / 100;
  const parts = [label, booked !== 0 ? `Booked ${signed(booked)} (paper).` : '', note].filter(Boolean);
  toast(done, parts.join(' '), note ? 'warn' : 'info', 12000, { label: 'Undo', run: () => void undoLast() });
  return true;
}

/** a sold leg whose hedge goes: say so, in words */
const gapNote = (gaps: readonly Leg[]): string => (gaps.length === 0 ? '' : `${gaps.map(name).join(', ')} ${gaps.length === 1 ? 'is' : 'are'} now sold without cover.`);

/** exit these lots of these legs (sold legs are bought back first) */
export function exitPicks(all: readonly Leg[], picks: readonly ExitPick[], price: Price, label: string, done = 'Exited'): boolean {
  const exits = new Map(picks.map((p) => [p.leg.sym, p.lots] as const));
  return run(label, exitItems(picks, price), done, gapNote(coverGaps(all, exits)));
}

export const exitLeg = (all: readonly Leg[], leg: Leg, price: Price): boolean => exitPicks(all, [{ leg, lots: leg.lots }], price, `${name(leg)} · ${leg.lots} lot${leg.lots === 1 ? '' : 's'}`);

export function exitHalf(all: readonly Leg[], leg: Leg, price: Price): boolean {
  const n = halfLots(leg);
  return exitPicks(all, [{ leg, lots: n }], price, `${name(leg)} · ${n} of ${leg.lots} lots`, 'Exited half');
}

const SCOPE_LABEL: Record<Scope, string> = { all: 'Every leg', calls: 'All calls', puts: 'All puts', losing: 'Losing legs', winning: 'Winning legs', sold: 'Sold legs', bought: 'Bought legs' };

export function exitGroup(all: readonly Leg[], scope: Scope, price: Price): boolean {
  const legs = scopeLegs(all, scope);
  return exitPicks(all, legs.map((leg) => ({ leg, lots: leg.lots })), price, `${SCOPE_LABEL[scope]} (${legs.length})`);
}

/** the legs a group would close, with what it is worth now — for the Exit menu */
export const groupInfo = scopeInfo;

export function addLot(leg: Leg, price: Price): boolean {
  return run(`${name(leg)} · +1 lot`, addItems(leg, 1, price), leg.short ? 'Sold one more lot' : 'Bought one more lot');
}

export function rollLeg(leg: Leg, to: RollOption, price: Price): boolean {
  return run(`${name(leg)} → ${to.strike} ${leg.right}`, rollItems(leg, to, price), 'Rolled');
}

/** is Undo still possible: something was done, and the book is exactly as that left it */
export function undoable(): Taken | null {
  const a = lastAction.value;
  return a && JSON.stringify(paperBook.state) === a.after ? a : null;
}

export function undoLast(): boolean {
  const a = lastAction.peek();
  if (!a) return false;
  if (JSON.stringify(paperBook.state) !== a.after) {
    lastAction.value = null;
    toast('Cannot undo', 'Something else has changed in your paper book since (an order filled, for example), and undoing would reverse that too.', 'warn', 9000);
    return false;
  }
  paperBook.restore(a.before);
  lastAction.value = null;
  toast('Undone', a.label);
  return true;
}

export const money = (n: number): string => `₹${inr(Math.abs(n))}`;
