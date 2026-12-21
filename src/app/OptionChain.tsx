// The option chain: pick an underlying (NIFTY, RELIANCE …), pick an expiry, see every strike with its call and put price, tap a
// contract to open its chart or add it to the watchlist. The lists come from the connected broker (through the hub); prices stream
// only for the strikes around the money, because one connection holds a limited number of live prices (see data/fno.ts).
// Open interest (OI) comes from the broker's quote call as a snapshot the screen refreshes now and then — see data/oi.ts and OiPanels.tsx.
// Options can be bought and sold from here (Paper by default; Live after the setup in the Trade tab) through the order sheet; futures can be charted and
// watched but not ordered.

import { useEffect, useRef, useState } from 'preact/hooks';
import { ChevronLeft, Crosshair, Info, Minus, Plus, ShoppingBasket, Star, X } from 'lucide-preact';
import type { ChainLeg, ChainRow, FnoChain } from '../../shared/protocol';
import { formatPct, formatPrice } from '../chart/format';
import { expiryShort, liveIds, liveWindow, nearestStrike, nextCentre, perLot, strikeLabel, underlyingOf } from '../data/fno';
import { barMax, byStrike, clockLabel, maxPain as maxPainOf, peakStrike } from '../data/oi';
import { isWatched, toggleWatch, workspace } from '../state/workspace';
import { chainTarget, data, dialog, panelById, pickSymbol, sideTab, toast, useSymbol } from './store';
import { OrderSheet, TradePanel } from './Trade.tsx';
import { errText, paperBook, refreshLiveLists, refreshTradeStatus, tradeApi, tradeMode, tradeStatus } from './trade';
import { Trouble, Underlyings, problemOf, useOiFeed, useOiUnit, type Problem } from './fnoShared';
import { OiCell, OiChart, OiChartControls, OiSummary, oiBaselineNote, type OiMode } from './OiPanels';
import { Dialog } from './ui';

export type Side = 'CE' | 'PE' | 'FUT';
export interface Pick {
  id: string;
  side: Side;
  strike?: number;
  lot: number;
}
export interface Px {
  ltp: number;
  pc?: number;
}
export interface BasketLeg {
  id: string;
  side: 'BUY' | 'SELL';
  right: 'CE' | 'PE';
  strike: number;
  lot: number;
  lots: number;
}
const DEFAULT_SPAN = 6;
const BASKET_LOT_OPTS = [1, 2, 3, 4, 5, 10] as const;
const roundTick = (n: number, tick = 0.05): number => Number((Math.round(n / tick) * tick).toFixed(2));
const legSymbol = (id: string, under: string, expiry: string, strike: number, right: 'CE' | 'PE'): string => {
  const after = id.split(':')[1];
  if (after && after.length <= 28) return after;
  return `${under} ${expiryShort(expiry)} ${strikeLabel(strike)} ${right}`;
};

