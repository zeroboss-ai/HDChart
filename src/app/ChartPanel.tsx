// One chart panel: header (symbol, intervals, chart type, tools), the chart itself, legend, replay bar,
// status overlays and the feed badge. All chart logic lives in ChartController.

import { useEffect, useRef, useState } from 'preact/hooks';
import { ArrowDown, ArrowUp, BarChart3, Bell, Camera, ChevronDown, Copy, Crosshair, Eye, EyeOff, GitCompare, Layers, Maximize, Palette, Pause, Play, Rewind, SkipForward, StepForward, Settings2, Square, X, Lock, PenLine } from 'lucide-preact';
import { ChartController, COMPARE_COLOR, type PriceLineSpec } from '../chart/controller';
import { getCustomInfo, getIndicatorDef } from '../indicators/registry';
import { REPLAY_SPEEDS } from '../engine/replay';
import { INTERVALS, type Interval, type SymbolInfo } from '../types';
import type { FlowInfo } from '../chart/orderflow/flow';
import { CHART_TYPES, FP_MULTS, mutate, setActive, updatePanel, workspace, type ChartType, type PanelState, type ScaleMode } from '../state/workspace';
import { alertList } from './alertsRuntime';
import { alertDraft, controllers, data, dialog, mobileDraw, openChain, openSearch, setPanelInterval, sideTab, syncCrosshair, syncRange, toast, useProviderStatus, useSymbol } from './store';
import { FeedBadge, MenuItem, Popover, usePopover } from './ui';
import { DrawingLayer } from './drawingsHook';
import { BrandName, Logo } from './Logo';
import { chartOrders, draftFor, type OrderChip } from './chartOrders';
import { ChartTradeButtons } from './ChartTrade';
import { canTrade, draftOrder, errText, liveOrders, livePositions, paperBook, paperTick, refreshLiveLists, tradeApi, tradeMode } from './trade';
import { isContractId, underlyingFromId, underlyingOf } from '../data/fno';

