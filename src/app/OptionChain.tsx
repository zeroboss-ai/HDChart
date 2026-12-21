// The option chain: pick an underlying (NIFTY, RELIANCE …), pick an expiry, see every strike with its call and put price, tap a
// contract to open its chart or add it to the watchlist. The lists come from the connected broker (through the hub); prices stream
// only for the strikes around the money, because one connection holds a limited number of live prices (see data/fno.ts).
// Open interest (OI) comes from the broker's quote call as a snapshot the screen refreshes now and then — see data/oi.ts and OiPanels.tsx.
// Options can be bought and sold from here (Paper by default; Live after the setup in the Trade tab) through the order sheet; futures can be charted and
// watched but not ordered.

import { useEffect, useRef, useState } from 'preact/hooks';
import { ChevronLeft, Info, Star } from 'lucide-preact';
import type { ChainLeg, ChainRow, FnoChain } from '../../shared/protocol';
import { formatPct, formatPrice } from '../chart/format';
import { expiryShort, liveIds, liveWindow, nearestStrike, nextCentre, perLot, strikeLabel, underlyingOf } from '../data/fno';
import { barMax, byStrike, clockLabel, maxPain as maxPainOf, peakStrike } from '../data/oi';
import { isWatched, toggleWatch, workspace } from '../state/workspace';
import { chainTarget, data, dialog, panelById, pickSymbol, sideTab, toast, useSymbol } from './store';
import { OrderSheet, TradePanel } from './Trade.tsx';
import { tradeMode } from './trade';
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
const SPANS = [4, 6, 10] as const;
const DEFAULT_SPAN = 6;
export function Cell({ leg, side, strike, px, itm, picked, onPick }: { leg: ChainLeg | undefined; side: 'CE' | 'PE'; strike: number; px: Px | undefined; itm: boolean; picked: boolean; onPick: (p: Pick) => void }) {
  if (!leg) return <div class={`oc-cell ${side.toLowerCase()} none`} aria-hidden="true" />;
  const pct = px && px.pc ? ((px.ltp - px.pc) / px.pc) * 100 : undefined;
  return (
    <button
      class={`oc-cell ${side.toLowerCase()}${itm ? ' itm' : ''}${picked ? ' sel' : ''}`}
      data-testid={`oc-cell-${leg.id}`}
      aria-label={`${strikeLabel(strike)} ${side}${px ? `, ${formatPrice(px.ltp, 2)}` : ', price not streaming'}`}
      aria-pressed={picked}
      title={px ? undefined : 'Not streaming — outside the strikes around the money. Tap it to load its price.'}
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

  // ---- load the chain (again for another expiry)
  useEffect(() => {
    let live = true;
    setProblem(null);
    setChain(null);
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

  const picked = (p: Pick): void => setPick(p);
  const pickSym = useSymbol(sheet && pick ? pick.id : undefined);
  const openTradeTab = (): void => {
    sideTab.value = 'trade';
    dialog.value = null;
  };
  const pickPx = pick ? prices.current.get(pick.id) : undefined;
  const watched = pick ? isWatched(ws, pick.id) : false;
  const futPx = chain?.fut ? prices.current.get(chain.fut.id) : undefined;
  const label = (p: Pick): string => (chain ? `${chain.underlying} ${expiryShort(chain.expiry)} ${p.side === 'FUT' ? 'FUT' : `${strikeLabel(p.strike as number)} ${p.side}`}` : p.id);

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

  const lot = chain?.fut?.lot ?? rows.find((r) => r.ce)?.ce?.lot;
  const oiRows = byStrike(oi);
  const oiMax = oi ? barMax(oi.rows, 'oi') : 1;
  const peakCe = oi ? peakStrike(oi.rows, 'ce') : undefined;
  const peakPe = oi ? peakStrike(oi.rows, 'pe') : undefined;
  const withOi = view === 'chain' && !!oi;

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
          {oi ? (
            <span class="upd" data-testid="oi-updated" title="Open interest is a snapshot from your broker; it refreshes about every 45 seconds">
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
                {rows.map((r, i) => (
                  <div key={r.strike} class={`oc-row${withOi ? ' with-oi' : ''}${i === atm ? ' atm' : ''}${i >= win.from && i <= win.to ? ' live' : ''}`} data-atm={i === atm ? '1' : undefined} data-strike={r.strike}>
                    {withOi ? <OiCell leg={oiRows.get(r.strike)?.ce} side="ce" max={oiMax} unit={unit} lot={lot} strike={r.strike} tag={r.strike === peakCe ? 'R' : undefined} /> : null}
                    <Cell leg={r.ce} side="CE" strike={r.strike} px={r.ce ? prices.current.get(r.ce.id) : undefined} itm={money('CE', r)} picked={pick?.id === r.ce?.id} onPick={picked} />
                    <div class="oc-strike">{strikeLabel(r.strike)}</div>
                    <Cell leg={r.pe} side="PE" strike={r.strike} px={r.pe ? prices.current.get(r.pe.id) : undefined} itm={money('PE', r)} picked={pick?.id === r.pe?.id} onPick={picked} />
                    {withOi ? <OiCell leg={oiRows.get(r.strike)?.pe} side="pe" max={oiMax} unit={unit} lot={lot} strike={r.strike} tag={r.strike === peakPe ? 'S' : undefined} /> : null}
                  </div>
                ))}
              </>
            )}
          </>
        ) : null}
      </div>

      {view === 'chain' ? (
      <div class={`oc-sel${pick ? ' has' : ''}`} data-testid="chain-sel">
        {pick ? (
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
        ) : (
          <div class="d" style="flex:1">
            Tap a price to pick a contract.
          </div>
        )}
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

      <div class={`oc-note${noteOpen ? ' open' : ''}`} data-testid="chain-note">
        <div class="oc-spans" role="group" aria-label="Strikes with live prices">
          <span>Live prices ±</span>
          {SPANS.map((n) => (
            <button
              key={n}
              class={span === n ? 'on' : ''}
              aria-pressed={span === n}
              onClick={() => {
                denied.current.clear();
                setSpan(n);
              }}
            >
              {n}
            </button>
          ))}
          <span>strikes around the money</span>
        </div>
        <div class="muted">
          {limited ? 'The connection holds only so many live prices at once (the chart and watchlist share them), so fewer strikes are streaming. ' : ''}
          {oi?.partial ? `Open interest covers the ${oi.rows.length} strikes nearest the money (the broker limits how many it answers for). ` : ''}
          OI is a snapshot from your broker, not a stream (R = most call OI, S = most put OI). Greeks are not shown. Tap a price, then Buy or Sell, to trade an option (Paper by default). Futures can be charted and watched, not ordered.
        </div>
      </div>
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
