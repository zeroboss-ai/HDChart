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
  strikes: boolean;
}
export const chartShow = signal<ChartShow>(
  (() => {
    try {
      const v = JSON.parse(localStorage.getItem(SHOW_KEY) ?? 'null') as Partial<ChartShow> | null;
      return { breakevens: v?.breakevens !== false, strikes: v?.strikes !== false };
    } catch {
      return { breakevens: true, strikes: true };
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
