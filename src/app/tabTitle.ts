// Keep the browser tab title updated with the active chart's ticker, live price, direction arrow, and % change
// (matches TradingView's browser tab style right next to the HD Chart favicon logo).

import { effect } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { formatPrice } from '../chart/format';
import { workspace } from '../state/workspace';
import { BRAND } from '../brand';
import { data, useSymbol } from './store';

const MIN_UPDATE_MS = 400;

/** Pure formatter — unit-tested. Example: "NIFTY 25,354.20 ▼ -0.44%" */
export function formatTabTitle(ticker: string | undefined, last: number | undefined, prevClose: number | undefined, precision = 2): string {
  const tk = ticker?.trim();
  if (!tk) return BRAND.name;
  if (last === undefined || !Number.isFinite(last) || last <= 0) return `${tk} · ${BRAND.name}`;
  const px = formatPrice(last, precision);
  if (prevClose === undefined || !Number.isFinite(prevClose) || prevClose <= 0) return `${tk} ${px}`;
  const pct = ((last - prevClose) / prevClose) * 100;
  const arrow = pct > 0 ? '▲' : pct < 0 ? '▼' : '▬';
  const sign = pct > 0 ? '+' : '';
  return `${tk} ${px} ${arrow} ${sign}${pct.toFixed(2)}%`;
}

/** Updates `document.title` continuously from the active chart panel's shared quote stream. */
export function useTabTitle(): void {
  const ws = workspace.value;
  const active = ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0];
  const symId = active?.symbolId;
  const sym = useSymbol(symId);

  useEffect(() => {
    const ticker = sym?.ticker ?? (symId ? (symId.split(':')[1] ?? symId) : undefined);
    const precision = sym?.precision ?? 2;
    let lastWrite = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: string | null = null;

    const apply = (title: string): void => {
      if (document.title !== title) document.title = title;
      lastWrite = Date.now();
    };

    const schedule = (title: string): void => {
      const wait = MIN_UPDATE_MS - (Date.now() - lastWrite);
      if (wait <= 0) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        pending = null;
        apply(title);
      } else {
        pending = title;
        if (!timer) {
          timer = setTimeout(() => {
            timer = null;
            if (pending !== null) {
              const next = pending;
              pending = null;
              apply(next);
            }
          }, wait);
        }
      }
    };

    const cached = symId ? data.hub.lastQuote(symId)?.quote : undefined;
    apply(formatTabTitle(ticker, cached?.last, cached?.prevClose, precision));

    if (!sym) return;
    const h = data.hub.watchQuote(sym);
    const stop = effect(() => {
      const q = h.quote.value;
      if (!q) return;
      schedule(formatTabTitle(sym.ticker, q.last, q.prevClose, sym.precision));
    });

    return () => {
      if (timer) clearTimeout(timer);
      stop();
      h.release();
    };
  }, [symId, sym]);
}
