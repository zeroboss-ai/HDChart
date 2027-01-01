// ChartController — the imperative core behind one chart panel.
// Owns a Lightweight Charts instance, the main price series (7 chart types), volume, indicator panes,
// overlay primitives, crosshair legend, replay, alert price lines and the bar-close countdown.
// UI components only talk to this class (and read its signals); they never touch LWC directly.

import {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  LineType,
  PriceScaleMode,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesPrimitive,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { effect, signal } from '@preact/signals';
import type { DataHub, ManagedSeries, SeriesEvent } from '../data/hub';
import { barEnd } from '../data/time';
import { Replay } from '../engine/replay';
import { computeIndicator, getCustomInfo, getIndicatorDef, isCustomId, onCustomIndicatorsChange, toCandleArrays } from '../indicators/registry';
import type { CandleArrays, IndicatorInstance, IndicatorResult, Plot, Shape } from '../indicators/types';
import { INTERVAL_SECONDS, type Candle, type Interval, type SymbolInfo } from '../types';
import { chartFontPx } from '../state/display';
import type { ChartType, ScaleMode } from '../state/workspace';
import { formatCountdown, formatCrosshairTime, formatPct, formatPrice, formatTick, formatVolume, readPalette, resolveTz, withAlpha, type Palette } from './format';
import { alignCompare, compareChangePct, rebaseCompare } from './compare';
import { heikinAshi, heikinNext } from './heikin';
import { FillPrimitive, ShapesPrimitive } from './overlays';
import { TimeMapper } from './timeMapper';
import { autoRowSize, OrderFlowFeed, type FlowInfo } from './orderflow/flow';
import { FootprintPrimitive } from './orderflow/footprintPrimitive';
import { HeatmapPrimitive } from './orderflow/heatmapPrimitive';
import { VolumeProfilePrimitive } from './orderflow/volumeProfilePrimitive';
import { roundToStep } from '../analytics/helpers';
import { isPhone } from '../app/phone';

export interface LegendValue {
  title: string;
  value: string;
  color: string;
}
export interface LegendIndicator {
  uid: string;
  name: string;
  visible: boolean;
  values: LegendValue[];
}
export interface LegendState {
  time: number | null;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
  chg: string;
  chgPct: string;
  up: boolean;
  indicators: LegendIndicator[];
}

const EMPTY_LEGEND: LegendState = { time: null, o: '—', h: '—', l: '—', c: '—', v: '—', chg: '—', chgPct: '', up: true, indicators: [] };

/** what the legend shows for the compare symbol */
export interface CompareInfo {
  id: string;
  ticker: string;
  name: string;
  color: string;
  state: 'loading' | 'ok' | 'error' | 'hidden';
  /** why there is no line (error / hidden), empty otherwise */
  message: string;
  /** change since the left edge of the screen, e.g. "+3.21%" */
  pct: string;
  up: boolean;
}

export const COMPARE_COLOR = '#a78bfa';

export interface PriceLineSpec {
  id: string;
  price: number;
  color: string;
  title: string;
  dashed?: boolean;
}

export interface ControllerOptions {
  hub: DataHub;
  /** 'local' or an IANA zone */
  getTz: () => string;
  /** crosshair moved over this chart: UNIX seconds, or null when it left */
  onCrosshair?: (t: number | null) => void;
  /** visible time range changed because of user interaction */
  onVisibleRange?: (from: number, to: number) => void;
  /** user clicked this chart (used to activate the panel) */
  onFocus?: () => void;
  /** callback when the user clicks a bar while replay selection is armed */
  onReplayStarted?: () => void;
}

interface IndRuntime {
  inst: IndicatorInstance;
  def: NonNullable<ReturnType<typeof getIndicatorDef>>;
  pane: number;
  series: Map<string, ISeriesApi<SeriesType>>;
  fills: FillPrimitive[];
  result: IndicatorResult | null;
  hlinesDrawn: boolean;
}

const LS_MAP: Record<string, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };

export class ChartController {
  readonly legend = signal<LegendState>(EMPTY_LEGEND);
  readonly loading = signal(true);
  /** false once the price scale was moved by hand (dragged up / down, or stretched on the axis): the "Auto" button shows and puts it back */
  readonly autoScale = signal(true);
  private panStop: (() => void) | null = null;
  readonly error = signal<string | null>(null);
  readonly integrity = signal<string | null>(null);
  readonly replayInfo = signal({ active: false, playing: false, speed: 1, index: 0, total: 0, picking: false });
  readonly replay = new Replay();
  readonly mapper = new TimeMapper();
  readonly chart: IChartApi;

  private host: HTMLElement;
  private o: ControllerOptions;
  private sym: SymbolInfo | null = null;
  private interval: Interval = '15m';
  private managed: ManagedSeries | null = null;
  private offManaged: (() => void) | null = null;
  private disposers: (() => void)[] = [];
  private chartType: ChartType = 'candles';
  private scaleMode: ScaleMode = 'normal';
  private showVolume = true;
  private main: ISeriesApi<SeriesType> | null = null;
  /** y pixel (inside the chart pane) of a price, or null — used by browser tests to aim at a drawing */
  priceToY(price: number): number | null {
    const y = this.main?.priceToCoordinate(price);
    return y === null || y === undefined ? null : (y as number);
  }
  /** the price under a y pixel (inside the chart pane), or null — for the right-click menu */
  priceAtY(y: number): number | null {
    const p = this.main?.coordinateToPrice(y);
    return p === null || p === undefined || !Number.isFinite(p as number) ? null : (p as number);
  }

  // ---- compare symbol (a second line on the same percentage scale — see compare.ts)
  readonly compareInfo = signal<CompareInfo | null>(null);
  private cmpSym: SymbolInfo | null = null;
  private cmpManaged: ManagedSeries | null = null;
  private offCmp: (() => void) | null = null;
  private stopCmpFx: (() => void) | null = null;
  private cmpSeries: ISeriesApi<SeriesType> | null = null;
  private cmpTimer: ReturnType<typeof setTimeout> | null = null;
  private cmpFv = -1;

  private vol: ISeriesApi<SeriesType> | null = null;
  private pal: Palette;
  private replayView: Candle[] | null = null;
  private ha: Candle[] = [];
  private indInst: IndicatorInstance[] = [];
  private ind = new Map<string, IndRuntime>();
  private indTimer: ReturnType<typeof setTimeout> | null = null;
  private indCount = 0;
  private barColors: (string | null)[] | null = null;
  private shapes: ShapesPrimitive;
  private prims: ISeriesPrimitive<Time>[] = [];
  private priceLines = new Map<string, IPriceLine>();
  private lineSpecs: PriceLineSpec[] = [];
  private flow: OrderFlowFeed | null = null;
  private fpPrim: FootprintPrimitive | null = null;
  private vpPrim: VolumeProfilePrimitive | null = null;
  private hmPrim: HeatmapPrimitive | null = null;
  private ofOpts = { volumeProfile: false, heatmap: false, fpMult: 1 };
  private fpBase = 0;
  private heatBase = 0;
  private flowInfoAt = 0;
  readonly flowInfo = signal<FlowInfo | null>(null);
  private firstLoad = true;
  private syncing = false;
  private loadingMoreGuard = false;
  private cdEl: HTMLDivElement;
  private cdTimer: ReturnType<typeof setInterval>;
  private destroyed = false;

