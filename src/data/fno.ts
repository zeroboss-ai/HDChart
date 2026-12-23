// Futures & options in the app: pure helpers for the option-chain screen (no network, no DOM — unit-tested in fno.test.ts).
// The lists themselves come from the hub (GET /api/in/fno/*, see shared/protocol.ts); every contract is an ordinary symbol id
// ("NFO:NIFTY30DEC2524000CE") that opens a chart, joins a watchlist and streams prices like any other symbol.

import type { ChainRow } from '../../shared/protocol';
import type { SymbolInfo } from '../types';

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** a futures / options contract id (NFO for NSE F&O, BFO for BSE F&O like SENSEX / BANKEX, MCX for commodities) */
export const isContractId = (id: string): boolean => /^(NFO|BFO|MCX):/i.test(id);

/** the underlying inside a contract id: "NFO:NIFTY30DEC2524000CE" → "NIFTY", "MCX:CRUDEOILM15JAN278550CE" → "CRUDEOILM"; null for anything else */
export function underlyingFromId(id: string): string | null {
  const m = /^(?:NFO|BFO|MCX):([A-Z0-9&_-]+?)\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}(?:FUT|\d+(?:\.\d+)?(?:CE|PE))$/i.exec(id.trim());
  return m ? m[1].toUpperCase() : null;
}

export interface ContractParts {
  underlying: string;
  /** ISO date, "2025-12-30" */
  expiry: string;
  strike: number;
  right: 'CE' | 'PE';
}

/** an option id taken apart: "NFO:NIFTY30DEC2524000CE" / "BFO:SENSEX31DEC2680000CE" / "MCX:GOLDM29DEC26146000CE" → underlying, expiry, strike, right */
export function parseContractId(id: string): ContractParts | null {
  const m = /^(?:NFO|BFO|MCX):([A-Z0-9&_-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(\d+(?:\.\d+)?)(CE|PE)$/i.exec(id.trim());
  if (!m) return null;
  const day = Number(m[2]);
  const strike = Number(m[5]);
  if (day < 1 || day > 31 || !Number.isFinite(strike) || strike <= 0) return null;
  const month = MONTH.findIndex((x) => x.toUpperCase() === m[3].toUpperCase()) + 1;
  return { underlying: m[1].toUpperCase(), expiry: `20${m[4]}-${String(month).padStart(2, '0')}-${m[2]}`, strike, right: m[6].toUpperCase() as 'CE' | 'PE' };
}

/** "30 Dec 25" from "2025-12-30" (what an expiry chip says) */
export function expiryShort(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTH[Number(m[2]) - 1] ?? m[2]} ${m[1].slice(2)}`;
}

/** 24000 → "24000", 1252.5 → "1252.5" */
export const strikeLabel = (n: number): string => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

/** what the contract is on: the underlying's name for a contract symbol, the ticker for an index or a share, otherwise nothing (no chain for it) */
export function underlyingOf(sym: Pick<SymbolInfo, 'exchange' | 'kind' | 'ticker' | 'meta'> | null | undefined): string | null {
  if (!sym) return null;
  const u = sym.meta?.underlying;
  if (typeof u === 'string' && u) return u;
  if ((sym.exchange === 'NSE' || sym.exchange === 'BSE') && (sym.kind === 'stock' || sym.kind === 'index')) return sym.ticker;
  return null;
}

/** the row whose strike is nearest to `price` (the lower one on a tie); -1 when there is no price or no rows */
export function nearestStrike(rows: readonly ChainRow[], price: number | undefined): number {
  if (price === undefined || !Number.isFinite(price) || price <= 0 || rows.length === 0) return -1;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const d = Math.abs(rows[i].strike - price);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * Which strikes get live prices. The hub lets one connection hold only so many live prices at once (60 by default, shared with the chart and the
 * watchlist), so only the strikes around the money are streamed — `span` on each side of `centre`. The rest show "·" until picked.
 */
export function liveWindow(rowCount: number, centre: number, span: number): { from: number; to: number } {
  if (rowCount <= 0) return { from: 0, to: -1 };
  const c = Math.min(rowCount - 1, Math.max(0, centre));
  const s = Math.max(0, Math.floor(span));
  return { from: Math.max(0, c - s), to: Math.min(rowCount - 1, c + s) };
}

/**
 * The centre only moves when the price has really left the middle of the window (so a price wobbling between two strikes does not
 * subscribe and unsubscribe all the time). `nearest` = the row nearest the price now; -1 = unknown → keep the centre.
 */
export function nextCentre(current: number, nearest: number, span: number): number {
  if (nearest < 0) return current;
  if (current < 0) return nearest;
  const slack = Math.max(1, Math.floor(span / 2));
  return Math.abs(nearest - current) > slack ? nearest : current;
}

/** one contract's price per lot (lot × price), when both are known — the money a long position in it ties up. Rounded to paise. */
export function perLot(price: number | undefined, lot: number | undefined): number | undefined {
  if (price === undefined || lot === undefined || !Number.isFinite(price) || !Number.isFinite(lot) || price <= 0 || lot <= 0) return undefined;
  return Math.round(price * lot * 100) / 100;
}

/** The ids to stream: the window's calls and puts, the future, the picked contract and the cash price — each once. */
export function liveIds(rows: readonly ChainRow[], win: { from: number; to: number }, extras: ReadonlyArray<string | undefined>): string[] {
  const out = new Set<string>();
  for (let i = win.from; i <= win.to; i++) {
    const r = rows[i];
    if (!r) continue;
    if (r.ce) out.add(r.ce.id);
    if (r.pe) out.add(r.pe.id);
  }
  for (const e of extras) if (e) out.add(e);
  return [...out];
}
