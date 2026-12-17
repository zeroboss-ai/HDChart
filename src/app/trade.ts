// Trading state for the Trade tab: the paper book, the live (broker) status and lists, and the small runtime that keeps paper orders
// moving. Nothing here renders. Live trading is never remembered between visits: every visit starts in Paper mode.

import { signal } from '@preact/signals';
import type { BrokerOrder, BrokerPosition, TradeStatus } from '../../shared/protocol';
import { HubHttpError } from '../data/connect';
import { PaperBook, type PaperOrder, type PaperOrderType } from '../data/paper';
import { ProxyStore, TradeApi } from '../data/tradeApi';
import { data, ensureSymbol, mobileDraw, sideTab, toast } from './store';
import type { SymbolInfo } from '../types';

export const paperBook = new PaperBook();
/** bumps whenever the paper book changes, so components that read it re-render */
export const paperTick = signal(0);
paperBook.onChange(() => paperTick.value++);

export const tradeApi = new TradeApi(data.india.client);
export const proxyStore = new ProxyStore();

export type TradeMode = 'paper' | 'live';
/** always starts as paper: a visit never begins in live mode */
export const tradeMode = signal<TradeMode>('paper');

export const tradeStatus = signal<TradeStatus | null>(null);
/** why the status could not be read ("not connected" is a normal state, not an error) */
export const tradeStatusNote = signal<'none' | 'not_connected' | 'error'>('none');
export const liveOrders = signal<BrokerOrder[] | null>(null);
export const livePositions = signal<BrokerPosition[] | null>(null);
export const liveListError = signal<string | null>(null);

/** last known price per symbol id, from the quote streams the paper runtime and the ticket watch */
export const lastPrices = signal<Record<string, number>>({});
export function setLastPrice(sym: string, price: number): void {
  if (!Number.isFinite(price) || price <= 0 || lastPrices.peek()[sym] === price) return;
  lastPrices.value = { ...lastPrices.peek(), [sym]: price };
}

/**
 * Can a ticket be filled in for this symbol? Paper covers any priced symbol except indices, demo symbols and futures; Live covers NSE and
 * BSE shares and NSE options. An index cannot be bought itself (trade an option of it) and futures are chart-only for now.
 */
export function canTrade(sym: SymbolInfo | null | undefined, mode: TradeMode): boolean {
  if (!sym) return false;
  if (sym.kind === 'future' || sym.kind === 'index' || sym.kind === 'sim') return false;
  if (sym.kind === 'option') return mode === 'paper' || sym.exchange === 'NFO';
  return mode === 'paper' || (sym.kind === 'stock' && (sym.exchange === 'NSE' || sym.exchange === 'BSE'));
}

/** "75" for shares and units; "1 lot (75)" / "3 lots (225)" for an option with a known lot */
export const qtyLabel = (units: number, lot?: number): string => (lot && lot > 1 && units % lot === 0 ? `${units / lot} lot${units / lot === 1 ? '' : 's'} (${units})` : String(units));

/** an option's lot (units in one lot) and strike, from the symbol's facts; undefined for anything else or while they are unknown */
export function optionFacts(sym: SymbolInfo | null | undefined): { lot: number; strike: number } | undefined {
  if (!sym || sym.kind !== 'option') return undefined;
  const lot = Number(sym.meta?.lot);
  const strike = Number(sym.meta?.strike);
  return Number.isInteger(lot) && lot >= 1 && Number.isFinite(strike) && strike > 0 ? { lot, strike } : undefined;
}

/** A ticket to be filled in for the visitor — from the chart's right-click menu. The ticket takes it once and clears it. */
export interface OrderDraft {
  symId: string;
  side: 'BUY' | 'SELL';
  /** with `price` omitted (the chart's Buy / Sell buttons) the ticket only takes the side and keeps its own type and price */
  type?: PaperOrderType;
  /** the limit price (LIMIT) or the trigger (SL-M) */
  price?: number;
}
export const orderDraft = signal<OrderDraft | null>(null);

