// The Trader page's shared data: ONE option chain, ONE set of live prices and ONE open-interest snapshot, read by every panel on the screen
// (chart, chain, positions, straddle, payoff …) so they always agree and the connection streams each strike once.
//
// It follows the chart: the underlying is the one the active chart shows (NIFTY …); picking another underlying here moves the chart to it.
// The streaming is the option chain's (OptionChain.tsx): the strikes around the money plus the underlying and its future, within the
// connection's limit — a strike outside the window shows "·" until it is picked.

import { createContext } from 'preact';
import type { ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import type { ChainRow, FnoChain, FnoOi } from '../../../shared/protocol';
import { liveIds, liveWindow, nearestStrike, nextCentre, parseContractId, underlyingOf } from '../../data/fno';
import { workspace, type PanelState } from '../../state/workspace';
import { atmStraddlePrice, expectedMove } from '../../trader/straddle';
import { brokerEpoch, data, setPanelSymbol, useSymbol } from '../store';
import { lastPrices, paperBook, paperTick } from '../trade';
import { problemOf, useOiFeed, type Problem } from '../fnoShared';
import type { Px } from '../OptionChain';
import { loadUnder, saveUnder, traderOrder, traderReview } from './state';

const DEFAULT_SPAN = 30;
export const SPANS = [6, 12, 20, 30] as const;

export interface TraderData {
  panel: PanelState;
  /** the underlying being traded, e.g. NIFTY */
  under: string;
  pickUnder: (name: string) => void;
  chain: FnoChain | null;
  problem: Problem | null;
  retry: () => void;
  setExpiry: (iso: string) => void;
  rows: readonly ChainRow[];
  /** the row nearest the money, -1 until the price of the underlying is known */
  atm: number;
  lot: number | undefined;
  spot: Px | undefined;
  fut: Px | undefined;
  /** the live price of a contract: streamed if it is in the window, else the paper runtime's last price */
  px: (id: string) => Px | undefined;
  ltp: (id: string) => number | undefined;
  win: { from: number; to: number };
  span: number;
  setSpan: (n: number) => void;
  limited: boolean;
  oi: FnoOi | null;
  oiProblem: Problem | null;
  oiRetry: () => void;
  /** price of the money straddle (call + put) and the move it implies */
  straddle: number | undefined;
  move: { pts: number; pct: number } | undefined;
  /** changes whenever a price does — read it to re-render */
  rev: number;
}

const Ctx = createContext<TraderData | null>(null);

export function useTrader(): TraderData {
  const v = useContext(Ctx);
  if (!v) throw new Error('useTrader must be used inside <TraderSession>');
  return v;
}

export function TraderSession({ children }: { children: ComponentChildren }) {
  const client = data.india.client;
  const ws = workspace.value;
  const panel = ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0];
  const sym = useSymbol(panel.symbolId);
  const fromChart = underlyingOf(sym);
  const epoch = brokerEpoch.value;

  const [under, setUnder] = useState<string>(() => fromChart ?? loadUnder() ?? 'NIFTY');
  const [expiry, setExpiryState] = useState<string | undefined>(undefined);
  const [chain, setChain] = useState<FnoChain | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [span, setSpanState] = useState<number>(DEFAULT_SPAN);
  const [centre, setCentre] = useState(-1);
  const [limited, setLimited] = useState(false);
  const [rev, bump] = useState(0);

  const prices = useRef(new Map<string, Px>());
  const subs = useRef(new Map<string, () => void>());
  const denied = useRef(new Set<string>());
  const centreRef = useRef(-1);
  const rowsRef = useRef<readonly ChainRow[]>([]);
  const spanRef = useRef<number>(DEFAULT_SPAN);
  const refresh = useRef<number | null>(null);
  const wantChart = useRef(true); // the chart should show the underlying once (on arriving, and after picking another one here)

  spanRef.current = span;
  rowsRef.current = chain?.rows ?? [];
  const centreId = chain ? (chain.spot ?? chain.fut?.id) : undefined;

  // the chart moved to another underlying (its symbol search, a watchlist tap): follow it
  useEffect(() => {
    if (fromChart && fromChart !== under) {
      setUnder(fromChart);
      saveUnder(fromChart);
      setExpiryState(undefined);
    }
  }, [fromChart]);

  // ---- load the chain (again for another expiry, another underlying, or after a broker signs in or out)
  useEffect(() => {
    let live = true;
    setProblem(null);
    setChain(null);
    centreRef.current = -1;
    setCentre(-1);
    denied.current.clear(); // (prices stay: the streams are still running and may not repeat a price that has not changed)
    client.fnoChain(under, expiry).then(
      (c) => live && setChain(c),
      (e) => live && setProblem(problemOf(e)),
    );
    return () => {
      live = false;
    };
  }, [under, expiry, attempt, epoch]);

  // the chart shows the underlying itself (once the chart's own symbol is known, so a slow lookup cannot override it)
  useEffect(() => {
    if (!chain || chain.underlying !== under || !wantChart.current || sym === undefined) return;
    wantChart.current = false;
    if (fromChart !== under && chain.spot) setPanelSymbol(panel.id, chain.spot);
  }, [chain, sym]);

  const redraw = (): void => {
    if (refresh.current !== null) return;
    refresh.current = requestAnimationFrame(() => {
      refresh.current = null;
      bump((n) => n + 1);
    });
  };
  const noteCentrePrice = (price: number): void => {
    const c = nextCentre(centreRef.current, nearestStrike(rowsRef.current as ChainRow[], price), spanRef.current);
    if (c !== centreRef.current) {
      centreRef.current = c;
      setCentre(c);
    }
  };

  // a first price over REST so the window is in the right place before the first tick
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
  const rows: readonly ChainRow[] = chain?.rows ?? [];
  const eff = centre >= 0 ? centre : Math.floor(rows.length / 2);
  const win = liveWindow(rows.length, eff, span);
  const order = traderOrder.value;
  const review = traderReview.value;
  const wanted = chain ? liveIds(rows as ChainRow[], win, [chain.spot, chain.fut?.id, order?.id, ...(review?.legs.map((l) => l.sym) ?? [])]) : [];
  const wantedKey = wanted.join('|');

  useEffect(() => {
    const want = new Set(wanted.filter((id) => !denied.current.has(id)));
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
        }, 'ltp'),
      );
    }
  }, [wantedKey]);

  useEffect(
    () => () => {
      for (const off of subs.current.values()) off();
      subs.current.clear();
      if (refresh.current !== null) cancelAnimationFrame(refresh.current);
    },
    [],
  );

  // the connection holds only so many live prices (shared with charts and the watchlist): when the hub says no, stream fewer strikes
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
          setSpanState(next);
        }
      }),
    [],
  );

  // ---- open interest
  const centrePx = centreId ? prices.current.get(centreId)?.ltp : undefined;
  const { oi, problem: oiProblem, retry: oiRetry } = useOiFeed(chain, () => (centreId ? prices.current.get(centreId)?.ltp : undefined), centrePx !== undefined);

  // ---- derived
  const spot = chain?.spot ? prices.current.get(chain.spot) : undefined;
  const fut = chain?.fut ? prices.current.get(chain.fut.id) : undefined;
  const atm = nearestStrike(rows as ChainRow[], spot?.ltp ?? fut?.ltp);
  const held = lastPrices.value; // (read here so a paper price moving re-renders the panels that show positions)
  // Fallback map from the OI snapshot so ALL strikes (not just the live WS window) show real LTP prices.
  const oiPx = new Map<string, Px>();
  if (oi) {
    if (chain?.fut?.id && oi.fut?.ltp && oi.fut.ltp > 0) oiPx.set(chain.fut.id, { ltp: oi.fut.ltp, pc: oi.fut.pc });
    const byS = new Map(oi.rows.map((o) => [o.strike, o]));
    for (const r of rows) {
      const o = byS.get(r.strike);
      if (!o) continue;
      if (r.ce?.id && o.ce?.ltp && o.ce.ltp > 0) oiPx.set(r.ce.id, { ltp: o.ce.ltp, pc: o.ce.pc });
      if (r.pe?.id && o.pe?.ltp && o.pe.ltp > 0) oiPx.set(r.pe.id, { ltp: o.pe.ltp, pc: o.pe.pc });
    }
  }
  const px = (id: string): Px | undefined => {
    const live = prices.current.get(id);
    if (live && live.ltp > 0) return live;
    if (held[id] !== undefined && held[id] > 0) return { ltp: held[id] };
    return oiPx.get(id);
  };
  const ltp = (id: string): number | undefined => px(id)?.ltp;
  const straddle = atmStraddlePrice(rows as ChainRow[], atm, ltp);
  const lot = chain?.fut?.lot ?? rows.find((r) => r.ce)?.ce?.lot;

  const value: TraderData = {
    panel,
    under,
    pickUnder: (name) => {
      if (name === under) return;
      wantChart.current = true;
      setUnder(name);
      saveUnder(name);
      setExpiryState(undefined);
    },
    chain,
    problem,
    retry: () => setAttempt((n) => n + 1),
    setExpiry: (iso) => {
      if (chain && iso !== chain.expiry) setExpiryState(iso);
    },
    rows,
    atm,
    lot,
    spot,
    fut,
    px,
    ltp,
    win,
    span,
    setSpan: (n) => {
      denied.current.clear();
      setSpanState(n);
    },
    limited,
    oi,
    oiProblem,
    oiRetry,
    straddle,
    move: expectedMove(straddle, spot?.ltp ?? fut?.ltp),
    rev,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** open profit and loss of the paper positions in this underlying */
export function useOpenPnl(): { total: number; n: number; missing: boolean } {
  const t = useTrader();
  const rev = paperTick.value;
  void rev;
  let total = 0;
  let n = 0;
  let missing = false;
  for (const p of paperBook.state.positions) {
    if (parseContractId(p.sym)?.underlying !== t.under) continue;
    n++;
    const l = t.ltp(p.sym);
    if (l === undefined) missing = true;
    else total += (l - p.avg) * p.qty;
  }
  return { total, n, missing };
}

