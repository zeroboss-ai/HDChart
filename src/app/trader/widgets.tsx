// The eight panels Trader Mode can show. Each one reads the shared session (session.tsx) and draws itself to fit whatever size its panel has been
// dragged to; the screen layout (which panels, where, how big) is the Dock's business (Dock.tsx).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Crosshair, Minus, Plus } from 'lucide-preact';
import type { PriceLineSpec } from '../../chart/controller';
import { formatPrice } from '../../chart/format';
import { expiryShort, parseContractId, perLot, strikeLabel } from '../../data/fno';
import { barMax, byStrike, clockLabel, fmtOi, inUnit, maxPain as maxPainOf, pcr, peakStrike, totals } from '../../data/oi';
import type { WidgetId } from '../../trader/layout';
import { legsFromPositions, summarise } from '../../trader/payoff';
import { planCost, planStrategy, closeRequest, KIND_NAME, MAX_LOTS, type StrategyKind, type TradeSide } from '../../trader/strategy';
import { lastSession, seriesStats, straddleSeries, withLive, type SeriesPoint } from '../../trader/straddle';
import { ChartPanel } from '../ChartPanel';
import { Trouble, useOiUnit } from '../fnoShared';
import { OiCell, OiChart, OiChartControls, type OiMode } from '../OiPanels';
import { Cell, type Pick } from '../OptionChain';
import { data, ensureSymbol, setPanelSymbol, toast, useSymbol } from '../store';
import { livePositions, paperBook, paperTick, tradeMode } from '../trade';
import { PayoffChart, StraddleLine, useSize } from './charts';
import { inr, inr2, lotsOf, signed, signedPct, tone } from './fmt';
import { useTrader } from './session';
import { chartShow, openOrder, openReview, setChartShow } from './state';

// ------------------------------------------------------------------------------------------------ shared bits

/** the panels that need the chain wait for it, and say what is wrong if it cannot load */
function Gate({ children }: { children: preact.ComponentChildren }) {
  const t = useTrader();
  if (t.problem) return <Trouble p={t.problem} retry={t.retry} />;
  if (!t.chain)
    return (
      <div class="tw-empty">
        <span class="spinner" />
      </div>
    );
  return <>{children}</>;
}

const Stat = ({ k, v, cls, title }: { k: string; v: preact.ComponentChildren; cls?: string; title?: string }) => (
  <div class="tw-stat" title={title}>
    <span class="k">{k}</span>
    <span class={`v num ${cls ?? ''}`}>{v}</span>
  </div>
);

// ------------------------------------------------------------------------------------------------ chart

export function ChartWidget() {
  const t = useTrader();
  const show = chartShow.value;
  const rev = paperTick.value;
  const sym = useSymbol(t.panel.symbolId);
  const chain = t.chain;
  const onUnder = !!chain && !!sym && (sym.id === chain.spot || sym.id === chain.fut?.id);
  const lines = useMemo<PriceLineSpec[]>(() => {
    if (!chain || !onUnder) return [];
    const legs = legsFromPositions(paperBook.state.positions, chain.underlying, chain.expiry);
    if (legs.length === 0) return [];
    const out: PriceLineSpec[] = [];
    if (show.breakevens) summarise(legs).breakevens.forEach((b, i) => out.push({ id: `tm-be-${i}`, price: b, color: '#f5b942', title: 'BE', dashed: true }));
    if (show.strikes) for (const k of new Set(legs.filter((l) => l.qty < 0).map((l) => l.strike))) out.push({ id: `tm-ss-${k}`, price: k, color: '#4f8cff', title: `Short ${k}`, dashed: true });
    return out;
  }, [chain?.underlying, chain?.expiry, onUnder, rev, show.breakevens, show.strikes]);
  return <ChartPanel panel={t.panel} single extraLines={lines} />;
}

export function ChartExtra() {
  const show = chartShow.value;
  return (
    <span class="tw-chips" role="group" aria-label="Lines on the chart">
      <button class={`tw-chip${show.breakevens ? ' on' : ''}`} aria-pressed={show.breakevens} data-testid="show-be" title="Breakeven prices of your open positions, as dashed lines on the chart" onClick={() => setChartShow({ ...show, breakevens: !show.breakevens })}>
        Breakevens
      </button>
      <button class={`tw-chip${show.strikes ? ' on' : ''}`} aria-pressed={show.strikes} data-testid="show-ss" title="Strikes you have sold, as dashed lines on the chart" onClick={() => setChartShow({ ...show, strikes: !show.strikes })}>
        Short strikes
      </button>
    </span>
  );
}