/** Open the Trade tab with a ticket filled in. Nothing is sent: the visitor still presses the button (and, for Live, reviews first). */
export function draftOrder(d: OrderDraft): void {
  orderDraft.value = d;
  sideTab.value = 'trade';
  mobileDraw.value = false;
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong.');

// ------------------------------------------------------------------------------------------------ live status

let statusSeq = 0;
export async function refreshTradeStatus(): Promise<TradeStatus | null> {
  const my = ++statusSeq;
  try {
    const s = await tradeApi.status();
    if (my === statusSeq) {
      tradeStatus.value = s;
      tradeStatusNote.value = 'none';
    }
    return s;
  } catch (e) {
    if (my === statusSeq) {
      tradeStatus.value = null;
      tradeStatusNote.value = e instanceof HubHttpError && e.status === 401 ? 'not_connected' : 'error';
    }
    return null;
  }
}

export async function refreshLiveLists(): Promise<void> {
  const [o, p] = await Promise.allSettled([tradeApi.orders(), tradeApi.positions()]);
  if (o.status === 'fulfilled') liveOrders.value = o.value;
  if (p.status === 'fulfilled') livePositions.value = p.value;
  const fail = o.status === 'rejected' ? o.reason : p.status === 'rejected' ? p.reason : null;
  liveListError.value = fail ? errText(fail) : null;
}

/**
 * After a broker sign-in: put the saved static-IP proxy back on the hub (it lives in the hub's memory only) and check it, so the
 * visitor starts from "ready" rather than from a blank form. It never arms live trading — that is always a deliberate step.
 */
let restoring: Promise<void> | null = null;
export function restoreSavedProxy(): Promise<void> {
  if (restoring) return restoring; // the tab opening and the sign-in finishing can both ask at once
  const s = tradeStatus.peek();
  if (!s || !s.enabled || !s.supported || s.proxy) return Promise.resolve();
  const saved = proxyStore.load();
  if (!saved) return Promise.resolve();
  restoring = (async () => {
    try {
      await tradeApi.setProxy(saved);
      await tradeApi.checkIp();
    } catch {
      /* the Live setup shows the real state; a failed restore must not be loud */
    }
    await refreshTradeStatus();
  })().finally(() => {
    restoring = null;
  });
  return restoring;
}

/** forget everything live when the broker session ends */
export function clearLiveState(): void {
  tradeStatus.value = null;
  tradeStatusNote.value = 'not_connected';
  liveOrders.value = null;
  livePositions.value = null;
  liveListError.value = null;
  if (tradeMode.peek() === 'live') tradeMode.value = 'paper';
}

// ------------------------------------------------------------------------------------------------ paper runtime

const fmtMoney = (n: number): string => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

function announce(o: PaperOrder): void {
  const t = o.sym.split(':')[1] ?? o.sym;
  toast(`Paper order filled`, `${o.side} ${o.qty} ${t} @ ₹${fmtMoney(o.fillPrice ?? o.price)}`, 'info', 5000);
}

/**
 * Keeps every symbol that has an open paper order or a paper position subscribed to its quote stream, so a resting order can fill
 * and positions show a live profit — even when that symbol is not on a chart. Call once; returns the stop function.
 */
export function startPaperRuntime(): () => void {
  const subs = new Map<string, () => void>();
  let stopped = false;
  const sync = (): void => {
    const want = new Set(paperBook.watching());
    for (const [id, off] of [...subs]) {
      if (!want.has(id)) {
        off();
        subs.delete(id);
      }
    }
    for (const id of want) {
      if (subs.has(id)) continue;
      subs.set(id, () => {}); // reserve the slot while the symbol resolves
      void ensureSymbol(id).then((sym) => {
        if (stopped || !sym || !subs.has(id)) return;
        let off: () => void;
        try {
          off = data.registry.providerForSymbol(sym).subscribeQuote(sym, (q) => {
            setLastPrice(id, q.last);
            for (const f of paperBook.onPrice(id, q.last)) announce(f);
          });
        } catch {
          subs.delete(id);
          return;
        }
        subs.set(id, off);
      });
    }
  };
  const un = paperBook.onChange(sync);
  sync();
  return () => {
    stopped = true;
    un();
    for (const off of subs.values()) off();
    subs.clear();
  };
}
