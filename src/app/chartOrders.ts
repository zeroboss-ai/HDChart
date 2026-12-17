// Orders and positions drawn on the chart: a dashed price line for each open order (paper and live) and a solid one for the entry
// of each position, plus a chip per order that can be cancelled with one click. The lines are only a picture of what the Trade tab
// already knows — nothing here sends or changes an order except the cancel chip, which does exactly what the Trade tab's cancel does.
// (No dragging a line to change an order: a mis-drop on a live order is too costly for a feature this small.)

import type { PriceLineSpec } from '../chart/controller';
import type { PaperBook, PaperOrder, PaperPosition } from '../data/paper';
import type { BrokerOrder, BrokerPosition } from '../../shared/protocol';
import type { SymbolInfo } from '../types';

export const BUY_COLOR = '#2ebd85';
export const SELL_COLOR = '#f6465d';
export const POSITION_COLOR = '#7a8ba8';

export interface OrderChip {
  /** unique within a chart: "paper:P3", "live:GMK0001" */
  key: string;
  kind: 'paper' | 'live';
  /** the order id to cancel */
  id: string;
  side: 'BUY' | 'SELL';
  /** "BUY 3 @ 1,420.00" */
  text: string;
}

export interface ChartOrders {
  lines: PriceLineSpec[];
  chips: OrderChip[];
}

const inr = (n: number): string => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** a broker's trading symbol → the plain ticker ("RELIANCE-EQ" → "RELIANCE"), to find the orders that belong to this chart */
export const plainTicker = (t: string): string => t.trim().toUpperCase().replace(/-(EQ|BE|BL|SM|ST|N1|IL)$/, '');

/** where an open paper order waits: its trigger until the stop is set off, then its limit */
export function paperOrderLevel(o: PaperOrder): number {
  if ((o.type === 'SL' || o.type === 'SL-M') && !o.triggered) return o.trigger ?? o.price;
  return o.price;
}

function paperLabel(o: PaperOrder): string {
  const lv = inr(paperOrderLevel(o));
  if (o.type === 'SL-M') return `${o.side} ${o.qty} stop ${lv}`;
  if (o.type === 'SL') return o.triggered ? `${o.side} ${o.qty} @ ${lv}` : `${o.side} ${o.qty} stop ${lv} → ${inr(o.price)}`;
  return `${o.side} ${o.qty} @ ${lv}`;
}

export function chartOrders(
  sym: Pick<SymbolInfo, 'id' | 'ticker' | 'exchange' | 'kind'> | null | undefined,
  paper: Pick<PaperBook, 'open' | 'position'>,
  live: { orders: BrokerOrder[] | null; positions: BrokerPosition[] | null },
): ChartOrders {
  const out: ChartOrders = { lines: [], chips: [] };
  if (!sym) return out;

  for (const o of paper.open()) {
    if (o.sym !== sym.id) continue;
    const level = paperOrderLevel(o);
    if (!(level > 0)) continue;
    out.lines.push({ id: `ord:paper:${o.id}`, price: level, color: o.side === 'BUY' ? BUY_COLOR : SELL_COLOR, title: `PAPER ${o.type && o.type !== 'LIMIT' ? o.type + ' ' : ''}${o.side} ${o.qty}` });
    out.chips.push({ key: `paper:${o.id}`, kind: 'paper', id: o.id, side: o.side, text: paperLabel(o) });
  }
  const pos: PaperPosition | undefined = paper.position(sym.id);
  if (pos && pos.qty !== 0) out.lines.push({ id: `pos:paper:${sym.id}`, price: pos.avg, color: POSITION_COLOR, title: `PAPER ${pos.qty > 0 ? 'LONG' : 'SHORT'} ${Math.abs(pos.qty)}`, dashed: false });

  // live lists carry the broker's own trading symbol, not our id: match on the plain ticker, and only for NSE / BSE shares (the only thing live orders cover)
  if ((sym.exchange === 'NSE' || sym.exchange === 'BSE') && sym.kind === 'stock') {
    const mine = plainTicker(sym.ticker);
    for (const o of live.orders ?? []) {
      if ((o.state !== 'open' && o.state !== 'partial') || !o.side || plainTicker(o.ticker) !== mine || !(o.price > 0)) continue;
      const left = Math.max(0, o.qty - o.filled);
      out.lines.push({ id: `ord:live:${o.id}`, price: o.price, color: o.side === 'BUY' ? BUY_COLOR : SELL_COLOR, title: `LIVE ${o.side} ${left || o.qty}` });
      out.chips.push({ key: `live:${o.id}`, kind: 'live', id: o.id, side: o.side, text: `LIVE ${o.side} ${left || o.qty} @ ${inr(o.price)}` });
    }
    for (const p of live.positions ?? []) {
      if (p.qty === 0 || plainTicker(p.ticker) !== mine || !(p.avgPrice > 0)) continue;
      out.lines.push({ id: `pos:live:${p.ticker}:${p.product ?? ''}`, price: p.avgPrice, color: POSITION_COLOR, title: `LIVE ${p.qty > 0 ? 'LONG' : 'SHORT'} ${Math.abs(p.qty)}`, dashed: false });
    }
  }
  return out;
}

/** the draft a right-click at `price` makes: a limit order on the near side of the last price, a stop on the far side */
export function draftFor(side: 'BUY' | 'SELL', price: number, last: number | undefined, mode: 'paper' | 'live'): { type: 'LIMIT' | 'SL-M'; label: string } {
  // a BUY above the market (or a SELL below it) is a stop — a breakout or a protective exit. Live orders are limit-only, so it stays a limit there.
  const stop = mode === 'paper' && last !== undefined && (side === 'BUY' ? price > last : price < last);
  return stop ? { type: 'SL-M', label: `${side === 'BUY' ? 'Buy' : 'Sell'} stop at` } : { type: 'LIMIT', label: `${side === 'BUY' ? 'Buy' : 'Sell'} limit at` };
}
