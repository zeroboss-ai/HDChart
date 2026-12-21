// Risk rules for the Trader page: "exit everything when the open profit reaches ₹X" and "… when the loss reaches ₹Y", one pair per underlying.
// Pure maths and storage; the page's runner (app/trader/Rules.tsx) checks them on every price while the page is open.
//
// HONEST LIMIT: a rule only runs in THIS browser, while the Trader page is open, and only for paper positions. Close the tab and nothing watches.
// It is not a stop-loss order at a broker.

import { defaultStorage, type StorageLike } from '../ai/store';

export interface Rule {
  /** watching */
  on: boolean;
  /** exit when the open profit is at least this many rupees; null = no target */
  target: number | null;
  /** exit when the open loss is at least this many rupees; null = no stop */
  stop: number | null;
}
export type RuleHit = 'target' | 'stop';
export type RuleBook = Record<string, Rule>;

export const NO_RULE: Rule = { on: false, target: null, stop: null };
export const MAX_RULE_AMOUNT = 100_000_000;

/** which rule the open profit and loss has reached, if any (a stop wins a tie — it cannot be both) */
export function ruleHit(r: Rule, pnl: number | undefined): RuleHit | null {
  if (!r.on || pnl === undefined || !Number.isFinite(pnl)) return null;
  if (r.stop !== null && pnl <= -r.stop) return 'stop';
  if (r.target !== null && pnl >= r.target) return 'target';
  return null;
}

/** "5,000", "₹5000", " 750 " → a number; "" → null (no rule); anything else (or zero, or negative, or huge) → undefined */
export function parseAmount(text: string): number | null | undefined {
  const t = text.replace(/[₹,\s]/g, '');
  if (t === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  const n = Number(t);
  return n > 0 && n <= MAX_RULE_AMOUNT ? n : undefined;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const amount = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= MAX_RULE_AMOUNT ? x : null);

/** anything that was saved (possibly damaged or edited by hand) → a valid rule book */
export function normalizeRules(raw: unknown): RuleBook {
  const out: RuleBook = {};
  if (!isObj(raw)) return out;
  for (const [under, r] of Object.entries(raw)) {
    if (!/^[A-Z0-9&_-]{1,24}$/.test(under) || !isObj(r)) continue;
    const target = amount(r.target);
    const stop = amount(r.stop);
    if (target === null && stop === null) continue;
    out[under] = { on: r.on === true, target, stop };
  }
  return out;
}

export const RULES_KEY = 'hdc.trader.rules.v1';

export function loadRules(storage: StorageLike = defaultStorage()): RuleBook {
  try {
    const raw = storage.getItem(RULES_KEY);
    if (raw) {
      const j: unknown = JSON.parse(raw);
      if (isObj(j) && j.v === 1) return normalizeRules(j.rules);
    }
  } catch {
    /* corrupt or blocked: no rules */
  }
  return {};
}

export function saveRules(book: RuleBook, storage: StorageLike = defaultStorage()): void {
  try {
    storage.setItem(RULES_KEY, JSON.stringify({ v: 1, rules: book }));
  } catch {
    /* storage full or blocked: the rules last until the tab closes */
  }
}
