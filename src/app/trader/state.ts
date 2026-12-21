// Trader Mode's own state: the saved screen layout (desktop tree and phone tabs), the undo list for layout changes, and the two things
// that open a dialog from inside the page (a single-contract order, a strategy review). Nothing here renders.

import { signal } from '@preact/signals';
import { dialog } from '../store';
import {
  defaultLayout,
  loadLayout,
  loadPhoneLayout,
  saveLayout,
  savePhoneLayout,
  type Node,
  type PhoneLayout,
} from '../../trader/layout';
import type { StrategyPlan } from '../../trader/strategy';
import { loadRules, NO_RULE, saveRules, type Rule, type RuleBook } from '../../trader/rules';
import type { TicketMode } from '../../trader/ticket';

// ---------------------------------------------------------------- the screen layout

export const traderTree = signal<Node | null>(loadLayout());

const UNDO_MAX = 12;
export const undoDepth = signal(0);
const undoStack: Array<Node | null> = [];

/** use a new layout (and remember the old one so Undo can bring it back) */
export function commitTree(next: Node | null): void {
  const cur = traderTree.peek();
  if (next === cur) return;
  undoStack.push(cur);
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  undoDepth.value = undoStack.length;
  traderTree.value = next;
  saveLayout(next);
}

/** while a divider is being dragged: show the layout but do not save or remember each step */
export function previewTree(next: Node | null): void {
  traderTree.value = next;
}

/** the drag is over: remember where it started (for Undo) and save where it ended */
export function finishDrag(start: Node | null): void {
  const cur = traderTree.peek();
  if (cur === start) return;
  undoStack.push(start);
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  undoDepth.value = undoStack.length;
  saveLayout(cur);
}

export function undoLayout(): void {
  if (undoStack.length === 0) return;
  const prev = undoStack.pop() as Node | null;
  undoDepth.value = undoStack.length;
  traderTree.value = prev;
  saveLayout(prev);
}

export function resetLayout(): void {
  commitTree(defaultLayout());
}

// ---------------------------------------------------------------- the phone version

export const phoneLayout = signal<PhoneLayout>(loadPhoneLayout());
export function commitPhone(next: PhoneLayout): void {
  phoneLayout.value = next;
  savePhoneLayout(next);
}

// ---------------------------------------------------------------- dialogs opened from the page

export interface OrderTarget {
  id: string;
  side: 'BUY' | 'SELL';
  label: string;
  lot: number;
}
export const traderOrder = signal<OrderTarget | null>(null);
export const traderReview = signal<StrategyPlan | null>(null);

export function openOrder(t: OrderTarget): void {
  traderOrder.value = t;
  dialog.value = 'torder';
}
export function openReview(p: StrategyPlan): void {
  traderReview.value = p;
  dialog.value = 'treview';
}
export function closeTraderDialog(): void {
  traderOrder.value = null;
  traderReview.value = null;
  dialog.value = null;
}

// ---------------------------------------------------------------- small remembered choices

const UNDER_KEY = 'hdc.trader.under';
export function loadUnder(): string | null {
  try {
    const v = localStorage.getItem(UNDER_KEY);
    return v && /^[A-Z0-9&_-]{1,24}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
export function saveUnder(name: string): void {
  try {
    localStorage.setItem(UNDER_KEY, name);
  } catch {
    /* private window */
  }
}

const SHOW_KEY = 'hdc.trader.chartshow';
export interface ChartShow {
  breakevens: boolean;
  /** the strikes you sold */
  strikes: boolean;
  /** the strikes you bought (your hedges) */
  hedges: boolean;
}
export const chartShow = signal<ChartShow>(
  (() => {
    try {
      const v = JSON.parse(localStorage.getItem(SHOW_KEY) ?? 'null') as Partial<ChartShow> | null;
      return { breakevens: v?.breakevens !== false, strikes: v?.strikes !== false, hedges: v?.hedges !== false };
    } catch {
      return { breakevens: true, strikes: true, hedges: true };
    }
  })(),
);
export function setChartShow(next: ChartShow): void {
  chartShow.value = next;
  try {
    localStorage.setItem(SHOW_KEY, JSON.stringify(next));
  } catch {
    /* private window */
  }
}

// ---------------------------------------------------------------- the chain's trade ticket

const TICKET_KEY = 'hdc.trader.ticket';
const MODES: readonly TicketMode[] = ['single', 'straddle', 'strangle'];
const savedTicket = (): { mode: TicketMode; wings: boolean } => {
  try {
    const v = JSON.parse(localStorage.getItem(TICKET_KEY) ?? 'null') as { mode?: unknown; wings?: unknown } | null;
    return { mode: MODES.includes(v?.mode as TicketMode) ? (v?.mode as TicketMode) : 'single', wings: v?.wings === true };
  } catch {
    return { mode: 'single', wings: false };
  }
};
const first = savedTicket();
export const ticketMode = signal<TicketMode>(first.mode);
/** also buy the protective wings when selling a straddle or strangle */
export const ticketWings = signal<boolean>(first.wings);
/** the lots for every ticket and every Quick trade button: one stepper, one number (not saved — a new visit starts at 1) */
export const tradeLots = signal<number>(1);
export function setTicket(mode: TicketMode, wings: boolean): void {
  ticketMode.value = mode;
  ticketWings.value = wings;
  try {
    localStorage.setItem(TICKET_KEY, JSON.stringify({ mode, wings }));
  } catch {
    /* private window */
  }
}

// ---------------------------------------------------------------- risk rules (see trader/rules.ts: they run only while this page is open)

export const rulesBook = signal<RuleBook>(loadRules());
export const ruleOf = (under: string): Rule => rulesBook.value[under] ?? NO_RULE;
export function setRule(under: string, rule: Rule): void {
  const next = { ...rulesBook.peek() };
  if (rule.target === null && rule.stop === null) delete next[under];
  else next[under] = rule;
  rulesBook.value = next;
  saveRules(next);
}