  constructor(host: HTMLElement, o: ControllerOptions) {
    this.host = host;
    this.o = o;
    this.pal = readPalette();
    this.chart = createChart(host, this.chartOptions());
    this.shapes = new ShapesPrimitive(this.mapper, (t) => this.barAt(t));
    this.cdEl = document.createElement('div');
    this.cdEl.className = 'countdown';
    host.appendChild(this.cdEl);

    this.chart.subscribeCrosshairMove((p) => this.onCrosshairMove(p));
    this.chart.subscribeClick((p) => this.onClick(p));
    this.chart.timeScale().subscribeVisibleLogicalRangeChange((r) => this.onRangeChange(r));
    host.addEventListener('pointerdown', () => this.o.onFocus?.(), { passive: true });
    this.bindVerticalPan(host);
    this.cdTimer = setInterval(() => this.tickCountdown(), 1000);

    this.disposers.push(onCustomIndicatorsChange(() => this.onCustomChanged()));
    this.disposers.push(
      this.replay.on((e) => {
        if (e.type === 'reset') {
          this.replayView = e.candles.slice();
          this.fullLoad(false);
        } else if (e.type === 'update') {
          const v = this.replayView;
          if (!v) return;
          if (e.isNew) v.push(e.candle);
          else v[v.length - 1] = e.candle;
          this.applyLast(e.candle, e.isNew);
        } else if (e.type === 'end') {
          this.replayView = null;
          this.fullLoad(false);
        }
        this.syncReplayInfo();
      }),
    );
  }

  // ------------------------------------------------------------------ setup