const QUICK: Interval[] = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'];
/** one honest line about what the order-flow layers are showing (or why they show nothing) */
function describeFlow(panel: PanelState, sym: SymbolInfo | null | undefined, info: FlowInfo | null): { text: string; warn: boolean } | null {
  if (!sym) return null;
  if (panel.chartType === 'footprint') {
    if (!sym.hasTrades && !sym.tradesApprox) return { text: 'FOOTPRINT needs trades — none available for this symbol, showing candles', warn: true };
    const approx = !sym.hasTrades && sym.tradesApprox === true;
    if (!info || !info.trades || info.tradeCount === 0) return { text: 'FOOTPRINT builds from live trades received while this chart is open — waiting for trades…', warn: false };
    const since = new Date(info.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return { text: `FOOTPRINT · ${approx ? 'ESTIMATED from quote updates (tick rule), not real trades' : 'live trades'} · since ${since} · ${info.tradeCount.toLocaleString('en-US')} trades`, warn: approx };
  }
  if (panel.heatmap && sym.hasDepth) {
    if (!info || !info.depth || info.depthCount === 0) return { text: 'HEATMAP builds from live order-book depth received while this chart is open — waiting…', warn: false };
    return { text: 'HEATMAP · live order-book depth since this chart was opened', warn: false };
  }
  return null;
}

const TYPE_LABEL: Record<ChartType, string> = { candles: 'Candles', hollow: 'Hollow candles', heikin: 'Heikin Ashi', bars: 'OHLC bars', line: 'Line', area: 'Area', baseline: 'Baseline', footprint: 'Footprint' };

/** `extraLines`: more price lines for the page that hosts this chart (Trader Mode draws breakevens and short strikes this way) */
export function ChartPanel({ panel, single, extraLines }: { panel: PanelState; single: boolean; extraLines?: PriceLineSpec[] }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [ctrl, setCtrl] = useState<ChartController | null>(null);
  const sym = useSymbol(panel.symbolId);
  const cmpSym = useSymbol(panel.compare);
  const [ctx, setCtx] = useState<{ rect: DOMRect; price: number | null } | null>(null);
  const ws = workspace.value;
  const active = ws.active === panel.id;
  const provider = sym ? data.registry.provider(sym.provider) : undefined;
  const status = useProviderStatus(provider, sym);
  const typeMenu = usePopover();
  const moreMenu = usePopover();
  const ivMenu = usePopover();

  // ---- create / destroy the controller with the panel
  useEffect(() => {
    const c = new ChartController(hostRef.current!, {
      hub: data.hub,
      getTz: () => workspace.peek().tz,
      onCrosshair: (t) => syncCrosshair(panel.id, t),
      onVisibleRange: (a, b) => syncRange(panel.id, a, b),
      onFocus: () => setActive(panel.id),
    });
    controllers.set(panel.id, c);
    setCtrl(c);
    return () => {
      controllers.delete(panel.id);
      c.destroy();
      setCtrl(null);
    };
  }, [panel.id]);

  // ---- push state into the controller
  useEffect(() => {
    if (ctrl) ctrl.setChartType(panel.chartType);
  }, [ctrl, panel.chartType]);
  useEffect(() => {
    if (ctrl) ctrl.setScale(panel.scale);
  }, [ctrl, panel.scale]);
  useEffect(() => {
    if (ctrl) ctrl.setShowVolume(panel.showVolume);
  }, [ctrl, panel.showVolume]);
  useEffect(() => {
    if (ctrl) ctrl.setOrderFlow({ volumeProfile: panel.volumeProfile, heatmap: panel.heatmap, fpMult: panel.fpMult });
  }, [ctrl, panel.volumeProfile, panel.heatmap, panel.fpMult]);
  useEffect(() => {
    if (ctrl && sym) ctrl.setSymbol(sym, panel.interval);
  }, [ctrl, sym, panel.interval]);
  useEffect(() => {
    if (ctrl) ctrl.setIndicators(panel.indicators);
  }, [ctrl, panel.indicators]);
  useEffect(() => {
    if (ctrl) ctrl.refreshTimeAxis();
  }, [ctrl, ws.tz]);
  useEffect(() => {
    if (ctrl) ctrl.setCompare(panel.compare && cmpSym ? cmpSym : null);
  }, [ctrl, panel.compare, cmpSym]);

  // ---- price lines on the chart: alerts, plus open orders and position entries (paper and live — a picture of what the Trade tab knows)
  const alerts = alertList.value;
  const paperRev = paperTick.value; // (read so the chart redraws when a paper order is placed, filled or cancelled)
  const liveO = liveOrders.value;
  const liveP = livePositions.value;
  const orders = chartOrders(sym, paperBook, { orders: liveO, positions: liveP });
  useEffect(() => {
    if (!ctrl || !sym) return;
    const lines = alerts
      .filter((a) => a.symbolId === sym.id && a.status === 'active' && a.cond.type === 'price')
      .map((a) => ({ id: a.id, price: (a.cond as { level: number }).level, color: '#f5b942', title: a.note ? `🔔 ${a.note}` : '🔔' }));
    ctrl.setPriceLines([...lines, ...chartOrders(sym, paperBook, { orders: liveO, positions: liveP }).lines, ...(extraLines ?? [])]);
  }, [ctrl, sym, alerts, paperRev, liveO, liveP, extraLines]);
  const [cancelling, setCancelling] = useState('');
  const cancelChip = async (c: OrderChip): Promise<void> => {
    if (c.kind === 'paper') {
      paperBook.cancel(c.id);
      return;
    }
    setCancelling(c.key);
    try {
      await tradeApi.cancel(c.id);
      toast('Cancel request sent', c.text);
    } catch (e) {
      toast('Could not cancel', errText(e), 'warn');
    } finally {
      setCancelling('');
      void refreshLiveLists();
    }
  };

  const legend = ctrl?.legend.value;
  const loading = ctrl?.loading.value ?? true;
  const error = ctrl?.error.value ?? null;
  const integrity = ctrl?.integrity.value ?? null;
  const rp = ctrl?.replayInfo.value;

  const flowNote = describeFlow(panel, sym, ctrl?.flowInfo.value ?? null);

  const needsIndiaLogin = sym?.provider === 'india' && status?.state === 'login';
  const unknownSymbol = sym === null;

  const toggleInd = (uid: string) => updatePanel(panel.id, { indicators: panel.indicators.map((i) => (i.uid === uid ? { ...i, visible: !i.visible } : i)) });
  const removeInd = (uid: string) => updatePanel(panel.id, { indicators: panel.indicators.filter((i) => i.uid !== uid) });

  const screenshot = () => {
    if (!ctrl) return;
    ctrl.screenshot().toBlob((b) => {
      if (!b) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = `${sym?.ticker ?? 'chart'}-${panel.interval}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
  };

  const addAlert = (level?: number | null) => {
    if (!sym) return;
    const last = level ?? ctrl?.candles().at(-1)?.c;
    alertDraft.value = { symbolId: sym.id, level: last };
    dialog.value = 'alert';
  };

  const compareChip = ctrl?.compareInfo.value ?? null;
  const startCompare = () => openSearch({ kind: 'compare', panelId: panel.id });
  const stopCompare = () => updatePanel(panel.id, { compare: undefined });
  const effScale: ScaleMode = panel.compare && panel.chartType !== 'footprint' ? 'percent' : panel.scale;

  /** right-click (or long-press) on the chart: menu at the pointer, with the price under it */
  const onContextMenu = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest('.legend, .replay, .overlay-msg, .max, .popover, .draw-bar, .draw-ui, input, textarea')) return;
    e.preventDefault();
    setActive(panel.id);
    const host = hostRef.current?.getBoundingClientRect();
    const price = ctrl && host ? ctrl.priceAtY(e.clientY - host.top) : null;
    const p = sym && price !== null ? Number(price.toFixed(sym.precision)) : price;
    setCtx({ rect: new DOMRect(e.clientX, e.clientY - 6, 0, 0), price: p });
  };
  const copyPrice = async (p: number) => {
    const text = sym ? p.toFixed(sym.precision) : String(p);
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied ' + text);
    } catch {
      toast('Could not copy', 'Your browser blocked clipboard access', 'warn');
    }
  };

  const ivLabel = (iv: Interval) => iv.replace('m', 'm').replace('1w', '1W').replace('1d', '1D');

  return (
    <section class={`panel${active ? ' active' : ''}`} onPointerDown={() => !active && setActive(panel.id)} data-panel={panel.id}>
      <div class="panel-head">
        <button class="symbtn" onClick={() => openSearch({ kind: 'panel', panelId: panel.id })} title="Change symbol (Ctrl/⌘ K)">
          <span>{sym?.ticker ?? panel.symbolId.split(':')[1]}</span>
          <span class="ex">{sym?.exchange ?? panel.symbolId.split(':')[0]}</span>
        </button>
        <span class="sep" />
        <div class="interval-row">
          {QUICK.map((iv) => (
            <button key={iv} class={`pill${panel.interval === iv ? ' on' : ''}`} data-lo={iv === '1m' || iv === '4h' || iv === '1w' ? '1' : undefined} onClick={() => setPanelInterval(panel.id, iv)}>
              {ivLabel(iv)}
            </button>
          ))}
          <button class={`pill${!QUICK.includes(panel.interval) ? ' on' : ''}`} onClick={ivMenu.toggle} aria-label="More intervals">
            {!QUICK.includes(panel.interval) ? ivLabel(panel.interval) : ''}
            <ChevronDown size={14} />
          </button>
          <Popover rect={ivMenu.rect} onClose={ivMenu.close}>
            {INTERVALS.map((iv) => (
              <MenuItem key={iv} on={panel.interval === iv} onClick={() => (setPanelInterval(panel.id, iv), ivMenu.close())}>
                {ivLabel(iv)}
              </MenuItem>
            ))}
          </Popover>
        </div>
        <span class="sep" />
        <button class="pill" onClick={typeMenu.toggle} title="Chart type">
          <BarChart3 size={16} />
          <span class="hide-sm">{TYPE_LABEL[panel.chartType]}</span>
          <ChevronDown size={14} />
        </button>
        <Popover rect={typeMenu.rect} onClose={typeMenu.close}>
          {CHART_TYPES.map((t) => (
            <MenuItem key={t} on={panel.chartType === t} onClick={() => (updatePanel(panel.id, { chartType: t }), typeMenu.close())}>
              {TYPE_LABEL[t]}
            </MenuItem>
          ))}
        </Popover>
        <button class="pill" onClick={() => (setActive(panel.id), (dialog.value = 'indicators'))} title="Indicators">
          <span style="font-weight:700;font-size:calc(15px * var(--ts, 1));line-height:1">ƒx</span>
          <span class="hide-sm">Indicators</span>
        </button>
        <button class="pill" onClick={() => (rp?.active ? ctrl?.stopReplay() : ctrl?.beginReplayPick())} title="Bar replay">
          <Rewind size={16} />
          <span class="hide-sm">Replay</span>
        </button>
        <button class="pill" onClick={() => addAlert()} title="Create alert">
          <Bell size={16} />
          <span class="hide-sm">Alert</span>
        </button>
        <button class={`pill${panel.compare ? ' on' : ''}`} onClick={startCompare} title="Compare with another symbol" data-testid="compare-btn">
          <GitCompare size={16} />
          <span class="hide-sm">Compare</span>
        </button>
        <span class="spacer" />
        <span class="head-end">
          <button class={`ibtn phone-only${mobileDraw.value ? ' on' : ''}`} data-testid="phone-draw" onClick={() => (mobileDraw.value = !mobileDraw.value)} aria-label="Drawing tools" aria-pressed={mobileDraw.value} title="Drawing tools">
            <PenLine size={17} />
          </button>
          <FeedBadge status={status} onClick={needsIndiaLogin || sym?.provider === 'india' ? () => (dialog.value = 'connect') : undefined} />
          <button class="ibtn" onClick={moreMenu.toggle} aria-label="Chart settings">
            <Settings2 size={17} />
          </button>
        </span>
        <Popover rect={moreMenu.rect} onClose={moreMenu.close} align="right">
          <div class="menu-title">Price scale</div>
          {(['normal', 'log', 'percent'] as ScaleMode[]).map((m) => (
            <MenuItem key={m} on={effScale === m} disabled={effScale !== m && effScale === 'percent' && !!panel.compare} onClick={() => (updatePanel(panel.id, { scale: m }), moreMenu.close())}>
              {m === 'normal' ? 'Regular' : m === 'log' ? 'Logarithmic' : 'Percentage'}
            </MenuItem>
          ))}
          <div class="menu-title">View</div>
          <MenuItem on={panel.showVolume} onClick={() => updatePanel(panel.id, { showVolume: !panel.showVolume })}>
            Volume
          </MenuItem>
          <MenuItem on={panel.volumeProfile} onClick={() => updatePanel(panel.id, { volumeProfile: !panel.volumeProfile })}>
            Volume profile (visible range)
          </MenuItem>
          {sym?.hasDepth ? (
            <MenuItem on={panel.heatmap} onClick={() => updatePanel(panel.id, { heatmap: !panel.heatmap })}>
              Depth heatmap
            </MenuItem>
          ) : null}
          {panel.chartType === 'footprint' ? (
            <>
              <div class="menu-title">Footprint rows</div>
              {FP_MULTS.map((m) => (
                <MenuItem key={m} on={panel.fpMult === m} onClick={() => updatePanel(panel.id, { fpMult: m })}>
                  {m === 1 ? 'Auto' : m < 1 ? 'Finer (½)' : `Coarser (×${m})`}
                </MenuItem>
              ))}
            </>
          ) : null}
          <MenuItem onClick={() => (ctrl?.fit(), moreMenu.close())}>Fit all data</MenuItem>
          <MenuItem onClick={() => (ctrl?.scrollToLatest(), moreMenu.close())} k="Alt+R">
            Jump to latest
          </MenuItem>
          <MenuItem icon={<Camera size={15} />} onClick={() => (screenshot(), moreMenu.close())}>
            Save screenshot
          </MenuItem>
          <div class="menu-title">Chart</div>
          <MenuItem icon={<GitCompare size={15} />} onClick={() => (moreMenu.close(), startCompare())}>
            Compare symbol…
          </MenuItem>
          {panel.compare ? (
            <MenuItem icon={<X size={15} />} onClick={() => (stopCompare(), moreMenu.close())}>
              Remove comparison
            </MenuItem>
          ) : null}
          {sym?.provider === 'india' || isContractId(panel.symbolId) ? (
            <MenuItem icon={<Layers size={15} />} onClick={() => (moreMenu.close(), openChain(underlyingOf(sym), panel.id))}>
              {underlyingOf(sym) ? `Option chain · ${underlyingOf(sym)}…` : 'Futures & options…'}
            </MenuItem>
          ) : null}
          <MenuItem icon={<Palette size={15} />} onClick={() => ((sideTab.value = 'settings'), moreMenu.close())}>
            Colours &amp; grid…
          </MenuItem>
        </Popover>
        <Popover rect={ctx?.rect ?? null} onClose={() => setCtx(null)}>
          <div data-testid="chart-menu">
            {ctx && ctx.price !== null ? (
              <>
                <div class="menu-title num">Price {sym ? ctx.price.toFixed(sym.precision) : ctx.price}</div>
                <MenuItem icon={<Bell size={15} />} onClick={() => (setCtx(null), addAlert(ctx.price))}>
                  Add alert at {sym ? ctx.price.toFixed(sym.precision) : ctx.price}
                </MenuItem>
                {sym && canTrade(sym, tradeMode.value)
                  ? (['BUY', 'SELL'] as const).map((side) => {
                      const last = ctrl?.candles().at(-1)?.c;
                      const at = ctx.price as number;
                      const d = draftFor(side, at, last, tradeMode.value);
                      return (
                        <MenuItem key={side} icon={side === 'BUY' ? <ArrowUp size={15} /> : <ArrowDown size={15} />} onClick={() => (setCtx(null), draftOrder({ symId: sym.id, side, type: d.type, price: at }))}>
                          <span data-testid={`ctx-${side.toLowerCase()}`}>
                            {d.label} {at.toFixed(sym.precision)} <span class="muted">· {tradeMode.value}</span>
                          </span>
                        </MenuItem>
                      );
                    })
                  : null}
                <MenuItem icon={<Copy size={15} />} onClick={() => (setCtx(null), void copyPrice(ctx.price as number))}>
                  Copy price
                </MenuItem>
              </>
            ) : null}
            <MenuItem icon={<GitCompare size={15} />} onClick={() => (setCtx(null), startCompare())}>
              Compare symbol…
            </MenuItem>
            {panel.compare ? (
              <MenuItem icon={<X size={15} />} onClick={() => (setCtx(null), stopCompare())}>
                Remove comparison
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => (setCtx(null), ctrl?.fit())}>Fit all data</MenuItem>
            <MenuItem onClick={() => (setCtx(null), ctrl?.scrollToLatest())} k="Alt+R">
              Jump to latest
            </MenuItem>
            <MenuItem icon={<Camera size={15} />} onClick={() => (setCtx(null), screenshot())}>
              Save screenshot
            </MenuItem>
            <MenuItem icon={<Palette size={15} />} onClick={() => (setCtx(null), (sideTab.value = 'settings'))}>
              Colours &amp; grid…
            </MenuItem>
          </div>
        </Popover>
      </div>

      <div class="panel-body" onContextMenu={onContextMenu}>
        <div class="chart-host" ref={hostRef} />
        {ctrl ? <DrawingLayer ctrl={ctrl} panelId={panel.id} symbolId={panel.symbolId} /> : null}

        {ctrl && !ctrl.autoScale.value ? (
          <button class="auto-btn" data-testid="auto-scale" title="The price scale was moved by hand. Tap to fit the price scale to the bars again (a double tap on the price axis does the same)." aria-label="Fit the price scale to the bars again" onClick={() => ctrl.resetAutoScale()}>
            Auto
          </button>
        ) : null}

        <div class="brand-corner" data-testid="brand-corner" aria-hidden="true">
          <Logo size={13} />
          <BrandName />
        </div>

        {orders.chips.length > 0 ? (
          <div class="chart-orders" data-testid="chart-orders">
            {orders.chips.map((c) => (
              <span key={c.key} class={`order-chip ${c.side === 'BUY' ? 'buy' : 'sell'}`} data-testid="chart-order" data-kind={c.kind}>
                {c.text}
                <button aria-label={`Cancel ${c.text}`} title="Cancel this order" disabled={cancelling === c.key} onClick={() => void cancelChip(c)}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <div class="legend">
          <div class="row">
            <span class="nm">{sym?.name ?? panel.symbolId}</span>
            <span class="kv ohl">
              O<b class={`num ${legend?.up ? 'up' : 'down'}`}>{legend?.o}</b>
            </span>
            <span class="kv ohl">
              H<b class={`num ${legend?.up ? 'up' : 'down'}`}>{legend?.h}</b>
            </span>
            <span class="kv ohl">
              L<b class={`num ${legend?.up ? 'up' : 'down'}`}>{legend?.l}</b>
            </span>
            <span class="kv">
              C<b class={`num ${legend?.up ? 'up' : 'down'}`}>{legend?.c}</b>
            </span>
            <span class={`num ${legend?.up ? 'up' : 'down'}`}>
              {legend?.chg} {legend?.chgPct}
            </span>
            <span class="kv">
              Vol<b class="num">{legend?.v}</b>
            </span>
          </div>
          {sym ? <ChartTradeButtons sym={sym} panelId={panel.id} /> : null}
          {legend?.indicators.map((ind) => (
            <div key={ind.uid} class={`row ind${ind.visible ? '' : ' off'}`}>
              <span>{ind.name}</span>
              {ind.values.map((v) => (
                <span key={v.title} class="num legend-val" style={{ '--lc': v.color } as never}>
                  {v.value}
                </span>
              ))}
              <button class="x" onClick={() => toggleInd(ind.uid)} aria-label="Toggle visibility">
                {ind.visible ? <Eye size={12} /> : <EyeOff size={12} />}
              </button>
              <button class="x" onClick={() => removeInd(ind.uid)} aria-label="Remove indicator">
                <X size={12} />
              </button>
            </div>
          ))}
          {panel.indicators
            .filter((i) => !i.visible && !legend?.indicators.some((l) => l.uid === i.uid))
            .map((i) => (
              <div key={i.uid} class="row ind off">
                <span>{getIndicatorDef(i.defId)?.shortName ?? getCustomInfo(i.defId)?.name ?? i.defId}</span>
                <button class="x" onClick={() => toggleInd(i.uid)} aria-label="Show">
                  <EyeOff size={12} />
                </button>
                <button class="x" onClick={() => removeInd(i.uid)} aria-label="Remove">
                  <X size={12} />
                </button>
              </div>
            ))}
          {panel.compare ? (
            <div class="row ind cmp" data-testid="compare-chip" data-state={cmpSym === null ? 'error' : (compareChip?.state ?? 'loading')}>
              <i class="dot" style={{ background: COMPARE_COLOR }} />
              <span>{compareChip?.ticker ?? panel.compare.split(':')[1]}</span>
              {cmpSym === null ? (
                <span class="muted">unknown symbol</span>
              ) : compareChip?.state === 'ok' ? (
                <span class={`num ${compareChip.up ? 'up' : 'down'}`} title="Change since the left edge of the screen">
                  {compareChip.pct}
                </span>
              ) : (
                <span class="muted">{compareChip?.message || 'loading…'}</span>
              )}
              <button class="x" onClick={stopCompare} aria-label="Remove comparison">
                <X size={12} />
              </button>
            </div>
          ) : null}
        </div>

        {integrity ? <div class="warn-banner">⚠ {integrity}</div> : null}
        {status?.state === 'simulated' ? <div class="sim-tag">SIMULATED DATA — NOT REAL PRICES</div> : null}
        {flowNote ? <div class={`flow-tag${flowNote.warn ? ' warn' : ''}`}>{flowNote.text}</div> : null}

        {rp?.picking ? (
          <div class="replay">
            <span style="padding:0 8px">Click a bar to start replay</span>
            <button class="btn" onClick={() => ctrl?.startReplayFromRecent()}>
              From recent
            </button>
            <button class="ibtn" onClick={() => ctrl?.cancelReplayPick()} aria-label="Cancel">
              <X size={16} />
            </button>
          </div>
        ) : null}
        {rp?.active && ctrl ? (
          <div class="replay">
            <button class="ibtn" onClick={() => ctrl.replay.back()} aria-label="Step back" title="Step back">
              <SkipForward size={16} style="transform:scaleX(-1)" />
            </button>
            <button class="ibtn on" onClick={() => ctrl.replay.toggle()} aria-label={rp.playing ? 'Pause' : 'Play'}>
              {rp.playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <button class="ibtn" onClick={() => ctrl.replay.stepBar()} aria-label="Next bar" title="Next bar">
              <StepForward size={16} />
            </button>
            <button class="ibtn" onClick={() => ctrl.replay.stepSub()} aria-label="Next tick" title="Next sub-step">
              <Crosshair size={15} />
            </button>
            <select class="select" value={rp.speed} onChange={(e) => ctrl.replay.setSpeed(Number((e.currentTarget as HTMLSelectElement).value))} aria-label="Replay speed">
              {REPLAY_SPEEDS.map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
            <span class="muted num" style="padding:0 8px">
              {rp.index + 1}/{rp.total}
            </span>
            <button class="ibtn" onClick={() => ctrl.stopReplay()} aria-label="Exit replay" title="Exit replay">
              <Square size={14} />
            </button>
          </div>
        ) : null}

        {unknownSymbol ? (
          <div class="overlay-msg">
            <div class="card">
              <h3>Symbol not found</h3>
              {isContractId(panel.symbolId) ? (
                <p>
                  "{panel.symbolId}" is not in your broker's list. A futures or options contract needs a connected broker, and it disappears from the list after its expiry. Open the option chain to pick a current one.
                </p>
              ) : (
                <p>"{panel.symbolId}" isn't available. Pick another symbol.</p>
              )}
              {isContractId(panel.symbolId) ? (
                <button class="btn primary" data-testid="nf-chain" onClick={() => openChain(underlyingFromId(panel.symbolId), panel.id)}>
                  Open option chain
                </button>
              ) : null}
              <button class={isContractId(panel.symbolId) ? 'btn' : 'btn primary'} onClick={() => openSearch({ kind: 'panel', panelId: panel.id })}>
                Search symbols
              </button>
            </div>
          </div>
        ) : needsIndiaLogin ? (
          <div class="overlay-msg">
            <div class="card">
              <Lock size={22} />
              <h3>Connect a broker for live Indian data</h3>
              <p>Live NSE/BSE prices come through your own broker account — Upstox, Kotak Neo, Groww or Angel One. Fill in your details once and this device remembers them. Crypto and the simulated demo work without it.</p>
              <button class="btn primary" onClick={() => (dialog.value = 'connect')}>
                Connect a broker
              </button>
            </div>
          </div>
        ) : error ? (
          <div class="overlay-msg">
            <div class="card">
              <h3>Couldn't load data</h3>
              <p>{error}</p>
              <button class="btn primary" onClick={() => void ctrl?.retry()}>
                Retry
              </button>
            </div>
          </div>
        ) : loading ? (
          <div class="overlay-msg" style="background:transparent;backdrop-filter:none;pointer-events:none">
            <div class="spinner" />
          </div>
        ) : null}

        {single ? null : (
          <button class="ibtn max" aria-label="Maximize chart" title="Show only this chart" onClick={() => mutate((w) => ({ ...w, layout: '1', panels: [w.panels.find((p) => p.id === panel.id) ?? w.panels[0]], active: panel.id }))}>
            <Maximize size={14} />
          </button>
        )}
      </div>
    </section>
  );
}