// ------------------------------------------------------------------------------------------------ option chain

export function ChainWidget() {
  return (
    <Gate>
      <ChainBody />
    </Gate>
  );
}

function ChainBody() {
  const t = useTrader();
  const chain = t.chain!;
  const rev = paperTick.value;
  const [pick, setPick] = useState<Pick | null>(null);
  const [unit] = useOiUnit();
  const boxRef = useRef<HTMLDivElement>(null);
  const centred = useRef('');
  const rows = t.rows;
  const oiRows = byStrike(t.oi);
  const oiMax = t.oi ? barMax(t.oi.rows, 'oi') : 1;
  const peakCe = t.oi ? peakStrike(t.oi.rows, 'ce') : undefined;
  const peakPe = t.oi ? peakStrike(t.oi.rows, 'pe') : undefined;
  const withOi = !!t.oi;

  // what is held at each contract, in lots
  const held = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of paperBook.state.positions) m.set(p.sym, p.qty);
    return m;
  }, [rev]);

  const centre = (): void => {
    const box = boxRef.current;
    const el = box?.querySelector<HTMLElement>('[data-atm="1"]');
    if (box && el) box.scrollTop = Math.max(0, el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2);
  };
  useEffect(() => {
    const key = `${chain.underlying}|${chain.expiry}`;
    if (t.atm < 0 || centred.current === key) return;
    centred.current = key;
    centre();
  }, [t.atm, chain]);
  useEffect(() => setPick(null), [chain.underlying, chain.expiry]);

  const label = (strike: number, side: 'CE' | 'PE'): string => `${chain.underlying} ${expiryShort(chain.expiry)} ${strikeLabel(strike)} ${side}`;
  const trade = (r: { strike: number }, side: 'CE' | 'PE', how: TradeSide): void => {
    const row = rows.find((x) => x.strike === r.strike);
    const leg = side === 'CE' ? row?.ce : row?.pe;
    if (leg) openOrder({ id: leg.id, side: how, label: label(r.strike, side), lot: leg.lot });
  };
  const spotLtp = t.spot?.ltp;
  const money = (side: 'CE' | 'PE', strike: number): boolean => (spotLtp === undefined ? false : side === 'CE' ? strike < spotLtp : strike > spotLtp);
  const pickPx = pick ? t.px(pick.id) : undefined;

  return (
    <div class="tw-chain">
      <div class="oc-exp" role="tablist" aria-label="Expiry">
        {chain.expiries.map((e) => (
          <button key={e} role="tab" aria-selected={e === chain.expiry} class={e === chain.expiry ? 'on' : ''} data-testid={`tm-exp-${e}`} onClick={() => t.setExpiry(e)}>
            {expiryShort(e)}
          </button>
        ))}
        <button class="tw-mini" title="Scroll to the money strike" aria-label="Scroll to the money strike" onClick={centre}>
          <Crosshair size={14} />
        </button>
      </div>
      <div class="oc-table" ref={boxRef} data-testid="tm-chain-table">
        <div class={`oc-row oc-hdr${withOi ? ' with-oi' : ''}`} aria-hidden="true">
          {withOi ? <div class="oc-th ce">OI</div> : null}
          <div class="oc-th ce">CALL</div>
          <div class="oc-th">STRIKE</div>
          <div class="oc-th pe">PUT</div>
          {withOi ? <div class="oc-th pe">OI</div> : null}
        </div>
        {rows.length === 0 ? <div class="tw-empty">No strikes are listed for this expiry.</div> : null}
        {rows.map((r, i) => {
          const hc = r.ce ? held.get(r.ce.id) : undefined;
          const hp = r.pe ? held.get(r.pe.id) : undefined;
          return (
            <div key={r.strike} class={`oc-row${withOi ? ' with-oi' : ''}${i === t.atm ? ' atm' : ''}${i >= t.win.from && i <= t.win.to ? ' live' : ''}`} data-atm={i === t.atm ? '1' : undefined} data-strike={r.strike}>
              {withOi ? <OiCell leg={oiRows.get(r.strike)?.ce} side="ce" max={oiMax} unit={unit} lot={t.lot} strike={r.strike} tag={r.strike === peakCe ? 'R' : undefined} /> : null}
              <Cell leg={r.ce} side="CE" strike={r.strike} px={r.ce ? t.px(r.ce.id) : undefined} itm={money('CE', r.strike)} picked={pick?.id === r.ce?.id} onPick={setPick} />
              <div class="oc-strike">
                {hc ? (
                  <i class={`pos ce ${hc > 0 ? 'long' : 'short'}`} title={`${hc > 0 ? 'Long' : 'Short'} ${Math.abs(hc)} in this call`}>
                    {lotsOf(hc, r.ce?.lot)}
                  </i>
                ) : null}
                {strikeLabel(r.strike)}
                {hp ? (
                  <i class={`pos pe ${hp > 0 ? 'long' : 'short'}`} title={`${hp > 0 ? 'Long' : 'Short'} ${Math.abs(hp)} in this put`}>
                    {lotsOf(hp, r.pe?.lot)}
                  </i>
                ) : null}
              </div>
              <Cell leg={r.pe} side="PE" strike={r.strike} px={r.pe ? t.px(r.pe.id) : undefined} itm={money('PE', r.strike)} picked={pick?.id === r.pe?.id} onPick={setPick} />
              {withOi ? <OiCell leg={oiRows.get(r.strike)?.pe} side="pe" max={oiMax} unit={unit} lot={t.lot} strike={r.strike} tag={r.strike === peakPe ? 'S' : undefined} /> : null}
              {r.ce ? (
                <span class="oc-q ce">
                  <button class="b" aria-label={`Buy ${label(r.strike, 'CE')}`} data-testid={`q-buy-${r.ce.id}`} onClick={() => trade(r, 'CE', 'BUY')}>
                    B
                  </button>
                  <button class="s" aria-label={`Sell ${label(r.strike, 'CE')}`} data-testid={`q-sell-${r.ce.id}`} onClick={() => trade(r, 'CE', 'SELL')}>
                    S
                  </button>
                </span>
              ) : null}
              {r.pe ? (
                <span class="oc-q pe">
                  <button class="b" aria-label={`Buy ${label(r.strike, 'PE')}`} data-testid={`q-buy-${r.pe.id}`} onClick={() => trade(r, 'PE', 'BUY')}>
                    B
                  </button>
                  <button class="s" aria-label={`Sell ${label(r.strike, 'PE')}`} data-testid={`q-sell-${r.pe.id}`} onClick={() => trade(r, 'PE', 'SELL')}>
                    S
                  </button>
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      <div class={`oc-sel${pick ? ' has' : ''}`} data-testid="tm-chain-sel">
        {pick && pick.strike !== undefined && pick.side !== 'FUT' ? (
          <>
            <div style="min-width:0;flex:1">
              <div class="t">{label(pick.strike, pick.side)}</div>
              <div class="d num">
                lot {pick.lot}
                {pickPx ? ` · ${formatPrice(pickPx.ltp, 2)}` : ''}
                {perLot(pickPx?.ltp, pick.lot) !== undefined ? ` · ₹${inr2(perLot(pickPx?.ltp, pick.lot))} per lot` : ''}
              </div>
            </div>
            <div class="oc-btns">
              <button class="btn oc-buy" data-testid="tm-buy" onClick={() => trade({ strike: pick.strike as number }, pick.side as 'CE' | 'PE', 'BUY')}>
                Buy
              </button>
              <button class="btn oc-sell" data-testid="tm-sell" onClick={() => trade({ strike: pick.strike as number }, pick.side as 'CE' | 'PE', 'SELL')}>
                Sell
              </button>
              <button class="btn" data-testid="tm-open-chart" title="Show this contract on the chart" onClick={() => setPanelSymbol(t.panel.id, pick.id)}>
                Chart
              </button>
            </div>
          </>
        ) : (
          <div class="d" style="flex:1">
            Tap a price to pick a contract, or hover a row for B / S.
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ positions

export function PositionsWidget() {
  const t = useTrader();
  const mode = tradeMode.value;
  const rev = paperTick.value;
  void rev;
  const live = livePositions.value;
  const under = t.under;

  if (mode === 'live') {
    const mine = (live ?? []).filter((p) => p.ticker.toUpperCase().startsWith(under));
    return (
      <div class="tw-pos">
        <div class="tw-note">
          Live mode · positions at your broker (read only here). Close them from the Trade tab.
        </div>
        {live === null ? <div class="tw-empty">Open the Trade tab once to load your broker positions.</div> : null}
        {live && mine.length === 0 ? <div class="tw-empty">No open {under} positions at your broker.</div> : null}
        {mine.length > 0 ? (
          <table class="tw-table" data-testid="tm-live-positions">
            <thead>
              <tr>
                <th>Contract</th>
                <th>Qty</th>
                <th>Avg</th>
                <th>LTP</th>
                <th>P&amp;L</th>
              </tr>
            </thead>
            <tbody>
              {mine.map((p) => (
                <tr key={p.ticker}>
                  <td>{p.ticker}</td>
                  <td class="num">{p.qty}</td>
                  <td class="num">{inr2(p.avgPrice)}</td>
                  <td class="num">{p.ltp !== undefined ? inr2(p.ltp) : '–'}</td>
                  <td class={`num ${tone(p.pnl)}`}>{signed(p.pnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    );
  }

  const mine = paperBook.state.positions.filter((p) => parseContractId(p.sym)?.underlying === under);
  const pnl = (p: { sym: string; qty: number; avg: number }): number | undefined => {
    const l = t.ltp(p.sym);
    return l === undefined ? undefined : (l - p.avg) * p.qty;
  };
  const total = mine.reduce((s, p) => s + (pnl(p) ?? 0), 0);
  const unknown = mine.some((p) => pnl(p) === undefined);

  const closeOne = (p: (typeof mine)[number]): void => {
    const last = t.ltp(p.sym);
    if (last === undefined) {
      toast('No price yet', 'Wait for this contract’s price, then close it.', 'warn');
      return;
    }
    const r = paperBook.place(closeRequest(p), last);
    if (!r.ok) toast('Could not close', r.message, 'warn');
  };
  const closeAll = (): void => {
    const items = mine.map((p) => ({ req: closeRequest(p), last: t.ltp(p.sym) }));
    if (items.some((i) => i.last === undefined)) {
      toast('No price yet', 'One of the positions has no price yet.', 'warn');
      return;
    }
    const r = paperBook.placeMany(items);
    if (r.ok) toast('Closed', `${items.length} position${items.length === 1 ? '' : 's'} closed (paper)`);
    else toast('Could not close all', r.message, 'warn');
  };

  return (
    <div class="tw-pos">
      {mine.length === 0 ? (
        <div class="tw-empty" data-testid="tm-no-positions">
          No open {under} option positions (paper). Buy or sell from the chain, or use Quick trade.
        </div>
      ) : (
        <>
          <div class="tw-scroll">
            <table class="tw-table" data-testid="tm-positions">
              <thead>
                <tr>
                  <th>Contract</th>
                  <th title="Lots (+ long, − short)">Lots</th>
                  <th>Avg</th>
                  <th>LTP</th>
                  <th>P&amp;L</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {mine.map((p) => {
                  const c = parseContractId(p.sym);
                  const v = pnl(p);
                  return (
                    <tr key={p.sym} data-testid={`tm-pos-${p.sym}`}>
                      <td>
                        <b>{c ? `${strikeLabel(c.strike)} ${c.right}` : p.sym}</b>
                        <span class="muted"> {c ? expiryShort(c.expiry) : ''}</span>
                      </td>
                      <td class={`num ${p.qty > 0 ? 'up' : 'down'}`}>{lotsOf(p.qty, p.lot)}</td>
                      <td class="num">{inr2(p.avg)}</td>
                      <td class="num">{t.ltp(p.sym) !== undefined ? inr2(t.ltp(p.sym)) : '·'}</td>
                      <td class={`num ${tone(v)}`}>{signed(v)}</td>
                      <td>
                        <button class="tw-close" data-testid={`tm-close-${p.sym}`} onClick={() => closeOne(p)} title="Close this position at the market price (paper)">
                          Close
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div class="tw-foot">
            <span>
              Open P&amp;L{' '}
              <b class={`num ${tone(total)}`} data-testid="tm-pnl">
                {signed(total)}
              </b>
              {unknown ? <span class="muted"> · some prices missing</span> : null}
            </span>
            <button class="btn" data-testid="tm-close-all" onClick={closeAll}>
              Close all
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ straddle price

export function StraddleWidget() {
  return (
    <Gate>
      <StraddleBody />
    </Gate>
  );
}

function StraddleBody() {
  const t = useTrader();
  const row = t.atm >= 0 ? t.rows[t.atm] : undefined;
  const ceId = row?.ce?.id;
  const peId = row?.pe?.id;
  const [bars, setBars] = useState<SeriesPoint[] | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!ceId || !peId) return;
    let live = true;
    setBars(null);
    setErr('');
    const load = async (): Promise<void> => {
      try {
        const [a, b] = await Promise.all([ensureSymbol(ceId), ensureSymbol(peId)]);
        if (!a || !b) throw new Error('These contracts are not in your broker’s list.');
        const [ca, cb] = await Promise.all([data.registry.providerForSymbol(a).history(a, '5m', { limit: 120 }), data.registry.providerForSymbol(b).history(b, '5m', { limit: 120 })]);
        if (live) setBars(lastSession(straddleSeries(ca, cb)));
      } catch (e) {
        if (live) {
          setErr(e instanceof Error ? e.message : 'Could not load the price history.');
          setBars((cur) => cur ?? []);
        }
      }
    };
    void load();
    const iv = setInterval(() => {
      if (!document.hidden) void load();
    }, 300_000);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, [ceId, peId]);

  const nowSec = Date.now() / 1000;
  const lastBar = bars && bars.length ? bars[bars.length - 1] : undefined;
  const fresh = !!lastBar && nowSec - lastBar.t < 900; // a live price is added only while the market is open (the last bar is recent)
  const points = bars ? (fresh ? withLive(bars, t.straddle, nowSec, 300) : bars) : [];
  const stats = seriesStats(points);
  const label = row ? `${strikeLabel(row.strike)}` : '';

  return (
    <div class="tw-straddle">
      <div class="tw-stats">
        <Stat k={`${label} straddle`} v={t.straddle !== undefined ? inr2(t.straddle) : stats ? inr2(stats.last) : '·'} title="Call price + put price at the money strike" />
        {stats ? <Stat k="Day change" v={`${signed(stats.change)} (${signedPct(stats.changePct)})`} cls={tone(stats.change)} title="Change since the first bar of the day" /> : null}
        {stats ? <Stat k="High / low" v={`${inr2(stats.high)} / ${inr2(stats.low)}`} /> : null}
        {t.move ? <Stat k="Expected move" v={`±${inr(t.move.pts)} (${t.move.pct.toFixed(2)}%)`} title="Roughly what the straddle’s price says the market expects the underlying to move by expiry. A guide, not a promise." /> : null}
      </div>
      {bars === null ? (
        <div class="tw-empty">
          <span class="spinner" />
        </div>
      ) : points.length < 2 ? (
        <div class="tw-empty" data-testid="straddle-empty">
          {err ? err : 'No bars for this strike yet today (the market may be closed).'}
        </div>
      ) : (
        <StraddleLine points={points} label={`${label} straddle`} />
      )}
      <div class="tw-note">Call + put closing prices, 5-minute bars, today. A line of the two prices added together — not a candle chart.</div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ payoff

export function PayoffWidget() {
  return (
    <Gate>
      <PayoffBody />
    </Gate>
  );
}

function PayoffBody() {
  const t = useTrader();
  const chain = t.chain!;
  const rev = paperTick.value;
  void rev;
  const legs = legsFromPositions(paperBook.state.positions, chain.underlying, chain.expiry);
  const sum = summarise(legs);
  const spot = t.spot?.ltp ?? t.fut?.ltp;
  if (legs.length === 0)
    return (
      <div class="tw-empty" data-testid="payoff-empty">
        Open a {chain.underlying} {expiryShort(chain.expiry)} option position (paper) and its profit and loss at expiry is drawn here.
      </div>
    );
  const now = spot !== undefined ? legs.reduce((s, l) => s + (l.right === 'CE' ? Math.max(0, spot - l.strike) : Math.max(0, l.strike - spot)) * l.qty - l.entry * l.qty, 0) : undefined;
  return (
    <div class="tw-payoff">
      <div class="tw-stats">
        <Stat k="Max profit" v={sum.maxProfit === null ? 'Unlimited' : signed(sum.maxProfit)} cls="up" />
        <Stat k="Max loss" v={sum.maxLoss === null ? 'Unlimited' : signed(sum.maxLoss)} cls="down" />
        <Stat k="Breakeven" v={sum.breakevens.length ? sum.breakevens.map((b) => inr(b)).join(' · ') : '–'} />
        <Stat k="If it closes here" v={signed(now)} cls={tone(now)} title="Profit or loss at expiry if the underlying finishes at today’s price" />
      </div>
      <PayoffChart legs={legs} spot={spot} />
      <div class="tw-note">At expiry only, for your paper positions in this expiry. Before expiry the real curve is smoother (time value, volatility) — not drawn here.</div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ key levels

export function LevelsWidget() {
  return (
    <Gate>
      <LevelsBody />
    </Gate>
  );
}

function LevelsBody() {
  const t = useTrader();
  const chain = t.chain!;
  const spot = t.spot?.ltp ?? t.fut?.ltp;
  const oi = t.oi;
  const tot = oi ? totals(oi.rows) : undefined;
  const [unit] = useOiUnit();
  const atmRow = t.atm >= 0 ? t.rows[t.atm] : undefined;
  const R = (k: string, v: preact.ComponentChildren, cls = '', title?: string) => (
    <div class="tw-lv" title={title}>
      <span class="k">{k}</span>
      <span class={`v num ${cls}`}>{v}</span>
    </div>
  );
  return (
    <div class="tw-levels" data-testid="tm-levels">
      {R(chain.underlying, spot !== undefined ? formatPrice(spot, 2) : '·', '', 'Price of the underlying')}
      {R('ATM strike', atmRow ? strikeLabel(atmRow.strike) : '·', '', 'The strike nearest the price')}
      {R('ATM straddle', t.straddle !== undefined ? inr2(t.straddle) : '·')}
      {t.move && spot !== undefined ? R('Expected range', `${inr(spot - t.move.pts)} – ${inr(spot + t.move.pts)}`, '', 'Price ± the straddle’s price: where the market roughly expects it to stay until expiry') : null}
      {oi ? (
        <>
          {R('Resistance', peakStrike(oi.rows, 'ce') !== undefined ? strikeLabel(peakStrike(oi.rows, 'ce') as number) : '–', 'down', 'Strike with the most call open interest')}
          {R('Support', peakStrike(oi.rows, 'pe') !== undefined ? strikeLabel(peakStrike(oi.rows, 'pe') as number) : '–', 'up', 'Strike with the most put open interest')}
          {R('Max pain', maxPainOf(oi.rows) !== undefined ? strikeLabel(maxPainOf(oi.rows) as number) : '–', '', 'The strike where option buyers lose the most at expiry')}
          {R('PCR', pcr(oi.rows)?.toFixed(2) ?? '–', '', 'Put OI ÷ call OI')}
          {tot ? R('Call OI', fmtOi(inUnit(tot.ce, unit, t.lot)), 'down') : null}
          {tot ? R('Put OI', fmtOi(inUnit(tot.pe, unit, t.lot)), 'up') : null}
          <div class="tw-note">OI as of {clockLabel(oi.at)}{oi.partial ? ` · ${oi.rows.length} strikes near the money` : ''}. A snapshot from your broker, refreshed about every 45 s.</div>
        </>
      ) : t.oiProblem ? (
        <div class="tw-note" data-testid="tm-levels-oi-problem">
          Open interest: {t.oiProblem.message}{' '}
          {t.oiProblem.code !== 'oi_unavailable' && t.oiProblem.code !== 'fno_unavailable' ? (
            <button class="btn" style="height:22px;padding:0 8px" onClick={t.oiRetry}>
              Try again
            </button>
          ) : null}
        </div>
      ) : (
        <div class="tw-note">
          <span class="spinner" style="width:11px;height:11px;vertical-align:-1px" /> loading open interest…
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ open interest chart

export function OiChartWidget() {
  return (
    <Gate>
      <OiChartBody />
    </Gate>
  );
}

function OiChartBody() {
  const t = useTrader();
  const [mode, setMode] = useState<OiMode>('oi');
  const [drawn, setDrawn] = useState(16);
  const [unit] = useOiUnit();
  const [ref, { w }] = useSize<HTMLDivElement>();
  const oi = t.oi;
  return (
    <div class="tw-oi" ref={ref}>
      {oi ? (
        <>
          <OiChartControls mode={mode} setMode={setMode} hasPrev={oi.hasPrev} strikes={drawn} setStrikes={setDrawn} available={oi.rows.length} />
          <OiChart oi={oi} rows={oi.rows} mode={oi.hasPrev ? mode : 'oi'} unit={unit} lot={t.lot} spot={t.spot?.ltp ?? t.fut?.ltp} pain={maxPainOf(oi.rows)} maxStrikes={drawn} compact={w < 460} />
        </>
      ) : t.oiProblem ? (
        <div class="tw-empty" data-testid="tm-oi-problem">
          Open interest: {t.oiProblem.message}
        </div>
      ) : (
        <div class="tw-empty">
          <span class="spinner" />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ quick trade

const BUTTONS: Array<{ kind: StrategyKind; side: TradeSide; text: string; hint: string }> = [
  { kind: 'straddle', side: 'SELL', text: 'Sell straddle', hint: 'Sell the call and the put at the money strike' },
  { kind: 'straddle', side: 'BUY', text: 'Buy straddle', hint: 'Buy the call and the put at the money strike' },
  { kind: 'strangle', side: 'SELL', text: 'Sell strangle', hint: 'Sell a call and a put, two strikes out of the money each' },
  { kind: 'strangle', side: 'BUY', text: 'Buy strangle', hint: 'Buy a call and a put, two strikes out of the money each' },
  { kind: 'ironfly', side: 'SELL', text: 'Sell iron fly', hint: 'Sell the straddle and buy a call and a put further out, to cap the loss' },
];

export function StrategiesWidget() {
  return (
    <Gate>
      <StrategiesBody />
    </Gate>
  );
}

function StrategiesBody() {
  const t = useTrader();
  const chain = t.chain!;
  const [lots, setLots] = useState(1);
  const mode = tradeMode.value;
  const ready = t.atm >= 0;
  const set = (n: number): void => setLots(Math.max(1, Math.min(MAX_LOTS, Math.round(n) || 1)));
  return (
    <div class="tw-strat" data-testid="tm-strategies" title={`Opens a ${KIND_NAME.straddle}, strangle or iron fly in Paper at the prices shown. You review every leg first.`}>
      <div class="tw-lots">
        <span>Lots</span>
        <button class="tw-step" aria-label="One lot less" onClick={() => set(lots - 1)} disabled={lots <= 1}>
          <Minus size={14} />
        </button>
        <input class="tw-lotsin" type="number" min={1} max={MAX_LOTS} value={lots} aria-label="Number of lots" data-testid="tm-lots" onInput={(e) => set(Number((e.currentTarget as HTMLInputElement).value))} />
        <button class="tw-step" aria-label="One lot more" onClick={() => set(lots + 1)} disabled={lots >= MAX_LOTS}>
          <Plus size={14} />
        </button>
        <span class="muted num">{t.lot ? `= ${lots * t.lot} units` : ''}</span>
      </div>
      <div class="tw-sbtns">
        {BUTTONS.map((b) => {
          const r = planStrategy(b.kind, b.side, t.rows, t.atm, lots, { straddlePrice: t.straddle, expiry: chain.expiry });
          const cost = r.ok ? planCost(r.plan, t.ltp) : undefined;
          return (
            <button
              key={`${b.kind}-${b.side}`}
              class={`tw-sbtn ${b.side === 'SELL' ? 'sell' : 'buy'}`}
              data-testid={`tm-${b.side.toLowerCase()}-${b.kind}`}
              title={b.hint}
              disabled={!ready}
              onClick={() => (r.ok ? openReview(r.plan) : toast('Cannot plan this', r.message, 'warn'))}
            >
              <b>{b.text}</b>
              <span class="num">{cost?.net !== undefined ? `${cost.net >= 0 ? 'collect' : 'pay'} ≈ ₹${inr(Math.abs(cost.net))}` : ready ? 'waiting for prices' : '…'}</span>
            </button>
          );
        })}
      </div>
      {mode === 'live' ? (
        <div class="tw-note">Live mode: several orders at once are Paper only. Switch to Paper in the header to use these; in Live, place one leg at a time from the chain.</div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ the catalogue

export const WIDGET_VIEWS: Record<WidgetId, { Body: () => preact.JSX.Element; Extra?: () => preact.JSX.Element }> = {
  chart: { Body: ChartWidget, Extra: ChartExtra },
  chain: { Body: ChainWidget },
  positions: { Body: PositionsWidget },
  straddle: { Body: StraddleWidget },
  payoff: { Body: PayoffWidget },
  levels: { Body: LevelsWidget },
  oichart: { Body: OiChartWidget },
  strategies: { Body: StrategiesWidget },
};