/** Shared Basket Mode state & execution popup used by BOTH the Option Chain tab/dialog AND Trader Mode's Option Chain panel. */
export function useBasket(chain: { underlying: string; expiry: string } | null, pxOf: (id: string, strike: number, right: 'CE' | 'PE') => Px | undefined) {
  const [basketMode, setBasketMode] = useState(false);
  const [basket, setBasket] = useState<Map<string, BasketLeg>>(() => new Map());
  const [basketOpen, setBasketOpen] = useState(false);
  const [basketProduct, setBasketProduct] = useState<'DELIVERY' | 'INTRADAY'>('DELIVERY');
  const [basketType, setBasketType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [basketLimits, setBasketLimits] = useState<Record<string, string>>({});
  const [executing, setExecuting] = useState(false);

  const resetBasket = (): void => {
    setBasket(new Map());
    setBasketOpen(false);
    setBasketLimits({});
  };
  const toggleBasketLeg = (leg: ChainLeg, right: 'CE' | 'PE', strike: number, orderSide: 'BUY' | 'SELL'): void => {
    setBasket((prev) => {
      const next = new Map(prev);
      const cur = next.get(leg.id);
      if (cur && cur.side === orderSide) next.delete(leg.id);
      else next.set(leg.id, { id: leg.id, side: orderSide, right, strike, lot: leg.lot, lots: cur?.lots ?? 1 });
      return next;
    });
  };
  const setBasketLots = (id: string, lots: number): void => {
    setBasket((prev) => {
      const cur = prev.get(id);
      if (!cur) return prev;
      const next = new Map(prev);
      next.set(id, { ...cur, lots: Math.max(1, Math.floor(lots)) });
      return next;
    });
  };
  const removeBasketLeg = (id: string): void => {
    setBasket((prev) => {
      const next = new Map(prev);
      next.delete(id);
      if (next.size === 0) setBasketOpen(false);
      return next;
    });
    setBasketLimits((prev) => {
      if (!(id in prev)) return prev;
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  };
  const basketList = [...basket.values()];
  // BUY legs first for hedge margin benefit, then SELL legs
  const basketOrdered = [...basketList].sort((a, b) => (a.side === b.side ? a.strike - b.strike : a.side === 'BUY' ? -1 : 1));
  const basketBuyCount = basketList.filter((l) => l.side === 'BUY').length;
  const basketSellCount = basketList.filter((l) => l.side === 'SELL').length;

  const seedBasketLimits = (legs: BasketLeg[]): void => {
    setBasketLimits((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const l of legs) {
        if (next[l.id] !== undefined && next[l.id] !== '') continue;
        const ltp = pxOf(l.id, l.strike, l.right)?.ltp;
        if (ltp && ltp > 0) {
          next[l.id] = roundTick(ltp).toFixed(2);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };
  const openBasketPopup = (): void => {
    if (basketList.length === 0) return;
    if (basketType === 'LIMIT') seedBasketLimits(basketOrdered);
    setBasketOpen(true);
  };
  const switchBasketType = (next: 'MARKET' | 'LIMIT'): void => {
    setBasketType(next);
    if (next === 'LIMIT') seedBasketLimits(basketOrdered);
  };
  const limitValueOf = (l: BasketLeg): string => {
    const raw = basketLimits[l.id];
    if (raw !== undefined) return raw;
    const ltp = pxOf(l.id, l.strike, l.right)?.ltp;
    return ltp && ltp > 0 ? roundTick(ltp).toFixed(2) : '';
  };

  useEffect(() => {
    if (!basketOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setBasketOpen(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [basketOpen]);

  const executeBasket = async (): Promise<void> => {
    if (basketOrdered.length === 0 || executing) return;
    const activeMode = tradeMode.value;
    if (activeMode === 'paper') {
      const items = [];
      for (const l of basketOrdered) {
        const ltp = pxOf(l.id, l.strike, l.right)?.ltp;
        let orderPx = 0;
        if (basketType === 'LIMIT') {
          const parsed = Number(limitValueOf(l));
          if (!Number.isFinite(parsed) || parsed <= 0) {
            toast('Enter limit price', `${strikeLabel(l.strike)} ${l.right}: limit price must be above 0.`, 'warn', 6000);
            return;
          }
          orderPx = roundTick(parsed);
        }
        items.push({
          req: { sym: l.id, side: l.side, qty: l.lots * l.lot, price: orderPx, product: basketProduct, type: basketType, lot: l.lot, mpx: l.strike },
          last: ltp,
        });
      }
      const r = paperBook.placeMany(items);
      if (r.ok) {
        toast('Basket executed (Paper)', `${basketOrdered.length} leg${basketOrdered.length === 1 ? '' : 's'} ${basketType === 'LIMIT' ? 'placed' : 'filled'} (${basketBuyCount}B · ${basketSellCount}S)`, 'info', 6000);
        resetBasket();
      } else {
        toast('Basket refused (Paper)', r.message, 'warn', 8000);
      }
      return;
    }
    setExecuting(true);
    try {
      const st = await refreshTradeStatus();
      if (!st?.enabled) {
        toast('Live trading unavailable', 'Live orders are switched off on this server.', 'warn', 8000);
        return;
      }
      if (!st.networkReady) {
        toast('Static IP required', st.networkMessage ?? 'Configure your static IP in Connect.', 'warn', 8000);
        return;
      }
      if (!st.armed) await tradeApi.arm(true, true);
      const okIds: string[] = [];
      const errors: string[] = [];
      for (const l of basketOrdered) {
        let sendPx: number | undefined;
        if (basketType === 'LIMIT') {
          const parsed = Number(limitValueOf(l));
          if (!Number.isFinite(parsed) || parsed <= 0) {
            errors.push(`${strikeLabel(l.strike)} ${l.right}: invalid limit price`);
            continue;
          }
          sendPx = roundTick(parsed);
        } else {
          const ltp = pxOf(l.id, l.strike, l.right)?.ltp;
          if (!ltp || !(ltp > 0)) {
            errors.push(`${strikeLabel(l.strike)} ${l.right}: no price`);
            continue;
          }
          sendPx = roundTick(ltp);
        }
        try {
          await tradeApi.place({ sym: l.id, side: l.side, qty: l.lots * l.lot, price: sendPx, product: basketProduct });
          okIds.push(l.id);
        } catch (e) {
          errors.push(`${strikeLabel(l.strike)} ${l.right}: ${errText(e)}`);
        }
      }
      if (okIds.length > 0) {
        setBasket((prev) => {
          const next = new Map(prev);
          for (const id of okIds) next.delete(id);
          return next;
        });
        void refreshLiveLists();
      }
      if (errors.length === 0) {
        toast('Basket executed (Live)', `${okIds.length} leg${okIds.length === 1 ? '' : 's'} sent to broker (BUY first)`, 'info', 8000);
        setBasketOpen(false);
        setBasketLimits({});
      } else {
        toast(`Basket: ${okIds.length} sent, ${errors.length} failed`, errors.join(' · '), 'warn', 10000);
      }
    } catch (e) {
      toast('Basket failed', errText(e), 'error', 8000);
    } finally {
      setExecuting(false);
      void refreshTradeStatus();
    }
  };

  const renderBar = () =>
    basketList.length > 0 ? (
      <div class="oc-basket-bar" data-testid="chain-basket-bar">
        <div class="oc-bb-icon" aria-hidden="true">
          <ShoppingBasket size={16} />
        </div>
        <div class="oc-bb-info">
          <div class="t">
            {basketList.length} Leg{basketList.length === 1 ? '' : 's'} Selected ({basketBuyCount}B · {basketSellCount}S)
            <span class={`tm-pill sm ${tradeMode.value}`}>{tradeMode.value === 'live' ? 'LIVE' : 'PAPER'}</span>
          </div>
          <div class="d">BUY legs execute first for hedge margin</div>
        </div>
        <div class="oc-bb-acts">
          <button type="button" class="btn sm" data-testid="chain-basket-clear" disabled={executing} onClick={resetBasket}>
            Clear
          </button>
          <button type="button" class="btn oc-bb-exec" data-testid="chain-basket-exec" disabled={executing} onClick={openBasketPopup}>
            {executing ? 'Executing…' : 'Execute Basket'}
          </button>
        </div>
      </div>
    ) : null;

  const renderPopup = () =>
    basketOpen && basketOrdered.length > 0 && chain ? (
      <div class="side-pop oc-basket-pop" role="dialog" aria-label="Basket Order Execution" data-testid="basket-exec-pop">
        <div class="sp-head">
          <div class="sp-title-wrap">
            <div class="sp-title">
              <ShoppingBasket size={15} class="sp-basket-ic" />
              <span>Basket Order Execution</span>
            </div>
            <div class="sp-sub">BUY legs execute first for hedge margin benefit.</div>
          </div>
          <button type="button" class="ibtn sp-close" aria-label="Close" data-testid="basket-pop-close" onClick={() => setBasketOpen(false)}>
            <X size={16} />
          </button>
        </div>

        <div class="sp-controls">
          <label class="sp-field">
            <span>Product</span>
            <select
              class="select"
              value={basketProduct}
              data-testid="basket-product"
              onChange={(e) => setBasketProduct((e.currentTarget as HTMLSelectElement).value as 'DELIVERY' | 'INTRADAY')}
            >
              <option value="DELIVERY">NRML</option>
              <option value="INTRADAY">MIS</option>
            </select>
          </label>
          <div class="sp-field">
            <span>Order Type</span>
            <div class="sp-type-seg" role="group" aria-label="Order Type">
              <button
                type="button"
                class={basketType === 'MARKET' ? 'on' : ''}
                aria-pressed={basketType === 'MARKET'}
                data-testid="basket-type-mkt"
                onClick={() => switchBasketType('MARKET')}
              >
                MKT
              </button>
              <button
                type="button"
                class={basketType === 'LIMIT' ? 'on' : ''}
                aria-pressed={basketType === 'LIMIT'}
                data-testid="basket-type-limit"
                onClick={() => switchBasketType('LIMIT')}
              >
                L
              </button>
            </div>
          </div>
        </div>

        {tradeMode.value === 'live' && basketType === 'MARKET' ? (
          <div class="sp-note">Live MKT sends marketable limit at LTP (broker API requires limit orders).</div>
        ) : null}

        <div class="sp-legs">
          {basketOrdered.map((l) => {
            const ltp = pxOf(l.id, l.strike, l.right)?.ltp;
            const symTxt = legSymbol(l.id, chain.underlying, chain.expiry, l.strike, l.right);
            return (
              <div key={l.id} class="sp-leg" data-testid={`basket-leg-${l.id}`}>
                <div class="sp-leg-main">
                  <div class="sp-leg-info">
                    <div class="sp-leg-top">
                      <span class={`sp-side ${l.side === 'BUY' ? 'buy' : 'sell'}`}>{l.side}</span>
                      <span class="sp-sym">{symTxt}</span>
                    </div>
                    <div class="sp-leg-sub num">
                      LTP {ltp !== undefined ? `₹${formatPrice(ltp, 2)}` : '·'} · {l.lots} Lot{l.lots === 1 ? '' : 's'} ({l.lots * l.lot} qty)
                    </div>
                  </div>
                  <div class="sp-leg-acts">
                    <div class="sp-stepper">
                      <button
                        type="button"
                        class="sp-step"
                        aria-label={`Decrease lots for ${symTxt}`}
                        disabled={l.lots <= 1 || executing}
                        data-testid={`basket-dec-${l.id}`}
                        onClick={() => setBasketLots(l.id, l.lots - 1)}
                      >
                        <Minus size={12} />
                      </button>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        class="sp-lots-in num"
                        value={String(l.lots)}
                        aria-label={`Lots for ${symTxt}`}
                        data-testid={`basket-qty-${l.id}`}
                        disabled={executing}
                        onInput={(e) => {
                          const v = Math.floor(Number((e.currentTarget as HTMLInputElement).value));
                          if (Number.isFinite(v) && v >= 1) setBasketLots(l.id, v);
                        }}
                      />
                      <button
                        type="button"
                        class="sp-step"
                        aria-label={`Increase lots for ${symTxt}`}
                        disabled={executing}
                        data-testid={`basket-inc-${l.id}`}
                        onClick={() => setBasketLots(l.id, l.lots + 1)}
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                    <button
                      type="button"
                      class="ibtn sp-rm"
                      aria-label={`Remove ${symTxt}`}
                      disabled={executing}
                      data-testid={`basket-rm-${l.id}`}
                      onClick={() => removeBasketLeg(l.id)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
                {basketType === 'LIMIT' ? (
                  <div class="sp-limit-row">
                    <label for={`lim-${l.id}`}>Limit Price ₹</label>
                    <input
                      id={`lim-${l.id}`}
                      type="number"
                      step="0.05"
                      min="0.05"
                      class="input sp-limit-in num"
                      value={limitValueOf(l)}
                      data-testid={`basket-limit-${l.id}`}
                      disabled={executing}
                      onInput={(e) => setBasketLimits((prev) => ({ ...prev, [l.id]: (e.currentTarget as HTMLInputElement).value }))}
                    />
                    {ltp && ltp > 0 ? (
                      <button
                        type="button"
                        class="btn sm sp-ltp-btn"
                        onClick={() => setBasketLimits((prev) => ({ ...prev, [l.id]: roundTick(ltp).toFixed(2) }))}
                      >
                        LTP
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        <div class="sp-foot">
          <button type="button" class="btn sp-clear" disabled={executing} data-testid="basket-clear-all" onClick={resetBasket}>
            Clear All
          </button>
          <button
            type="button"
            class="btn sp-place"
            disabled={executing}
            data-testid="basket-place-all"
            onClick={() => void executeBasket()}
          >
            {executing
              ? 'Placing Orders…'
              : `Place All ${basketOrdered.length} ${tradeMode.value === 'live' ? 'Live' : 'Paper'} Order${basketOrdered.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    ) : null;

  return {
    basketMode,
    setBasketMode,
    basket,
    basketList,
    toggleBasketLeg,
    setBasketLots,
    resetBasket,
    renderBar,
    renderPopup,
  };
}

export function Cell({
  leg,
  side,
  strike,
  px,
  itm,
  picked,
  onPick,
  basketMode = false,
  basketLeg,
  onToggleBasket,
  onSetLots,
}: {
  leg: ChainLeg | undefined;
  side: 'CE' | 'PE';
  strike: number;
  px: Px | undefined;
  itm: boolean;
  picked: boolean;
  onPick: (p: Pick) => void;
  basketMode?: boolean;
  basketLeg?: BasketLeg;
  onToggleBasket?: (leg: ChainLeg, side: 'CE' | 'PE', strike: number, orderSide: 'BUY' | 'SELL') => void;
  onSetLots?: (id: string, lots: number) => void;
}) {
  if (!leg) return <div class={`oc-cell ${side.toLowerCase()} none`} aria-hidden="true" />;
  const pct = px && px.pc ? ((px.ltp - px.pc) / px.pc) * 100 : undefined;
  if (basketMode && onToggleBasket) {
    const isB = basketLeg?.side === 'BUY';
    const isS = basketLeg?.side === 'SELL';
    return (
      <div class={`oc-cell oc-bcell ${side.toLowerCase()}${itm ? ' itm' : ''}${basketLeg ? ' has-leg' : ''}`} data-testid={`oc-cell-${leg.id}`}>
        <div class="oc-btop">
          <div class="oc-bpx">
            <span class="p">{px ? formatPrice(px.ltp, 2) : '·'}</span>
            {pct !== undefined ? <span class={`c ${pct >= 0 ? 'up' : 'down'}`}>{formatPct(pct)}</span> : null}
          </div>
          <div class="oc-bs">
            <button
              type="button"
              class={`oc-bs-btn b${isB ? ' on' : ''}`}
              aria-pressed={isB}
              aria-label={`Buy ${strikeLabel(strike)} ${side}`}
              data-testid={`oc-b-${leg.id}`}
              onClick={() => onToggleBasket(leg, side, strike, 'BUY')}
            >
              B
            </button>
            <button
              type="button"
              class={`oc-bs-btn s${isS ? ' on' : ''}`}
              aria-pressed={isS}
              aria-label={`Sell ${strikeLabel(strike)} ${side}`}
              data-testid={`oc-s-${leg.id}`}
              onClick={() => onToggleBasket(leg, side, strike, 'SELL')}
            >
              S
            </button>
          </div>
        </div>
        {basketLeg && onSetLots ? (
          <label class="oc-blots">
            <span>Lots</span>
            <select
              value={String(basketLeg.lots)}
              aria-label={`Lots for ${strikeLabel(strike)} ${side}`}
              data-testid={`oc-lots-${leg.id}`}
              onChange={(e) => onSetLots(leg.id, Number((e.currentTarget as HTMLSelectElement).value) || 1)}
            >
              {BASKET_LOT_OPTS.map((n) => (
                <option key={n} value={String(n)}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
    );
  }
  return (
    <button
      class={`oc-cell ${side.toLowerCase()}${itm ? ' itm' : ''}${picked ? ' sel' : ''}`}
      data-testid={`oc-cell-${leg.id}`}
      aria-label={`${strikeLabel(strike)} ${side}${px ? `, ${formatPrice(px.ltp, 2)}` : ', price not streaming'}`}
      aria-pressed={picked}
      onClick={() => onPick({ id: leg.id, side, strike, lot: leg.lot })}
    >
      <span class="p">{px ? formatPrice(px.ltp, 2) : '·'}</span>
      {pct !== undefined ? <span class={`c ${pct >= 0 ? 'up' : 'down'}`}>{formatPct(pct)}</span> : null}
    </button>
  );
}

function Chain({ underlying, onBack, onOpenOrders, embedded = false }: { underlying: string; onBack: () => void; onOpenOrders?: () => void; embedded?: boolean }) {
  const client = data.india.client;
  const [expiry, setExpiry] = useState<string | undefined>(undefined);
  const [chain, setChain] = useState<FnoChain | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pick, setPick] = useState<Pick | null>(null);
  const [span, setSpan] = useState<number>(DEFAULT_SPAN);
  const [centre, setCentre] = useState(-1);
  const [limited, setLimited] = useState(false);
  const [, bump] = useState(0);
  // open interest
  const [view, setView] = useState<'chain' | 'oi'>('chain');
  const [sheet, setSheet] = useState<'BUY' | 'SELL' | null>(null); // the order sheet (Buy or Sell the picked contract)
  const [noteOpen, setNoteOpen] = useState(false); // phone only: the long notes live behind the (i) button so the table gets the screen
  const [unit, setUnit] = useOiUnit();
  const [mode, setMode] = useState<OiMode>('change');
  const [drawn, setDrawn] = useState(20);

  const prices = useRef(new Map<string, Px>());
  const subs = useRef(new Map<string, () => void>());
  const denied = useRef(new Set<string>());
  const centreRef = useRef(-1);
  const rowsRef = useRef<ChainRow[]>([]);
  const spanRef = useRef<number>(DEFAULT_SPAN);
  const refresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrolled = useRef(false);
  const tableRef = useRef<HTMLDivElement>(null);
  const ws = workspace.value;

  spanRef.current = span;
  rowsRef.current = chain?.rows ?? [];
  const centreId = chain ? (chain.spot ?? chain.fut?.id) : undefined; // the price that finds the money strike (a future's price is close enough for that)

  const resetRef = useRef<() => void>(() => {});
  // ---- load the chain (again for another expiry)
  useEffect(() => {
    let live = true;
    setProblem(null);
    setChain(null);
    resetRef.current();
    setPick(null);
    setSheet(null);
    scrolled.current = false;
    centreRef.current = -1;
    setCentre(-1);
    prices.current.clear();
    denied.current.clear();
    client.fnoChain(underlying, expiry).then(
      (c) => {
        if (live) setChain(c); // (the expiry the hub chose is read from the chain itself — setting it here would load the chain twice)
      },
      (e) => live && setProblem(problemOf(e)),
    );
    return () => {
      live = false;
    };
  }, [underlying, expiry, attempt]);

  // ---- open interest: a snapshot, asked once the underlying's price is known and then every ~45 s (see fnoShared.tsx)
  const centrePx = centreId ? prices.current.get(centreId)?.ltp : undefined;
  const { oi, problem: oiProblem, retry: oiRetry } = useOiFeed(chain, () => (centreId ? prices.current.get(centreId)?.ltp : undefined), centrePx !== undefined);

  const redraw = (): void => {
    if (refresh.current) return;
    refresh.current = setTimeout(() => {
      refresh.current = null;
      bump((n) => n + 1);
    }, 200);
  };

  const noteCentrePrice = (px: number): void => {
    const c = nextCentre(centreRef.current, nearestStrike(rowsRef.current, px), spanRef.current);
    if (c !== centreRef.current) {
      centreRef.current = c;
      setCentre(c);
    }
  };

  // a first price right away over REST, so the window is in the right place before the first tick arrives
  useEffect(() => {
    if (!chain || !centreId) return;
    let live = true;
    client.json<{ ltp: number }>(`/api/in/quote?sym=${encodeURIComponent(centreId)}`).then(
      (r) => {
        if (!live || !Number.isFinite(r.ltp) || r.ltp <= 0) return;
        if (!prices.current.has(centreId)) prices.current.set(centreId, { ltp: r.ltp });
        noteCentrePrice(r.ltp);
        redraw();
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [chain, centreId]);

  // ---- which strikes stream
  const rows = chain?.rows ?? [];
  const eff = centre >= 0 ? centre : Math.floor(rows.length / 2);
  const win = liveWindow(rows.length, eff, span);
  const wanted = chain ? liveIds(rows, win, [chain.spot, chain.fut?.id, pick?.id]) : [];
  const wantedKey = wanted.join('|');

  useEffect(() => {
    const want = new Set(wanted.filter((id) => !denied.current.has(id)));
    // stop the ones that left the window first, so their slots are free for the new ones
    for (const [id, off] of [...subs.current]) {
      if (!want.has(id)) {
        off();
        subs.current.delete(id);
      }
    }
    for (const id of want) {
      if (subs.current.has(id)) continue;
      subs.current.set(
        id,
        client.subscribeTicks(id, (t) => {
          prices.current.set(id, { ltp: t.ltp, pc: t.pc });
          if (id === centreId) noteCentrePrice(t.ltp);
          redraw();
        }),
      );
    }
  }, [wantedKey]);

  useEffect(
    () => () => {
      for (const off of subs.current.values()) off();
      subs.current.clear();
      if (refresh.current) clearTimeout(refresh.current);
    },
    [],
  );

  // the connection holds only so many live prices at once (shared with the chart and the watchlist): when the hub says no, stream fewer strikes
  useEffect(
    () =>
      client.onHubError((e) => {
        if (e.code !== 'sub_limit' || !e.id) return;
        const off = subs.current.get(e.id);
        if (!off) return;
        off();
        subs.current.delete(e.id);
        denied.current.add(e.id);
        setLimited(true);
        if (spanRef.current > 2) {
          denied.current.clear();
          const next = Math.max(2, Math.floor(spanRef.current * 0.6));
          spanRef.current = next;
          setSpan(next);
        }
      }),
    [],
  );

  // scroll the money strike into the middle once, when its price is first known
  const spotPx = chain?.spot ? prices.current.get(chain.spot) : undefined;
  const atm = nearestStrike(rows, spotPx?.ltp);
  useEffect(() => {
    if (scrolled.current || atm < 0) return;
    const el = tableRef.current?.querySelector<HTMLElement>('[data-atm="1"]');
    if (!el) return;
    scrolled.current = true;
    el.scrollIntoView({ block: 'center' });
  }, [atm, chain]);

  // the chart and the table share one scrolling box: show the chart from its top (its price label is up there), and put the money strike back in the middle of the table
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    const box = tableRef.current;
    if (!box) return;
    if (view === 'oi') box.scrollTop = 0;
    else box.querySelector<HTMLElement>('[data-atm="1"]')?.scrollIntoView({ block: 'center' });
  }, [view]);

  const lot = chain?.fut?.lot ?? rows.find((r) => r.ce)?.ce?.lot;
  const oiRows = byStrike(oi);
  const oiMax = oi ? barMax(oi.rows, 'oi') : 1;
  const peakCe = oi ? peakStrike(oi.rows, 'ce') : undefined;
  const peakPe = oi ? peakStrike(oi.rows, 'pe') : undefined;
  const withOi = view === 'chain' && !!oi;

  /** Live WebSocket price first, falling back to the OI snapshot's LTP/close so ALL 75 strikes show real prices (no `·`). */
  const pxOf = (id: string | undefined, strike: number | undefined, side: 'CE' | 'PE' | 'FUT'): Px | undefined => {
    if (!id) return undefined;
    const live = prices.current.get(id);
    if (live && live.ltp > 0) return live;
    if (side === 'FUT') return oi?.fut?.ltp ? { ltp: oi.fut.ltp, pc: oi.fut.pc } : undefined;
    if (strike === undefined) return undefined;
    const oLeg = oiRows.get(strike)?.[side === 'CE' ? 'ce' : 'pe'];
    return oLeg?.ltp && oLeg.ltp > 0 ? { ltp: oLeg.ltp, pc: oLeg.pc } : undefined;
  };

  const picked = (p: Pick): void => setPick(p);
  const pickSym = useSymbol(sheet && pick ? pick.id : undefined);
  const openTradeTab = (): void => {
    sideTab.value = 'trade';
    dialog.value = null;
  };
  const pickPx = pick ? pxOf(pick.id, pick.strike, pick.side) : undefined;
  const watched = pick ? isWatched(ws, pick.id) : false;
  const futPx = chain?.fut ? pxOf(chain.fut.id, undefined, 'FUT') : undefined;
  const label = (p: Pick): string => (chain ? `${chain.underlying} ${expiryShort(chain.expiry)} ${p.side === 'FUT' ? 'FUT' : `${strikeLabel(p.strike as number)} ${p.side}`}` : p.id);

  const { basketMode, setBasketMode, basket, basketList, toggleBasketLeg, setBasketLots, resetBasket, renderBar, renderPopup } = useBasket(chain, pxOf);
  resetRef.current = resetBasket;
  const jumpAtm = (): void => {
    tableRef.current?.querySelector<HTMLElement>('[data-atm="1"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const openChart = (): void => {
    if (!pick) return;
    const panel = chainTarget.value.panelId && panelById(chainTarget.value.panelId) ? chainTarget.value.panelId : workspace.peek().active;
    pickSymbol(panel, pick.id);
    dialog.value = null;
  };
  const watch = (): void => {
    if (!pick) return;
    const had = isWatched(workspace.value, pick.id);
    toggleWatch(pick.id);
    if (had) toast('Removed from the watchlist', label(pick));
    else if (isWatched(workspace.value, pick.id)) toast('Added to the watchlist', label(pick));
    else toast('Watchlist is full', 'Make another list or remove a symbol first', 'warn');
  };

  const money = (cell: 'CE' | 'PE', r: ChainRow): boolean => {
    const s = spotPx?.ltp;
    if (s === undefined) return false;
    return cell === 'CE' ? r.strike < s : r.strike > s; // in the money: a call below the price, a put above it
  };

  return (
    <>
      <div class="oc-head">
        <button class="ibtn" aria-label="Back to the list of underlyings" title="All underlyings" onClick={onBack}>
          <ChevronLeft size={18} />
        </button>
        <span class="nm" data-testid="chain-title">
          {underlying}
        </span>
        {chain ? <span class="tag">{chain.kind}</span> : null}
        {spotPx ? (
          <span class="num" data-testid="chain-spot" title="Price of the underlying itself (cash market)">
            {formatPrice(spotPx.ltp, 2)}
          </span>
        ) : null}
        <span style="flex:1" />
        {embedded ? (
          <button
            type="button"
            class={`tm-pill ${tradeMode.value}`}
            data-testid="chain-mode-pill"
            title="Change Paper / Live mode in Settings (selected once a day)"
            onClick={() => (sideTab.value = 'settings')}
          >
            {tradeMode.value === 'live' ? 'LIVE' : 'PAPER'}
          </button>
        ) : null}
        {embedded && onOpenOrders ? (
          <button type="button" class="btn oc-ord-btn" data-testid="chain-orders-btn" onClick={onOpenOrders}>
            Orders
          </button>
        ) : null}
        {chain?.fut ? (
          <button
            class={`oc-fut${pick?.id === chain.fut.id ? ' on' : ''}`}
            data-testid="chain-fut"
            onClick={() => picked({ id: (chain.fut as ChainLeg).id, side: 'FUT', lot: (chain.fut as ChainLeg).lot })}
            title="The future of this expiry"
          >
            Future <span class="num">{futPx ? formatPrice(futPx.ltp, 2) : '·'}</span>
          </button>
        ) : null}
        <button class={`ibtn oc-info${noteOpen ? ' on' : ''}`} data-testid="chain-info" aria-label="About these numbers" aria-pressed={noteOpen} title="About these numbers" onClick={() => setNoteOpen((v) => !v)}>
          <Info size={18} />
        </button>
      </div>

      {chain ? (
        <div class="oc-exp" role="tablist" aria-label="Expiry">
          {chain.expiries.map((e) => (
            <button key={e} role="tab" aria-selected={e === chain.expiry} class={e === chain.expiry ? 'on' : ''} data-testid={`oc-exp-${e}`} onClick={() => e !== chain.expiry && setExpiry(e)}>
              {expiryShort(e)}
            </button>
          ))}
        </div>
      ) : null}

      {chain ? (
        <div class="oc-view">
          <div class="seg" role="tablist" aria-label="View">
            <button role="tab" aria-selected={view === 'chain'} class={view === 'chain' ? 'on' : ''} data-testid="oc-view-chain" onClick={() => setView('chain')}>
              Chain
            </button>
            <button role="tab" aria-selected={view === 'oi'} class={view === 'oi' ? 'on' : ''} data-testid="oc-view-oi" onClick={() => setView('oi')}>
              OI chart
            </button>
          </div>
          {oi ? (
            <div class="seg" role="group" aria-label="Open interest unit">
              <button class={unit === 'qty' ? 'on' : ''} aria-pressed={unit === 'qty'} data-testid="oi-unit-qty" onClick={() => setUnit('qty')} title="Open interest in shares (lots × lot size)">
                Qty
              </button>
              <button class={unit === 'lots' ? 'on' : ''} aria-pressed={unit === 'lots'} data-testid="oi-unit-lots" onClick={() => setUnit('lots')} title={lot ? `Open interest in lots (1 lot = ${lot})` : 'Open interest in lots'}>
                Lots
              </button>
            </div>
          ) : null}
          <span class="grow" />
          {view === 'chain' ? (
            <>
              <button
                type="button"
                class={`btn oc-basket-toggle${basketMode ? ' on' : ''}`}
                data-testid="chain-basket-toggle"
                aria-pressed={basketMode}
                onClick={() => {
                  setBasketMode((v) => !v);
                  if (!basketMode) setPick(null);
                }}
              >
                <ShoppingBasket size={13} />
                <span>{basketMode ? `Basket: ON${basketList.length ? ` · ${basketList.length}` : ''}` : 'Basket'}</span>
              </button>
              <button type="button" class="btn oc-jump-atm" data-testid="chain-jump-atm" title="Scroll to ATM strike" onClick={jumpAtm}>
                <Crosshair size={13} /> ATM
              </button>
            </>
          ) : null}
          {oi ? (
            <span class="upd" data-testid="oi-updated" title="Open interest is a snapshot from your broker; it refreshes about every 20 seconds">
              OI <span class="oc-asof">as of </span>
              {clockLabel(oi.at)}
              {oi.partial ? <span class="oc-part">{` · ${oi.rows.length} strikes near the money`}</span> : null}
            </span>
          ) : !oiProblem ? (
            <span class="upd" data-testid="oi-loading">
              <span class="spinner" style="width:11px;height:11px;vertical-align:-1px" /> loading open interest…
            </span>
          ) : null}
        </div>
      ) : null}
      {oi ? <OiSummary oi={oi} unit={unit} lot={lot} futLtp={futPx?.ltp} futPc={futPx?.pc} /> : null}
      {oiProblem && !oi ? (
        <div class="oc-oi-note" data-testid="oi-problem" data-code={oiProblem.code}>
          Open interest: {oiProblem.message}{' '}
          {oiProblem.code !== 'oi_unavailable' && oiProblem.code !== 'fno_unavailable' ? (
            <button class="btn" style="height:22px;padding:0 8px" onClick={oiRetry}>
              Try again
            </button>
          ) : null}
        </div>
      ) : null}

      <div class="oc-table" ref={tableRef} data-testid="chain-table">
        {problem ? <Trouble p={problem} retry={() => setAttempt((n) => n + 1)} /> : null}
        {!chain && !problem ? (
          <div class="empty">
            <span class="spinner" />
          </div>
        ) : null}
        {chain ? (
          <>
            {view === 'oi' ? (
              oi ? (
                <>
                  <OiChartControls mode={mode} setMode={setMode} hasPrev={oi.hasPrev} strikes={drawn} setStrikes={setDrawn} available={oi.rows.length} />
                  <OiChart oi={oi} rows={oi.rows} mode={mode} unit={unit} lot={lot} spot={spotPx?.ltp ?? centrePx} pain={maxPainOf(oi.rows)} maxStrikes={drawn} />
                  <div class="oc-oi-note">
                    Green = puts (left), red = calls (right). {oiBaselineNote(oi)}{' '}
                    PCR, max pain and totals use the {oi.rows.length} strikes the broker answered for{oi.partial ? ' (nearest the money — its request limits)' : ''}.
                  </div>
                </>
              ) : oiProblem ? null : (
                <div class="empty">
                  <span class="spinner" />
                </div>
              )
            ) : (
              <>
                <div class={`oc-row oc-hdr${withOi ? ' with-oi' : ''}`} aria-hidden="true">
                  {withOi ? <div class="oc-th ce">OI</div> : null}
                  <div class="oc-th ce">
                    <span>
                      CALL<span class="oc-sfx"> · CE</span>
                    </span>
                  </div>
                  <div class="oc-th">STRIKE</div>
                  <div class="oc-th pe">
                    <span>
                      PUT<span class="oc-sfx"> · PE</span>
                    </span>
                  </div>
                  {withOi ? <div class="oc-th pe">OI</div> : null}
                </div>
                {rows.length === 0 ? <div class="empty">No strikes are listed for this expiry — only the future.</div> : null}
                {rows.map((r, i) => {
                  const cePx = pxOf(r.ce?.id, r.strike, 'CE');
                  const pePx = pxOf(r.pe?.id, r.strike, 'PE');
                  return (
                    <div key={r.strike} class={`oc-row${withOi ? ' with-oi' : ''}${basketMode ? ' basket' : ''}${i === atm ? ' atm' : ''}${cePx || pePx || (i >= win.from && i <= win.to) ? ' live' : ''}`} data-atm={i === atm ? '1' : undefined} data-strike={r.strike}>
                      {withOi ? <OiCell leg={oiRows.get(r.strike)?.ce} side="ce" max={oiMax} unit={unit} lot={lot} strike={r.strike} tag={r.strike === peakCe ? 'R' : undefined} /> : null}
                      <Cell leg={r.ce} side="CE" strike={r.strike} px={cePx} itm={money('CE', r)} picked={pick?.id === r.ce?.id} onPick={picked} basketMode={basketMode} basketLeg={r.ce ? basket.get(r.ce.id) : undefined} onToggleBasket={toggleBasketLeg} onSetLots={setBasketLots} />
                      <div class="oc-strike">{strikeLabel(r.strike)}</div>
                      <Cell leg={r.pe} side="PE" strike={r.strike} px={pePx} itm={money('PE', r)} picked={pick?.id === r.pe?.id} onPick={picked} basketMode={basketMode} basketLeg={r.pe ? basket.get(r.pe.id) : undefined} onToggleBasket={toggleBasketLeg} onSetLots={setBasketLots} />
                      {withOi ? <OiCell leg={oiRows.get(r.strike)?.pe} side="pe" max={oiMax} unit={unit} lot={lot} strike={r.strike} tag={r.strike === peakPe ? 'S' : undefined} /> : null}
                    </div>
                  );
                })}
              </>
            )}
          </>
        ) : null}
      </div>

      {view === 'chain' ? renderBar() : null}
      {renderPopup()}

      {/* Single-contract action bar (only shown when a contract is tapped outside Basket mode) */}
      {view === 'chain' && !basketMode && pick ? (
      <div class="oc-sel has" data-testid="chain-sel">
        <>
          <div style="min-width:0;flex:1">
            <div class="t" data-testid="chain-sel-title">
              {label(pick)}
            </div>
            <div class="d num">
              lot {pick.lot}
              {pickPx ? ` · ${formatPrice(pickPx.ltp, 2)}` : ''}
              {perLot(pickPx?.ltp, pick.lot) !== undefined ? ` · ₹${formatPrice(perLot(pickPx?.ltp, pick.lot), 2)} per lot` : ''}
            </div>
          </div>
          <div class="oc-btns">
            <button class="btn oc-buy" data-testid="chain-buy" disabled={pick.side === 'FUT'} title={pick.side === 'FUT' ? 'Futures orders are not available yet' : `Buy ${label(pick)}`} onClick={() => setSheet('BUY')}>
              Buy
            </button>
            <button class="btn oc-sell" data-testid="chain-sell" disabled={pick.side === 'FUT'} title={pick.side === 'FUT' ? 'Futures orders are not available yet' : `Sell ${label(pick)}`} onClick={() => setSheet('SELL')}>
              Sell
            </button>
            <button class="btn" data-testid="chain-open" onClick={openChart}>
              Chart
            </button>
            <button class={`btn${watched ? ' on' : ''}`} data-testid="chain-watch" onClick={watch} aria-pressed={watched}>
              <Star size={14} fill={watched ? 'currentColor' : 'none'} /> {watched ? 'Watching' : 'Watch'}
            </button>
          </div>
        </>
      </div>
      ) : null}

      {sheet && pick && pick.side !== 'FUT' ? (
        <div class="oc-sheet" data-testid="chain-sheet">
          <div class="oc-sheet-head">
            <button class="btn" data-testid="sheet-back" onClick={() => setSheet(null)}>
              <ChevronLeft size={14} /> Chain
            </button>
            <div style="min-width:0;flex:1">
              <div class="t" data-testid="sheet-title">
                {label(pick)}
              </div>
              <div class="d num">
                lot {pick.lot}
                {pickPx ? ` · ${formatPrice(pickPx.ltp, 2)}` : ''}
                {perLot(pickPx?.ltp, pick.lot) !== undefined ? ` · ₹${formatPrice(perLot(pickPx?.ltp, pick.lot), 2)} per lot` : ''}
              </div>
            </div>
          </div>
          <OrderSheet sym={pickSym} side={sheet} onOpenTrade={() => (onOpenOrders ? (setSheet(null), onOpenOrders()) : openTradeTab())} />
        </div>
      ) : null}

      {noteOpen ? (
        <div class="oc-note open" data-testid="chain-note">
          <div class="muted">
            {limited ? 'The connection holds only so many live prices at once (the chart and watchlist share them), so nearby strikes fall back to the latest quote snapshot. ' : ''}
            {oi?.partial ? `OI & snapshot prices cover the ${oi.rows.length} strikes nearest the money. ` : ''}
            Use <b>Basket</b> to pick multiple Buy / Sell legs and execute BUY legs first for hedge margin (Paper or Live mode from Settings).
          </div>
        </div>
      ) : null}
    </>
  );
}

export function OptionChain() {
  const [under, setUnder] = useState<string | null>(chainTarget.peek().underlying);
  const close = (): void => {
    dialog.value = null;
  };
  return (
    <Dialog full title={under ? `Option chain · ${under}` : 'Futures & options'} onClose={close}>
      <div class="oc" data-testid="chain">
        {under ? <Chain key={under} underlying={under} onBack={() => setUnder(null)} /> : <Underlyings onPick={setUnder} />}
      </div>
    </Dialog>
  );
}

/** Embedded live Option Chain inside the side panel / mobile bottom-nav Chain tab for direct trading. */
export function OptionChainTab() {
  const ws = workspace.value;
  const active = ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0];
  const sym = useSymbol(active?.symbolId);
  const fromChart = underlyingOf(sym);
  const [under, setUnder] = useState<string | null>(() => fromChart ?? 'NIFTY');
  const [showOrders, setShowOrders] = useState(false);

  if (showOrders) {
    return (
      <div class="oc oc-embedded" data-testid="chain-orders-view">
        <div class="oc-head">
          <button class="ibtn" aria-label="Back to Option Chain" onClick={() => setShowOrders(false)}>
            <ChevronLeft size={18} />
          </button>
          <span class="nm">Orders &amp; positions</span>
          <span style="flex:1" />
          <button
            type="button"
            class={`tm-pill ${tradeMode.value}`}
            title="Change Paper / Live mode in Settings"
            onClick={() => (sideTab.value = 'settings')}
          >
            {tradeMode.value === 'live' ? 'LIVE' : 'PAPER'}
          </button>
        </div>
        <div style="flex:1;min-height:0;overflow:auto">
          <TradePanel />
        </div>
      </div>
    );
  }

  return (
    <div class="oc oc-embedded" data-testid="chain-tab">
      {under ? (
        <Chain key={under} underlying={under} embedded onBack={() => setUnder(null)} onOpenOrders={() => setShowOrders(true)} />
      ) : (
        <Underlyings onPick={(u) => setUnder(u)} />
      )}
    </div>
  );
}
