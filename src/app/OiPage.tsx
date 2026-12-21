// Full-screen Sensibull-style Open Interest workspace (laptop / desktop).
// Left rail: underlying picker, expiries with days-to-expiry, strike range (Min / Max steppers + Show All / 5 / 10 / 15 / 20 / 25 above & below ATM), Qty / Lots.
// Main area: OI Change (default) / Open Interest underline tabs, quick summary chips, Refresh button, wide OiChart with floating tooltip OVER the bar,
// and bottom totals strip showing Put OI change / Call OI change (and total OI) for the selected strike range.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ChevronDown, ChevronLeft, ExternalLink, RefreshCw, RotateCcw } from 'lucide-preact';
import type { FnoChain } from '../../shared/protocol';
import { formatPrice } from '../chart/format';
import { expiryShort, strikeLabel, underlyingOf } from '../data/fno';
import { daysToExpiry, filterStrikeRange, fmtOi, inUnit, maxPain as maxPainOf, pcr, peakStrike, totals, windowAround } from '../data/oi';
import { workspace } from '../state/workspace';
import { Trouble, Underlyings, problemOf, useOiFeed, useOiUnit, type Problem } from './fnoShared';
import { OI_RANGE_PRESETS, OiChart, clockLabel, oiBaselineNote, type OiMode } from './OiPanels';
import { brokerEpoch, data, openChain, useSymbol } from './store';

const KEY = 'hdc.oi.under';
const DEFAULT_UNDER = 'NIFTY';
const loadUnder = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const saveUnder = (u: string): void => {
  try {
    localStorage.setItem(KEY, u);
  } catch {
    /* private window */
  }
};

interface Px {
  ltp: number;
  pc?: number;
}