  private chartOptions() {
    const p = this.pal;
    return {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: p.bg },
        textColor: p.text,
        fontFamily: "'Inter Variable', system-ui, sans-serif",
        fontSize: chartFontPx(),
        // The library's own corner logo is switched off: its licence lets a page show the TradingView notice + link elsewhere instead, and
        // this app does (About → Credits, and /THIRD-PARTY-NOTICES.txt). HD Chart's own mark takes the corner (ChartPanel `.brand-corner`).
        attributionLogo: false,
        panes: { separatorColor: p.border, separatorHoverColor: p.accent, enableResize: true },
      },
      grid: { vertLines: { color: p.grid, visible: p.gridV }, horzLines: { color: p.grid, visible: p.gridH } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: p.crosshair, width: 1 as const, style: LineStyle.Dashed, labelBackgroundColor: p.panel },
        horzLine: { color: p.crosshair, width: 1 as const, style: LineStyle.Dashed, labelBackgroundColor: p.panel },
      },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.08 }, minimumWidth: 64 },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
        barSpacing: 8,
        minBarSpacing: 0.4,
        tickMarkFormatter: (t: Time, type: number) => formatTick(t as number, this.tz(), type),
      },
      localization: {
        timeFormatter: (t: Time) => formatCrosshairTime(t as number, this.tz(), INTERVAL_SECONDS[this.interval] < 86400),
      },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      kineticScroll: { touch: true, mouse: false },
    };
  }

  private tz(): string {
    return this.sym ? resolveTz(this.o.getTz(), this.sym, this.interval) : 'UTC';
  }

  /** re-read CSS variables (theme switch) and restyle everything */
  applyTheme(): void {
    this.pal = readPalette();
    this.chart.applyOptions(this.chartOptions() as never);
    this.rebuildMain();
    this.rebuildIndicators();
  }

  /** time zone setting changed: force the time axis to re-format */
  refreshTimeAxis(): void {
    this.chart.applyOptions({ localization: { timeFormatter: (t: Time) => formatCrosshairTime(t as number, this.tz(), INTERVAL_SECONDS[this.interval] < 86400) } } as never);
    this.chart.timeScale().applyOptions({ tickMarkFormatter: (t: Time, type: number) => formatTick(t as number, this.tz(), type) } as never);
  }

  // ------------------------------------------------------------------ data binding

  setSymbol(sym: SymbolInfo, interval: Interval): void {
    if (this.destroyed) return;
    const same = this.sym?.id === sym.id && this.interval === interval;
    if (same && this.managed) return;
    if (!same) this.resetAutoScale(); // another symbol or timeframe: its prices are somewhere else
    if (this.replay.active) this.replay.stop();
    this.releaseManaged();
    if (this.flow && this.flow.symbolId !== sym.id) this.destroyFlow();
    this.fpBase = 0;
    this.heatBase = 0;
    this.sym = sym;
    this.interval = interval;
    this.firstLoad = true;
    this.replayView = null;
    this.loading.value = true;
    this.error.value = null;
    this.legend.value = EMPTY_LEGEND;
    this.rebuildMain();
    const m = this.o.hub.acquire(sym, interval);
    this.managed = m;
    this.offManaged = m.on((e) => this.onSeriesEvent(e));
    this.disposers.push(
      effect(() => {
        this.loading.value = m.loading.value;
        this.error.value = m.error.value;
        this.integrity.value = m.integrity.value;
      }),
    );
    this.refreshTimeAxis();
    if (this.cmpSym) this.acquireCompare(); // the compare line follows the chart's interval
    if (!m.loading.peek()) this.fullLoad(true);
  }

  // ------------------------------------------------------------------ compare symbol

  /** show (or with null remove) a second symbol as a line on this chart */
  setCompare(sym: SymbolInfo | null): void {
    if (this.destroyed) return;
    if ((sym?.id ?? null) === (this.cmpSym?.id ?? null)) return;
    this.releaseCompare();
    this.cmpSym = sym;
    this.applyScaleMode();
    if (!sym) {
      this.compareInfo.value = null;
      return;
    }
    this.compareInfo.value = this.infoFor(sym, 'loading', '');
    if (this.sym) this.acquireCompare();
  }

  private infoFor(sym: SymbolInfo, state: CompareInfo['state'], message: string, pct: number | null = null): CompareInfo {
    return { id: sym.id, ticker: sym.ticker, name: sym.name, color: COMPARE_COLOR, state, message, pct: pct === null ? '' : formatPct(pct), up: pct === null || pct >= 0 };
  }

  private acquireCompare(): void {
    const sym = this.cmpSym;
    if (!sym || this.destroyed) return;
    this.dropCompareFeed();
    const m = this.o.hub.acquire(sym, this.interval);
    this.cmpManaged = m;
    this.offCmp = m.on(() => this.scheduleCompare());
    this.stopCmpFx = effect(() => {
      void m.loading.value;
      void m.error.value;
      this.scheduleCompare(0);
    });
    this.compareInfo.value = this.infoFor(sym, 'loading', '');
  }

  private dropCompareFeed(): void {
    this.offCmp?.();
    this.offCmp = null;
    this.stopCmpFx?.();
    this.stopCmpFx = null;
    if (this.cmpManaged) this.o.hub.release(this.cmpManaged);
    this.cmpManaged = null;
  }

  private releaseCompare(): void {
    this.dropCompareFeed();
    if (this.cmpTimer) clearTimeout(this.cmpTimer);
    this.cmpTimer = null;
    if (this.cmpSeries) {
      try {
        this.chart.removeSeries(this.cmpSeries);
      } catch {
        /* chart already gone */
      }
      this.cmpSeries = null;
    }
    this.cmpFv = -1;
  }

  /** coalesce bursts (live ticks, scrolling) into one redraw */
  private scheduleCompare(delay = 120): void {
    if (this.cmpTimer || this.destroyed) return;
    this.cmpTimer = setTimeout(() => {
      this.cmpTimer = null;
      this.pushCompare();
    }, delay);
  }

  /** index of the first bar on screen — what the chart's Percentage scale counts from */
  private firstVisible(): number {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const n = this.view.length;
    return r ? Math.min(Math.max(0, n - 1), Math.max(0, Math.floor(r.from))) : 0;
  }

  /** read-only snapshot for browser tests: is the compare line drawn, and does it start where the main series starts? */
  debugCompare(): Record<string, unknown> | null {
    const info = this.compareInfo.value;
    if (!this.cmpSym || !info) return null;
    const d = (this.cmpSeries?.data() ?? []) as unknown as readonly { time: number; value: number }[];
    const fv = this.firstVisible();
    const t = this.view[fv]?.t;
    return {
      id: this.cmpSym.id,
      state: info.state,
      pct: info.pct,
      points: d.length,
      fv,
      mainBase: this.mainClose(fv) ?? null,
      cmpAtFv: d.find((x) => x.time === t)?.value ?? null,
      mode: this.chart.priceScale('right').options().mode,
    };
  }

  /** read-only snapshot for browser tests: which colours and grid lines the chart is really using */
  debugAppearance(): Record<string, unknown> {
    const g = this.chart.options().grid;
    const so = (this.main?.options() ?? {}) as Record<string, unknown>;
    return { vert: g.vertLines.visible, horz: g.horzLines.visible, up: so.upColor ?? null, down: so.downColor ?? null, mode: this.chart.priceScale('right').options().mode, fontPx: this.chart.options().layout.fontSize, textColor: this.chart.options().layout.textColor };
  }

  /** the value the chart's % scale treats as 0 % — the main series' close at the first visible bar */
  private mainClose(i: number): number | undefined {
    return this.chartType === 'heikin' ? this.ha[i]?.c : this.view[i]?.c;
  }

  private pushCompare(): void {
    const sym = this.cmpSym;
    const m = this.cmpManaged;
    if (this.destroyed || !sym || !m) return;
    const clear = () => {
      if (this.cmpSeries) {
        this.chart.removeSeries(this.cmpSeries);
        this.cmpSeries = null;
        this.cmpFv = -1;
      }
    };
    if (sym.id === this.sym?.id) {
      clear();
      this.compareInfo.value = this.infoFor(sym, 'error', 'Same symbol as the chart');
      return;
    }
    if (this.chartType === 'footprint') {
      clear();
      this.compareInfo.value = this.infoFor(sym, 'hidden', 'Hidden on footprint charts');
      return;
    }
    const err = m.error.value;
    if (err) {
      clear();
      this.compareInfo.value = this.infoFor(sym, 'error', err);
      return;
    }
    const v = this.view;
    if (m.loading.value || !v.length || !this.main) {
      this.compareInfo.value = this.infoFor(sym, 'loading', '');
      return;
    }
    const closes = alignCompare(
      v.map((c) => c.t),
      m.candles,
      INTERVAL_SECONDS[this.interval],
    );
    const fv = this.firstVisible();
    const rb = rebaseCompare(closes, fv, this.mainClose(fv));
    if (rb.factor === null) {
      clear();
      this.compareInfo.value = this.infoFor(sym, 'error', closes.some((x) => x !== null) ? 'Cannot compare these prices' : 'No bars overlap this chart’s time range');
      return;
    }
    if (!this.cmpSeries) {
      this.cmpSeries = this.chart.addSeries(
        LineSeries,
        { color: COMPARE_COLOR, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, title: sym.ticker, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } },
        0,
      );
    }
    const pts: { time: UTCTimestamp; value: number }[] = [];
    for (let i = 0; i < v.length; i++) {
      const x = rb.values[i];
      if (x !== null) pts.push({ time: v[i].t as UTCTimestamp, value: x });
    }
    this.cmpSeries.setData(pts as never);
    this.cmpFv = fv;
    this.compareInfo.value = this.infoFor(sym, 'ok', '', compareChangePct(closes, rb.baseIndex));
  }

  private releaseManaged(): void {
    this.offManaged?.();
    this.offManaged = null;
    if (this.managed) this.o.hub.release(this.managed);
    this.managed = null;
  }

  private get view(): Candle[] {
    return this.replayView ?? this.managed?.candles ?? [];
  }

  private barAt(t: number): { h: number; l: number } | undefined {
    const v = this.view;
    let lo = 0;
    let hi = v.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (v[mid].t === t) return v[mid];
      if (v[mid].t < t) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }

  private onSeriesEvent(e: SeriesEvent): void {
    if (this.replayView) return; // replay owns the display
    switch (e.type) {
      case 'reset':
        this.fullLoad(true);
        break;
      case 'prepend': {
        const r = this.chart.timeScale().getVisibleLogicalRange();
        this.fullLoad(false);
        if (r) this.chart.timeScale().setVisibleLogicalRange({ from: r.from + e.count, to: r.to + e.count });
        break;
      }
      case 'bar':
        this.applyLast(e.candle, e.isNew);
        break;
      case 'patch': {
        const v = this.view;
        const last = v[v.length - 1];
        if (e.candles.length === 1 && last && e.candles[0].t === last.t) this.applyLast(e.candles[0], false);
        else this.fullLoad(false);
        break;
      }
    }
  }

  // ------------------------------------------------------------------ main series

  setChartType(t: ChartType): void {
    if (t === this.chartType && this.main) return;
    const was = this.chartType;
    this.chartType = t;
    this.rebuildMain();
    this.pushMainData();
    this.syncOrderFlow();
    // a footprint is unreadable at the default zoom (bars a few pixels wide): bring the latest bars up close on first switch
    if (t === 'footprint' && was !== 'footprint' && this.firstLoad === false) {
      const r = this.chart.timeScale().getVisibleLogicalRange();
      const n = this.view.length;
      if (r && n > 0 && r.to - r.from > 30) this.chart.timeScale().setVisibleLogicalRange({ from: n - 14, to: n + 1 });
    }
  }

  setScale(m: ScaleMode): void {
    this.scaleMode = m;
    this.applyScaleMode();
  }

  /** while a compare symbol is on, the shared scale is always Percentage — two price levels cannot share a plain scale */
  private applyScaleMode(): void {
    const m: ScaleMode = this.cmpSym && this.chartType !== 'footprint' ? 'percent' : this.scaleMode;
    this.chart.priceScale('right').applyOptions({ mode: m === 'log' ? PriceScaleMode.Logarithmic : m === 'percent' ? PriceScaleMode.Percentage : PriceScaleMode.Normal });
  }

  setShowVolume(v: boolean): void {
    this.showVolume = v;
    this.rebuildMain();
    this.pushMainData();
  }

  private rebuildMain(): void {
    if (this.destroyed) return;
    const c = this.chart;
    for (const p of this.prims) this.main?.detachPrimitive(p);
    this.detachShapes();
    for (const pl of this.priceLines.values()) this.main?.removePriceLine(pl);
    this.priceLines.clear();
    if (this.cmpSeries) c.removeSeries(this.cmpSeries);
    this.cmpSeries = null;
    this.cmpFv = -1;
    if (this.main) c.removeSeries(this.main);
    if (this.vol) c.removeSeries(this.vol);
    this.main = null;
    this.vol = null;
    const p = this.pal;
    const sym = this.sym;
    const priceFormat = { type: 'price' as const, precision: sym?.precision ?? 2, minMove: sym?.tickSize ?? 0.01 };
    const common = { priceFormat, lastValueVisible: true, priceLineVisible: true, priceLineWidth: 1 as const, priceLineStyle: LineStyle.Dotted };
    switch (this.chartType) {
      case 'hollow':
        this.main = c.addSeries(CandlestickSeries, { ...common, upColor: 'transparent', downColor: p.down, borderUpColor: p.up, borderDownColor: p.down, wickUpColor: p.up, wickDownColor: p.down, borderVisible: true }, 0);
        break;
      case 'bars':
        this.main = c.addSeries(BarSeries, { ...common, upColor: p.up, downColor: p.down, thinBars: false }, 0);
        break;
      case 'line':
        this.main = c.addSeries(LineSeries, { ...common, color: p.accent, lineWidth: 2 }, 0);
        break;
      case 'area':
        this.main = c.addSeries(AreaSeries, { ...common, lineColor: p.accent, topColor: withAlpha(p.accent, 0.28), bottomColor: withAlpha(p.accent, 0.02), lineWidth: 2 }, 0);
        break;
      case 'baseline':
        this.main = c.addSeries(BaselineSeries, { ...common, baseValue: { type: 'price', price: this.view[0]?.c ?? 0 }, topLineColor: p.up, bottomLineColor: p.down, topFillColor1: withAlpha(p.up, 0.25), topFillColor2: withAlpha(p.up, 0.02), bottomFillColor1: withAlpha(p.down, 0.02), bottomFillColor2: withAlpha(p.down, 0.25), lineWidth: 2 }, 0);
        break;
      default: // candles, heikin, footprint (footprint series is added by the order-flow module when available)
        this.main = c.addSeries(CandlestickSeries, { ...common, upColor: p.up, downColor: p.down, borderUpColor: p.up, borderDownColor: p.down, wickUpColor: p.up, wickDownColor: p.down, borderVisible: false }, 0);
    }
    c.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: this.showVolume ? 0.24 : 0.08 } });
    if (this.showVolume) {
      this.vol = c.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false }, 0);
      c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false } as never);
    }
    this.attachShapes();
    for (const pr of this.prims) this.main.attachPrimitive(pr);
    this.applyScaleMode();
    this.redrawPriceLines();
    // the compare line must be added AFTER the main series: on a tie the chart takes the first series as the % base
    if (this.cmpSym) this.scheduleCompare(0);
  }

  private attachShapes(): void {
    this.main?.attachPrimitive(this.shapes);
  }
  private detachShapes(): void {
    this.main?.detachPrimitive(this.shapes);
  }

  /** attach an extra primitive (drawings, volume profile, heatmap…) to the main series; survives chart-type changes */
  addPrimitive(p: ISeriesPrimitive<Time>): void {
    if (this.destroyed) return;
    this.prims.push(p);
    this.main?.attachPrimitive(p);
  }
  removePrimitive(p: ISeriesPrimitive<Time>): void {
    this.prims = this.prims.filter((x) => x !== p);
    // after destroy() the chart is gone: touching it would queue a redraw that throws "Object is disposed" (the panel's other
    // clean-ups, like the drawing manager's, run after the controller is destroyed)
    if (!this.destroyed) this.main?.detachPrimitive(p);
  }
  get mainSeries(): ISeriesApi<SeriesType> | null {
    return this.main;
  }

  private mainPoint(c: Candle, i: number, ha?: Candle): unknown {
    const time = c.t as UTCTimestamp;
    switch (this.chartType) {
      case 'line':
      case 'area':
      case 'baseline':
        return { time, value: c.c };
      default: {
        const s = ha ?? c;
        const col = this.barColors?.[i] ?? null;
        const pt: Record<string, unknown> = { time, open: s.o, high: s.h, low: s.l, close: s.c };
        if (col) {
          pt.color = col;
          pt.borderColor = col;
          pt.wickColor = col;
        }
        return pt;
      }
    }
  }

  private pushMainData(): void {
    if (!this.main) return;
    const v = this.view;
    this.mapper.setBars(v.map((c) => c.t), INTERVAL_SECONDS[this.interval]);
    if (this.chartType === 'heikin') this.ha = heikinAshi(v);
    const data = v.map((c, i) => this.mainPoint(c, i, this.chartType === 'heikin' ? this.ha[i] : undefined));
    this.main.setData(data as never);
    if (this.vol) {
      const up = withAlpha(this.pal.up, 0.38);
      const dn = withAlpha(this.pal.down, 0.38);
      this.vol.setData(v.map((c) => ({ time: c.t as UTCTimestamp, value: c.v, color: c.c >= c.o ? up : dn })) as never);
    }
    if (this.chartType === 'baseline' && v.length) (this.main as ISeriesApi<'Baseline'>).applyOptions({ baseValue: { type: 'price', price: v[0].c } });
    if (this.cmpSym) this.scheduleCompare();
  }

  private fullLoad(resetView: boolean): void {
    if (this.destroyed) return;
    this.pushMainData();
    this.syncOrderFlow();
    this.computeIndicators(true);
    this.updateLegend(null);
    const n = this.view.length;
    if (n > 0 && (this.firstLoad || resetView)) {
      this.firstLoad = false;
      const ts = this.chart.timeScale();
      const phone = isPhone();
      const bars = this.chartType === 'footprint' ? 14 : phone ? 60 : 140; // footprint cells need wide bars; phones need fewer bars to stay readable
      const rightPad = this.chartType === 'footprint' ? 2 : phone ? 5 : 10;
      ts.setVisibleLogicalRange({ from: Math.max(0, n - bars), to: n - 1 + rightPad });
    }
    this.syncReplayInfo();
    this.tickCountdown();
  }

  private applyLast(c: Candle, isNew: boolean): void {
    if (!this.main) return;
    const v = this.view;
    const i = v.length - 1;
    if (isNew) {
      this.mapper.setBars(v.map((x) => x.t), INTERVAL_SECONDS[this.interval]);
      if (this.cmpSym) this.scheduleCompare();
    }
    let ha: Candle | undefined;
    if (this.chartType === 'heikin') {
      if (isNew) this.ha.push(heikinNext(this.ha[this.ha.length - 1], c));
      else this.ha[this.ha.length - 1] = heikinNext(this.ha[this.ha.length - 2], c);
      ha = this.ha[this.ha.length - 1];
    }
    this.main.update(this.mainPoint(c, i, ha) as never);
    if (this.vol) this.vol.update({ time: c.t as UTCTimestamp, value: c.v, color: c.c >= c.o ? withAlpha(this.pal.up, 0.38) : withAlpha(this.pal.down, 0.38) } as never);
    this.scheduleIndicators();
    this.updateLegend(null);
  }

  // ------------------------------------------------------------------ order flow (footprint, volume profile, depth heatmap)

  /** panel flags changed (volume profile / heatmap toggles, footprint row multiplier) */
  setOrderFlow(o: { volumeProfile: boolean; heatmap: boolean; fpMult: number }): void {
    this.ofOpts = { ...o };
    this.syncOrderFlow();
  }

  private flowConfig() {
    const tick = this.sym?.tickSize ?? 0.01;
    const mult = this.ofOpts.fpMult > 0 ? this.ofOpts.fpMult : 1;
    const fpRow = Math.max(tick, roundToStep(Math.round((this.fpBase * mult) / tick) * tick, tick));
    return { interval: this.interval, fpRow, heatRow: this.heatBase };
  }

  private setPrim<T extends ISeriesPrimitive<Time>>(cur: T | null, on: boolean, make: () => T): T | null {
    if (on && !cur) {
      const p = make();
      this.addPrimitive(p);
      return p;
    }
    if (!on && cur) {
      this.removePrimitive(cur);
      return null;
    }
    return cur;
  }

  private syncOrderFlow(): void {
    if (this.destroyed) return;
    const sym = this.sym;
    this.vpPrim = this.setPrim(
      this.vpPrim,
      this.ofOpts.volumeProfile,
      () => new VolumeProfilePrimitive({ candles: () => this.view, palette: () => this.pal, fmtPrice: (p) => formatPrice(p, this.sym?.precision ?? 2) }),
    );
    const wantFp = this.chartType === 'footprint';
    const wantHeat = this.ofOpts.heatmap;
    if (!sym || (!wantFp && !wantHeat && !this.flow)) {
      this.fpPrim = this.setPrim(this.fpPrim, false, () => null as never);
      this.hmPrim = this.setPrim(this.hmPrim, false, () => null as never);
      if (!this.flow) this.flowInfo.value = null;
      return;
    }
    // row sizes come from the typical bar size; frozen once per symbol/interval so the data isn't re-bucketed on every candle
    if ((this.fpBase === 0 || this.heatBase === 0) && this.view.length >= 3) {
      this.fpBase = autoRowSize(this.view, sym.tickSize, 12);
      this.heatBase = autoRowSize(this.view, sym.tickSize, 27);
    }
    if (this.fpBase === 0) return; // candles not loaded yet — fullLoad() calls again
    if (!this.flow) {
      this.flow = new OrderFlowFeed(this.o.hub.provider(sym), sym, this.flowConfig(), () => this.onFlowChange());
    } else {
      this.flow.configure(this.flowConfig());
    }
    const f = this.flow;
    if (wantFp) f.startTrades();
    if (wantHeat) f.startDepth();
    else f.stopDepth();
    this.fpPrim = this.setPrim(this.fpPrim, wantFp && f.canTrades, () => new FootprintPrimitive({ candles: () => this.view, flow: () => this.flow, palette: () => this.pal }));
    this.hmPrim = this.setPrim(this.hmPrim, wantHeat && f.canDepth, () => new HeatmapPrimitive({ flow: () => this.flow, mapper: this.mapper }));
    this.flowInfo.value = f.info();
    this.fpPrim?.refresh();
    this.hmPrim?.refresh(true);
  }

  /** read-only snapshot of the order-flow state for browser tests and diagnostics */
  debugFlow(): Record<string, unknown> | null {
    const f = this.flow;
    if (!f) return null;
    const g = f.heatmap();
    const fp = f.footprint();
    return {
      info: f.info(),
      config: f.config,
      fpBars: fp.list.length,
      heat: g ? { t0: g.t0, colMs: g.colMs, cols: g.cols, rows: g.rows, pLow: g.pLow, rowSize: g.rowSize, maxQty: g.maxQty } : null,
      prims: { fp: !!this.fpPrim, vp: !!this.vpPrim, hm: !!this.hmPrim },
      hmPaint: this.hmPrim?.lastPaint ?? null,
      lastBar: this.view.at(-1)?.t ?? 0,
      lastPrice: this.view.at(-1)?.c ?? 0,
    };
  }

  private onFlowChange(): void {
    this.fpPrim?.refresh();
    this.hmPrim?.refresh();
    const now = Date.now();
    if (this.flow && now - this.flowInfoAt > 500) {
      this.flowInfoAt = now;
      this.flowInfo.value = this.flow.info();
    }
  }

  private destroyFlow(): void {
    this.flow?.stop();
    this.flow = null;
    this.fpPrim = this.setPrim(this.fpPrim, false, () => null as never);
    this.hmPrim = this.setPrim(this.hmPrim, false, () => null as never);
    this.flowInfo.value = null;
  }

  // ------------------------------------------------------------------ indicators

  setIndicators(list: IndicatorInstance[]): void {
    const sig = (l: IndicatorInstance[]) => JSON.stringify(l);
    if (sig(list) === sig(this.indInst) && this.ind.size === list.filter((i) => i.visible && getIndicatorDef(i.defId)).length) return;
    this.indInst = list;
    this.rebuildIndicators();
  }

  private customTimer: ReturnType<typeof setTimeout> | null = null;

  /** a custom (script) indicator loaded, changed or produced new values: redraw just those, at most ~15 times a second */
  private onCustomChanged(): void {
    if (this.destroyed || this.customTimer || !this.indInst.some((i) => isCustomId(i.defId))) return;
    this.customTimer = setTimeout(() => {
      this.customTimer = null;
      if (this.destroyed) return;
      let rebuild = false;
      for (const inst of this.indInst) {
        if (!isCustomId(inst.defId) || !inst.visible) continue;
        const def = getIndicatorDef(inst.defId);
        const rt = this.ind.get(inst.uid);
        if (!!def !== !!rt || (def && rt && rt.def !== def)) {
          rebuild = true; // appeared, disappeared or its script was edited
          break;
        }
      }
      if (rebuild) this.rebuildIndicators();
      else {
        this.computeIndicators(true, (rt) => rt.def.group === 'Custom');
        this.updateLegend(null);
      }
    }, 60);
  }

  private teardownIndicators(): void {
    for (const rt of this.ind.values()) {
      for (const s of rt.series.values()) {
        try {
          this.chart.removeSeries(s);
        } catch {
          /* already gone */
        }
      }
    }
    this.ind.clear();
    const panes = this.chart.panes();
    for (let i = panes.length - 1; i >= 1; i--) {
      const ser = (panes[i] as unknown as { getSeries?: () => unknown[] }).getSeries?.();
      if (!ser || ser.length === 0) {
        try {
          this.chart.removePane(i);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private rebuildIndicators(): void {
    if (this.destroyed) return;
    this.teardownIndicators();
    for (const inst of this.indInst) {
      const def = getIndicatorDef(inst.defId);
      if (!def || !inst.visible) continue;
      this.ind.set(inst.uid, { inst, def, pane: 0, series: new Map(), fills: [], result: null, hlinesDrawn: false });
    }
    this.indCount = -1;
    this.computeIndicators(true);
    this.layoutPanes();
    this.updateLegend(null);
  }

  private layoutPanes(): void {
    const panes = this.chart.panes();
    if (panes.length <= 1) return;
    panes[0].setStretchFactor(3.2);
    for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
  }

  private scheduleIndicators(): void {
    if (this.indTimer || this.ind.size === 0) return;
    this.indTimer = setTimeout(() => {
      this.indTimer = null;
      this.computeIndicators(false);
      this.updateLegend(null);
    }, 120);
  }

  /** `only`: recompute and redraw just these indicators (the others keep their last result) — used when a custom script finishes */
  private computeIndicators(full: boolean, only?: (rt: IndRuntime) => boolean): void {
    const v = this.view;
    if (this.ind.size === 0) {
      this.barColors = null;
      this.shapes.setShapes([]);
      this.indCount = v.length;
      return;
    }
    if (v.length === 0) return;
    const incremental = !full && this.indCount === v.length;
    const incrementalAppend = !full && this.indCount === v.length - 1;
    const arrays: CandleArrays = toCandleArrays(v, INTERVAL_SECONDS[this.interval], this.tz() === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : this.tz());
    const allShapes: Shape[] = [];
    let colors: (string | null)[] | null = null;
    for (const rt of this.ind.values()) {
      let res: IndicatorResult;
      if (only && !only(rt) && rt.result) res = rt.result;
      else {
        res = computeIndicator(rt.def, arrays, rt.inst.inputs);
        rt.result = res;
        this.pushPlots(rt, res, arrays, only ? true : !(incremental || incrementalAppend));
      }
      if (res.shapes) allShapes.push(...res.shapes);
      if (res.barColors && rt.def.overlay) colors = res.barColors;
    }
    this.shapes.setShapes(allShapes);
    const hadColors = this.barColors !== null;
    this.barColors = colors;
    if (colors || hadColors) {
      if (full || colors?.length !== undefined) this.pushMainData();
    }
    this.indCount = v.length;
  }

  private plotData(p: Plot, t: Float64Array, color: string, from: number, to: number): unknown[] {
    const out: unknown[] = [];
    for (let i = from; i <= to; i++) {
      const val = p.data[i];
      if (!Number.isFinite(val)) {
        out.push({ time: t[i] as UTCTimestamp });
        continue;
      }
      const pt: Record<string, unknown> = { time: t[i] as UTCTimestamp, value: val };
      const col = p.colors?.[i];
      if (col) pt.color = col;
      else if (p.style === 'histogram') pt.color = color;
      out.push(pt);
    }
    return out;
  }

  private pushPlots(rt: IndRuntime, res: IndicatorResult, arrays: CandleArrays, full: boolean): void {
    const n = arrays.length;
    const overlay = rt.def.overlay;
    for (const p of res.plots) {
      let s = rt.series.get(p.id);
      const color = rt.inst.colors?.[p.id] ?? p.color;
      if (!s) {
        if (!overlay && rt.pane === 0) rt.pane = this.chart.panes().length;
        const pane = overlay ? 0 : rt.pane;
        const base = { priceLineVisible: false, lastValueVisible: !overlay && !p.hidden, crosshairMarkerVisible: false, title: '' };
        const lw = (p.width ?? 2) as 1 | 2 | 3 | 4;
        if (p.style === 'histogram') s = this.chart.addSeries(HistogramSeries, { ...base, color, base: p.base ?? 0 }, pane);
        else if (p.style === 'area') s = this.chart.addSeries(AreaSeries, { ...base, lineColor: color, topColor: withAlpha(color, 0.25), bottomColor: withAlpha(color, 0.02), lineWidth: lw }, pane);
        else if (p.style === 'circles' || p.style === 'cross') s = this.chart.addSeries(LineSeries, { ...base, color, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2 }, pane);
        else s = this.chart.addSeries(LineSeries, { ...base, color, lineWidth: lw, lineStyle: LS_MAP[p.lineStyle ?? 'solid'], lineType: p.style === 'step' ? LineType.WithSteps : LineType.Simple }, pane);
        rt.series.set(p.id, s);
        full = true;
        if (!overlay) this.layoutPanes();
      }
      if (full) s.setData(this.plotData(p, arrays.t, color, 0, n - 1) as never);
      else s.update(this.plotData(p, arrays.t, color, n - 1, n - 1)[0] as never);
    }
    // a plot that is no longer returned (a script that now fails, or changed its plots) must not keep painting its old values
    if (full) for (const [id, s] of rt.series) if (!res.plots.some((p) => p.id === id)) s.setData([]);
    if (!rt.hlinesDrawn && res.hlines && res.plots.length) {
      const first = rt.series.get(res.plots[0].id);
      if (first) {
        for (const h of res.hlines) first.createPriceLine({ price: h.value, color: h.color ?? '#7d8799', lineWidth: 1, lineStyle: LS_MAP[h.style ?? 'dashed'], axisLabelVisible: false, title: h.title ?? '' });
        rt.hlinesDrawn = true;
      }
    }
    if (res.fills && rt.fills.length === 0) {
      for (const f of res.fills) {
        const host = rt.series.get(f.a);
        if (!host) continue;
        const fp = new FillPrimitive();
        host.attachPrimitive(fp);
        rt.fills.push(fp);
      }
    }
    if (res.fills) {
      res.fills.forEach((f, i) => {
        const a = res.plots.find((p) => p.id === f.a);
        const b = res.plots.find((p) => p.id === f.b);
        if (a && b && rt.fills[i]) rt.fills[i].setData(a.data, b.data, f.up, f.down);
      });
    }
  }

  // ------------------------------------------------------------------ legend / crosshair

  private onCrosshairMove(p: MouseEventParams<Time>): void {
    const t = p.time === undefined ? null : (p.time as number);
    this.updateLegend(t);
    if (!this.syncing) this.o.onCrosshair?.(t);
  }

  private indexAtTime(t: number): number {
    const v = this.view;
    let lo = 0;
    let hi = v.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (v[mid].t <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  private updateLegend(t: number | null): void {
    const v = this.view;
    if (!this.sym || v.length === 0) {
      this.legend.value = EMPTY_LEGEND;
      return;
    }
    let i = t === null ? v.length - 1 : this.indexAtTime(t);
    if (i < 0) i = v.length - 1;
    const c = v[i];
    const prev = i > 0 ? v[i - 1].c : c.o;
    const chg = c.c - prev;
    const pr = this.sym.precision;
    const inds: LegendIndicator[] = [];
    for (const inst of this.indInst) {
      const rt = this.ind.get(inst.uid);
      const def = getIndicatorDef(inst.defId);
      if (!def) {
        // a custom script that is still loading, failed, or was deleted: say so instead of silently showing nothing
        const info = getCustomInfo(inst.defId);
        if (info) inds.push({ uid: inst.uid, name: `${info.name ?? 'Custom script'}${info.state === 'error' ? ' ⚠ ' + (info.error ?? '') : info.state === 'missing' ? ' (deleted)' : ' …'}`.slice(0, 90), visible: inst.visible, values: [] });
        continue;
      }
      const values: LegendValue[] = [];
      if (rt?.result) {
        for (const p of rt.result.plots) {
          if (p.hidden) continue;
          const val = p.data[i];
          values.push({ title: p.title, value: Number.isFinite(val) ? formatPrice(val, Math.abs(val) >= 100 ? 2 : 4) : '—', color: rt.inst.colors?.[p.id] ?? p.colors?.[i] ?? p.color });
        }
      }
      const warn = isCustomId(inst.defId) && getCustomInfo(inst.defId)?.state === 'error' ? ` ⚠ ${getCustomInfo(inst.defId)?.error ?? ''}`.slice(0, 80) : '';
      inds.push({ uid: inst.uid, name: indLabel(def.shortName, inst.inputs) + warn, visible: inst.visible, values });
    }
    this.legend.value = {
      time: c.t,
      o: formatPrice(c.o, pr),
      h: formatPrice(c.h, pr),
      l: formatPrice(c.l, pr),
      c: formatPrice(c.c, pr),
      v: formatVolume(c.v),
      chg: (chg >= 0 ? '+' : '') + formatPrice(chg, pr),
      chgPct: formatPct(prev ? (chg / prev) * 100 : 0),
      up: chg >= 0,
      indicators: inds,
    };
  }

  /** mirror another panel's crosshair (UNIX s) or clear it */
  setExternalCrosshair(t: number | null): void {
    if (!this.main) return;
    this.syncing = true;
    try {
      if (t === null) this.chart.clearCrosshairPosition();
      else {
        const i = this.indexAtTime(t);
        if (i >= 0) this.chart.setCrosshairPosition(this.view[i].c, this.view[i].t as UTCTimestamp, this.main);
      }
    } finally {
      this.syncing = false;
    }
  }

  // ------------------------------------------------------------------ visible range sync / history paging

  private onRangeChange(r: { from: number; to: number } | null): void {
    if (!r || this.syncing) return;
    // lazy-load older history when the user scrolls near the left edge
    const m = this.managed;
    if (m && !this.replayView && r.from < 25 && !m.exhausted && !this.loadingMoreGuard) {
      this.loadingMoreGuard = true;
      void m.loadMore(1000).finally(() => {
        this.loadingMoreGuard = false;
      });
    }
    if (this.o.onVisibleRange) {
      const a = this.mapper.logicalToTime(r.from);
      const b = this.mapper.logicalToTime(r.to);
      this.o.onVisibleRange(a, b);
    }
    this.positionCountdown();
    if (this.cmpSym && this.firstVisible() !== this.cmpFv) this.scheduleCompare(); // new left edge → new 0 % base
  }

  getVisibleTimeRange(): { from: number; to: number } | null {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    return r ? { from: this.mapper.logicalToTime(r.from), to: this.mapper.logicalToTime(r.to) } : null;
  }

  setVisibleTimeRange(from: number, to: number): void {
    this.syncing = true;
    try {
      this.chart.timeScale().setVisibleLogicalRange({ from: this.mapper.timeToLogical(from), to: this.mapper.timeToLogical(to) });
    } finally {
      setTimeout(() => (this.syncing = false), 0);
    }
  }

  scrollToLatest(): void {
    this.resetAutoScale(); // a price scale moved by hand could leave the latest bars out of sight
    this.chart.timeScale().scrollToRealTime();
  }

  fit(): void {
    this.resetAutoScale();
    const n = this.view.length;
    if (n) this.chart.timeScale().setVisibleLogicalRange({ from: 0, to: n - 1 + 5 });
  }

  // ------------------------------------------------------------------ moving the price scale by hand

  /** read whether the price scale still fits itself to the bars (the library has no event for the axis drag that turns it off) */
  syncAutoScale(): void {
    if (this.destroyed) return;
    const on = this.chart.priceScale('right').options().autoScale !== false;
    if (this.autoScale.value !== on) this.autoScale.value = on;
  }

  /** the "Auto" button, a double tap on the price axis, a new symbol: the price scale fits the bars again */
  resetAutoScale(): void {
    if (this.destroyed) return;
    this.chart.priceScale('right').setAutoScale(true);
    this.syncAutoScale();
  }

  /**
   * Drag up / down inside the chart to move the price range, like TradingView (a finger on a phone, the mouse on a computer). The library
   * only moves the price once auto-scale is off, and the only thing that turned it off was dragging the price axis, which STRETCHES the
   * scale. So the first mostly-vertical drag here switches auto-scale off and moves the range itself; the next drags are the library's own.
   * Left alone: the price axis (stretches, as before), the time axis, indicator panes, log / percent scales, and any drag another tool
   * claimed (drawing, an order line): those turn the chart's own scrolling off, which this respects.
   */
  private bindVerticalPan(host: HTMLElement): void {
    type Drag = { id: number; touch: boolean; x: number; y: number; on: boolean; from: number; to: number; perPx: number };
    let g: Drag | null = null;
    const onMove = (e: PointerEvent): void => {
      if (!g || e.pointerId !== g.id || this.destroyed) return;
      const dy = e.clientY - g.y;
      if (!g.on) {
        const dx = e.clientX - g.x;
        if (Math.abs(dy) < 6 || Math.abs(dy) < Math.abs(dx) * 0.6) return; // not a vertical drag (yet)
        const ps = this.chart.priceScale('right');
        const hs = this.chart.options().handleScroll as { pressedMouseMove?: boolean; vertTouchDrag?: boolean };
        const allowed = g.touch ? hs.vertTouchDrag !== false : hs.pressedMouseMove !== false;
        const r = ps.getVisibleRange();
        const y1 = r ? this.priceToY(r.from) : null;
        const y2 = r ? this.priceToY(r.to) : null;
        if (!allowed || !r || y1 === null || y2 === null || ps.options().mode !== PriceScaleMode.Normal || ps.options().autoScale === false || Math.abs(y1 - y2) < 1) {
          end(); // not ours: the library handles it (or nothing should move)
          return;
        }
        g.on = true;
        g.from = r.from;
        g.to = r.to;
        g.perPx = (r.to - r.from) / Math.abs(y1 - y2); // price per pixel
        ps.setAutoScale(false);
      }
      // dragging up moves the picture up, so lower prices come into view
      const shift = dy * g.perPx;
      this.chart.priceScale('right').setVisibleRange({ from: g.from + shift, to: g.to + shift });
      e.preventDefault();
    };
    const end = (): void => {
      g = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      this.syncAutoScale();
    };
    host.addEventListener('pointerdown', (e: PointerEvent) => {
      if (g) {
        end(); // a second finger (pinch): not a pan
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const rect = host.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      let paneH = rect.height - this.chart.timeScale().height();
      try {
        paneH = this.chart.panes()[0]?.getHeight() ?? paneH;
      } catch {
        /* older layout: the estimate above is fine */
      }
      if (x > rect.width - this.chart.priceScale('right').width() || y > paneH) {
        window.setTimeout(() => this.syncAutoScale(), 250); // the axes: the library stretches the scale there, then auto-scale is off
        return;
      }
      g = { id: e.pointerId, touch: e.pointerType !== 'mouse', x: e.clientX, y: e.clientY, on: false, from: 0, to: 0, perPx: 0 };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    });
    // the axis drag, a double tap / double click on the axis (the library's own reset), the wheel: look again afterwards
    const look = (): void => void window.setTimeout(() => this.syncAutoScale(), 250);
    host.addEventListener('pointerup', look);
    host.addEventListener('dblclick', look);
    host.addEventListener('touchend', look, { passive: true });
    this.panStop = end;
  }

  // ------------------------------------------------------------------ replay

  beginReplayPick(): void {
    if (this.view.length < 5) return;
    this.replayPicking = true;
    this.syncReplayInfo();
  }
  cancelReplayPick(): void {
    this.replayPicking = false;
    this.syncReplayInfo();
  }
  private replayPicking = false;

  private onClick(p: MouseEventParams<Time>): void {
    this.o.onFocus?.();
    if (!this.replayPicking || p.time === undefined) return;
    this.replayPicking = false;
    this.startReplayAt(p.time as number);
  }

  startReplayAt(t: number): void {
    const all = this.managed?.candles;
    if (!all || all.length < 2) return;
    const idx = this.replay.indexAtOrBefore(all, t);
    this.replayPicking = false;
    this.replay.start(all.slice(), Math.max(0, idx));
    this.o.onReplayStarted?.();
  }

  /** start replay a little way back from the latest bar (one-click) */
  startReplayFromRecent(barsBack = 60): void {
    const all = this.managed?.candles;
    if (!all || all.length < 10) return;
    this.replay.start(all.slice(), Math.max(0, all.length - 1 - barsBack));
    this.o.onReplayStarted?.();
  }

  stopReplay(): void {
    this.replayPicking = false;
    this.replay.stop();
    this.syncReplayInfo();
  }

  private syncReplayInfo(): void {
    this.replayInfo.value = { active: this.replay.active, playing: this.replay.state === 'playing', speed: this.replay.speed, index: this.replay.index, total: this.replay.length, picking: this.replayPicking };
  }

  // ------------------------------------------------------------------ price lines (alerts)

  setPriceLines(lines: PriceLineSpec[]): void {
    this.lineSpecs = lines;
    this.redrawPriceLines();
  }

  private redrawPriceLines(): void {
    if (!this.main || this.destroyed) return;
    for (const pl of this.priceLines.values()) this.main.removePriceLine(pl);
    this.priceLines.clear();
    for (const l of this.lineSpecs) {
      this.priceLines.set(l.id, this.main.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.dashed === false ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title: l.title }));
    }
  }

  // ------------------------------------------------------------------ countdown

  private tickCountdown(): void {
    const v = this.view;
    const sym = this.sym;
    const last = v[v.length - 1];
    if (!sym || !last || this.replayView) {
      this.cdEl.style.display = 'none';
      return;
    }
    const left = barEnd(sym.session, this.interval, last.t) - Date.now() / 1000;
    if (left < 0 || left > INTERVAL_SECONDS[this.interval] + 5) {
      this.cdEl.style.display = 'none';
      return;
    }
    this.cdEl.textContent = formatCountdown(left);
    this.positionCountdown();
  }

  private positionCountdown(): void {
    const v = this.view;
    const last = v[v.length - 1];
    if (!this.main || !last || this.replayView) return;
    const y = this.main.priceToCoordinate(last.c);
    if (y === null) {
      this.cdEl.style.display = 'none';
      return;
    }
    const w = this.chart.priceScale('right').width();
    this.cdEl.style.display = this.cdEl.textContent ? 'block' : 'none';
    this.cdEl.style.width = `${w}px`;
    this.cdEl.style.top = `${(y as number) + 13}px`;
  }

  // ------------------------------------------------------------------ misc

  get symbol(): SymbolInfo | null {
    return this.sym;
  }
  get currentInterval(): Interval {
    return this.interval;
  }
  get managedSeries(): ManagedSeries | null {
    return this.managed;
  }
  /** loaded candles (live, or the replay view while replaying) */
  candles(): Candle[] {
    return this.view;
  }
  async retry(): Promise<void> {
    await this.managed?.reload();
  }

  screenshot(): HTMLCanvasElement {
    return this.chart.takeScreenshot();
  }

  destroy(): void {
    this.panStop?.();
    this.destroyed = true;
    if (this.customTimer) clearTimeout(this.customTimer);
    clearInterval(this.cdTimer);
    if (this.indTimer) clearTimeout(this.indTimer);
    this.replay.stop();
    this.releaseCompare();
    this.releaseManaged();
    this.destroyFlow();
    for (const d of this.disposers) d();
    this.disposers = [];
    this.cdEl.remove();
    this.chart.remove();
  }
}

function indLabel(short: string, inputs: Record<string, number | boolean | string>): string {
  const nums = Object.values(inputs).filter((v) => typeof v === 'number').slice(0, 3);
  return nums.length ? `${short} (${nums.join(', ')})` : short;
}