export function OiPage() {
  const client = data.india.client;
  const ws = workspace.value;
  const panel = ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0];
  const sym = useSymbol(panel?.symbolId);
  const fromChart = underlyingOf(sym);

  const [under, setUnder] = useState<string>(() => fromChart ?? loadUnder() ?? DEFAULT_UNDER);
  const [picking, setPicking] = useState(false);
  const manual = useRef(false);
  const [expiry, setExpiry] = useState<string | undefined>(undefined);
  const [chain, setChain] = useState<FnoChain | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [spot, setSpot] = useState<Px | undefined>(undefined);
  const [fut, setFut] = useState<Px | undefined>(undefined);
  const [unit, setUnit] = useOiUnit();
  const [mode, setMode] = useState<OiMode>('change');
  const [drawn, setDrawn] = useState<number>(20);
  const [minStrike, setMinStrike] = useState<number | null>(null);
  const [maxStrike, setMaxStrike] = useState<number | null>(null);
  const epoch = brokerEpoch.value;

  useEffect(() => {
    if (manual.current || !fromChart || fromChart === under) return;
    setUnder(fromChart);
    setExpiry(undefined);
  }, [fromChart]);

  const choose = (name: string): void => {
    manual.current = true;
    saveUnder(name);
    setPicking(false);
    if (name !== under) {
      setUnder(name);
      setExpiry(undefined);
      setMinStrike(null);
      setMaxStrike(null);
    }
  };

  // Load option chain (expiries, lot size, spot/fut ids)
  useEffect(() => {
    let live = true;
    setChain(null);
    setProblem(null);
    setSpot(undefined);
    setFut(undefined);
    setMinStrike(null);
    setMaxStrike(null);
    client.fnoChain(under, expiry).then(
      (c) => live && setChain(c),
      (e) => live && setProblem(problemOf(e)),
    );
    return () => {
      live = false;
    };
  }, [under, expiry, attempt, epoch]);

  // Underlying & future price stream
  const centreId = chain ? (chain.spot ?? chain.fut?.id) : undefined;
  const futId = chain?.fut?.id;
  const spotRef = useRef<number | undefined>(undefined);
  spotRef.current = chain?.spot ? spot?.ltp : (fut?.ltp ?? spot?.ltp);

  useEffect(() => {
    if (!centreId) return;
    let live = true;
    let wait: ReturnType<typeof setTimeout> | null = null;
    let latest: Px | undefined;
    const show = (p: Px): void => {
      latest = p;
      if (wait) return;
      wait = setTimeout(() => {
        wait = null;
        if (live && latest) setSpot(latest);
      }, 250);
    };
    client.json<{ ltp: number }>(`/api/in/quote?sym=${encodeURIComponent(centreId)}`).then(
      (r) => live && Number.isFinite(r.ltp) && r.ltp > 0 && setSpot((cur) => cur ?? { ltp: r.ltp }),
      () => undefined,
    );
    const off = client.subscribeTicks(centreId, (t) => show({ ltp: t.ltp, pc: t.pc }));
    return () => {
      live = false;
      if (wait) clearTimeout(wait);
      off();
    };
  }, [centreId]);

  useEffect(() => {
    if (!futId) return;
    let live = true;
    const off = client.subscribeTicks(futId, (t) => live && setFut({ ltp: t.ltp, pc: t.pc }));
    return () => {
      live = false;
      off();
    };
  }, [futId]);

  const { oi, problem: oiProblem, refreshing, retry: oiRetry } = useOiFeed(
    chain,
    () => spotRef.current,
    (chain?.spot ? spot?.ltp : (fut?.ltp ?? spot?.ltp)) !== undefined,
  );

  const lot = chain?.fut?.lot ?? chain?.rows.find((r) => r.ce)?.ce?.lot;
  const price = chain?.spot ? spot?.ltp : (spot?.ltp ?? fut?.ltp);
  const prevClose = chain?.spot ? spot?.pc : (spot?.pc ?? fut?.pc);
  const spotChg = price !== undefined && prevClose ? price - prevClose : undefined;
  const spotPct = spotChg !== undefined && prevClose ? (spotChg / prevClose) * 100 : undefined;

  // Compute strikes list & step
  const availableStrikes = useMemo(() => (oi?.rows ?? []).map((r) => r.strike), [oi]);
  const strikeStep = useMemo(() => {
    if (availableStrikes.length < 2) return 50;
    let best = Infinity;
    for (let i = 1; i < availableStrikes.length; i++) {
      const d = availableStrikes[i] - availableStrikes[i - 1];
      if (d > 0 && d < best) best = d;
    }
    return Number.isFinite(best) ? best : 50;
  }, [availableStrikes]);

  const hasCustomBounds = minStrike !== null || maxStrike !== null;
  const visibleRows = useMemo(() => {
    const all = oi?.rows ?? [];
    if (hasCustomBounds) return filterStrikeRange(all, minStrike, maxStrike);
    return windowAround(all, price, drawn);
  }, [oi, hasCustomBounds, minStrike, maxStrike, price, drawn]);

  const effMin = minStrike ?? (visibleRows[0]?.strike ?? availableStrikes[0] ?? 0);
  const effMax = maxStrike ?? (visibleRows[visibleRows.length - 1]?.strike ?? availableStrikes[availableStrikes.length - 1] ?? 0);

  const stepBound = (which: 'min' | 'max', dir: -1 | 1): void => {
    if (availableStrikes.length === 0) return;
    const lo = availableStrikes[0];
    const hi = availableStrikes[availableStrikes.length - 1];
    if (which === 'min') {
      const cur = minStrike ?? effMin;
      const next = Math.max(lo, Math.min((maxStrike ?? effMax) - strikeStep, cur + dir * strikeStep));
      setMinStrike(next);
      if (maxStrike === null) setMaxStrike(effMax);
    } else {
      const cur = maxStrike ?? effMax;
      const next = Math.min(hi, Math.max((minStrike ?? effMin) + strikeStep, cur + dir * strikeStep));
      setMaxStrike(next);
      if (minStrike === null) setMinStrike(effMin);
    }
  };

  const resetRange = (): void => {
    setMinStrike(null);
    setMaxStrike(null);
    setDrawn(20);
  };

  const tot = useMemo(() => totals(visibleRows), [visibleRows]);
  const pain = useMemo(() => maxPainOf(visibleRows), [visibleRows]);
  const sup = useMemo(() => peakStrike(visibleRows, 'pe'), [visibleRows]);
  const res = useMemo(() => peakStrike(visibleRows, 'ce'), [visibleRows]);
  const ratio = useMemo(() => pcr(visibleRows), [visibleRows]);
  const scaled = (n: number): number => inUnit(n, unit, lot);
  const todayLabel = useMemo(() => {
    const d = new Date((oi?.at ?? Date.now()) + 5.5 * 3_600_000);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
  }, [oi?.at]);

  return (
    <div class="oi-page" data-testid="oi-page">
      {/* Left Sensibull-style control rail */}
      <aside class="oi-rail" aria-label="Open interest controls">
        {picking ? (
          <div class="oi-card oi-picker-card">
            <div class="oi-card-head">
              <button class="ibtn" aria-label="Back" onClick={() => setPicking(false)}>
                <ChevronLeft size={17} />
              </button>
              <span class="oi-card-title">Pick underlying</span>
            </div>
            <Underlyings onPick={choose} />
          </div>
        ) : (
          <>
            <div class="oi-card oi-card-under">
              <button class="oi-under-big" data-testid="oi-under" onClick={() => setPicking(true)} title="Change underlying">
                <div class="u-left">
                  <span class="nm">{under}</span>
                  {price !== undefined ? (
                    <span class="px num" data-testid="oi-spot">
                      {formatPrice(price, 2)}
                    </span>
                  ) : null}
                  {spotPct !== undefined ? (
                    <span class={`pct num ${spotPct >= 0 ? 'up' : 'down'}`}>
                      {spotPct >= 0 ? '+' : ''}
                      {spotPct.toFixed(2)}%
                    </span>
                  ) : null}
                </div>
                <ChevronDown size={16} />
              </button>
              <div class="oi-under-actions">
                <button class="btn" data-testid="oi-open-chain" onClick={() => openChain(under, ws.active)}>
                  <ExternalLink size={13} /> Option Chain
                </button>
                <div class="seg sm" role="group" aria-label="Open interest unit">
                  <button class={unit === 'qty' ? 'on' : ''} aria-pressed={unit === 'qty'} data-testid="oi-unit-qty" onClick={() => setUnit('qty')}>
                    Qty
                  </button>
                  <button class={unit === 'lots' ? 'on' : ''} aria-pressed={unit === 'lots'} data-testid="oi-unit-lots" onClick={() => setUnit('lots')}>
                    Lots
                  </button>
                </div>
              </div>
            </div>

            {chain ? (
              <div class="oi-card oi-card-exp">
                <div class="oi-card-head">
                  <span class="oi-card-title">Expiry</span>
                </div>
                <div class="oi-exp-list" role="radiogroup" aria-label="Expiry">
                  {chain.expiries.slice(0, 8).map((e) => {
                    const d = daysToExpiry(e);
                    const on = e === chain.expiry;
                    return (
                      <button
                        key={e}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        class={`oi-exp-item${on ? ' on' : ''}`}
                        data-testid={`oi-exp-${e}`}
                        onClick={() => {
                          if (!on) {
                            setExpiry(e);
                            setMinStrike(null);
                            setMaxStrike(null);
                          }
                        }}
                      >
                        <span class={`oi-chk${on ? ' on' : ''}`} aria-hidden="true" />
                        <span class="lbl">{expiryShort(e)}</span>
                        {d !== undefined ? <span class="days">{d === 0 ? 'Today' : `${d}d`}</span> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div class="oi-card oi-card-range" data-testid="oi-range-card">
              <div class="oi-card-head">
                <span class="oi-card-title">Strike Range</span>
                <button class="oi-reset-btn" type="button" onClick={resetRange} title="Reset strike range">
                  <RotateCcw size={12} /> Reset
                </button>
              </div>

              {availableStrikes.length > 0 ? (
                <div class="oi-minmax">
                  <div class="oi-mm-box">
                    <span class="lbl">Min</span>
                    <div class="oi-mm-ctrl">
                      <button type="button" aria-label="Decrease minimum strike" onClick={() => stepBound('min', -1)} disabled={effMin <= availableStrikes[0]}>
                        −
                      </button>
                      <span class="num">{strikeLabel(effMin)}</span>
                      <button type="button" aria-label="Increase minimum strike" onClick={() => stepBound('min', 1)} disabled={effMin + strikeStep >= effMax}>
                        +
                      </button>
                    </div>
                  </div>
                  <div class="oi-mm-box">
                    <span class="lbl">Max</span>
                    <div class="oi-mm-ctrl">
                      <button type="button" aria-label="Decrease maximum strike" onClick={() => stepBound('max', -1)} disabled={effMax - strikeStep <= effMin}>
                        −
                      </button>
                      <span class="num">{strikeLabel(effMax)}</span>
                      <button type="button" aria-label="Increase maximum strike" onClick={() => stepBound('max', 1)} disabled={effMax >= availableStrikes[availableStrikes.length - 1]}>
                        +
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              <div class="oi-range-label">Strikes above and below ATM</div>
              <div class="oi-range-pills" role="group" aria-label="Strikes above and below ATM">
                {OI_RANGE_PRESETS.map((n) => {
                  const active = !hasCustomBounds && drawn === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      class={`oi-rpill${active ? ' on' : ''}`}
                      aria-pressed={active}
                      data-testid={`oi-win-${n || 'all'}`}
                      onClick={() => {
                        setMinStrike(null);
                        setMaxStrike(null);
                        setDrawn(n);
                      }}
                    >
                      {n === 0 ? 'Show All' : String(n)}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </aside>

      {/* Main full-width Sensibull-style OI stage */}
      <section class="oi-stage" aria-label="Open interest chart">
        <div class="oi-stage-top">
          <div class="oi-mode-tabs" role="tablist" aria-label="Open interest view">
            <button
              role="tab"
              aria-selected={mode === 'change'}
              class={mode === 'change' ? 'on' : ''}
              data-testid="oi-mode-change"
              onClick={() => setMode('change')}
            >
              OI Change
            </button>
            <button
              role="tab"
              aria-selected={mode === 'oi'}
              class={mode === 'oi' ? 'on' : ''}
              data-testid="oi-mode-oi"
              onClick={() => setMode('oi')}
            >
              Open Interest
            </button>
          </div>

          <div class="oi-stage-meta">
            {oi ? (
              <>
                <span class="meta-chip" title="Put-call ratio over displayed strikes">
                  PCR <b class="num" data-testid="oc-pcr">{ratio !== undefined ? ratio.toFixed(2) : '—'}</b>
                </span>
                <span class="meta-chip">
                  Max Pain <b class="num" data-testid="oc-maxpain">{pain !== undefined ? strikeLabel(pain) : '—'}</b>
                </span>
                <span class="meta-chip sup">
                  Sup <b class="num" data-testid="oc-sup">{sup !== undefined ? strikeLabel(sup) : '—'}</b>
                </span>
                <span class="meta-chip res">
                  Res <b class="num" data-testid="oc-res">{res !== undefined ? strikeLabel(res) : '—'}</b>
                </span>
              </>
            ) : null}
            <button
              class={`btn oi-ref-btn${refreshing ? ' spin' : ''}`}
              type="button"
              onClick={oiRetry}
              title="Refresh open interest now"
              data-testid="oi-refresh"
            >
              <RefreshCw size={13} />
              <span class="hide-sm">{oi ? clockLabel(oi.at) : 'Refresh'}</span>
            </button>
          </div>
        </div>

        <div class="oi-stage-card">
          {problem ? (
            <Trouble p={problem} retry={() => setAttempt((n) => n + 1)} />
          ) : !chain ? (
            <div class="empty oi-empty">
              <span class="spinner" />
              <span>Loading option chain…</span>
            </div>
          ) : oi ? (
            <>
              <div class="oi-stage-subhead">
                <h2 class="oi-title">
                  {mode === 'change' ? `OI Change on ${todayLabel}` : `Open Interest on ${todayLabel}`}
                  <span class="oi-title-tag">{visibleRows.length} strikes</span>
                </h2>
                <div class="oi-quick-switch">
                  <span class="muted">{oiBaselineNote(oi)}</span>
                  <label class="oi-show-toggle" title="Quickly toggle between OI Change and Open Interest">
                    <input
                      type="checkbox"
                      checked={mode === 'oi'}
                      onChange={(e) => setMode((e.currentTarget as HTMLInputElement).checked ? 'oi' : 'change')}
                    />
                    <span>Show OI</span>
                  </label>
                </div>
              </div>

              <OiChart
                oi={oi}
                rows={visibleRows}
                mode={mode}
                unit={unit}
                lot={lot}
                spot={price}
                pain={pain}
                maxStrikes={0}
                fullWidth
                preFiltered
                hideBottomDetail
              />

              {/* Sensibull-style bottom totals strip: strictly Change OI when on OI Change, strictly Total OI when on Open Interest */}
              <div class="oi-totals-bar" data-testid="oi-totals-bar">
                <div class="oi-tot-pill">{mode === 'change' ? `Change on ${todayLabel}` : `Totals on ${todayLabel}`}</div>
                {mode === 'change' ? (
                  <div class="oi-tot-col">
                    <div class="oi-tot-row pe">
                      <span class="k">Put OI change</span>
                      <span class={`v num ${tot.peChg !== undefined ? (tot.peChg >= 0 ? 'up' : 'down') : ''}`}>
                        {tot.peChg !== undefined ? fmtOi(scaled(tot.peChg), true) : '—'}
                      </span>
                    </div>
                    <div class="oi-tot-row ce">
                      <span class="k">Call OI change</span>
                      <span class={`v num ${tot.ceChg !== undefined ? (tot.ceChg >= 0 ? 'up' : 'down') : ''}`}>
                        {tot.ceChg !== undefined ? fmtOi(scaled(tot.ceChg), true) : '—'}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div class="oi-tot-col">
                    <div class="oi-tot-row pe">
                      <span class="k">Put OI</span>
                      <span class="v num">{fmtOi(scaled(tot.pe))}</span>
                    </div>
                    <div class="oi-tot-row ce">
                      <span class="k">Call OI</span>
                      <span class="v num">{fmtOi(scaled(tot.ce))}</span>
                    </div>
                  </div>
                )}
                <div class="oi-tot-col">
                  <div class="oi-tot-row">
                    <span class="k">{under} Spot</span>
                    <span class="v num">{price !== undefined ? formatPrice(price, 2) : '—'}</span>
                  </div>
                  <div class="oi-tot-row">
                    <span class="k">Refreshed</span>
                    <span class="v num">{clockLabel(oi.at)}</span>
                  </div>
                </div>
              </div>
            </>
          ) : oiProblem ? (
            <div class="empty oi-empty" data-testid="oi-problem" data-code={oiProblem.code}>
              <div>Open interest: {oiProblem.message}</div>
              {oiProblem.code !== 'oi_unavailable' && oiProblem.code !== 'fno_unavailable' ? (
                <button class="btn" onClick={oiRetry}>
                  Try again
                </button>
              ) : null}
            </div>
          ) : (
            <div class="empty oi-empty">
              <span class="spinner" />
              <span>Fetching open interest snapshot…</span>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
