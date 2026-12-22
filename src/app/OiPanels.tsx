// Open interest on the option chain screen, OI tab, full-screen OI page and Trader widget:
// the two OI cells of a strike row, the summary strip (PCR, max pain, support, resistance, totals,
// the future's buildup) and the Sensibull-style strike-wise OI chart with floating tooltip OVER the bar.

import { useEffect, useRef, useState } from 'preact/hooks';
import { ChevronLeft, ChevronRight, X } from 'lucide-preact';
import type { FnoOi, OiLeg, OiRow } from '../../shared/protocol';
import { formatPrice } from '../chart/format';
import { TEXT_SCALE, display } from '../state/display';
import { BUILDUP_TEXT, barMax, barShare, buildup, buildupBullish, clockLabel, fmtOi, inUnit, maxPain, nearestStrike, niceTicks, oiChange, pcr, peakStrike, totals, windowAround, type Unit } from '../data/oi';
import { strikeLabel } from '../data/fno';

export type OiMode = 'oi' | 'change';

/** Sensibull-style strike range presets (0 = Show All) */
export const OI_RANGE_PRESETS = [0, 5, 10, 15, 20, 25] as const;

/** honest short description of where the OI change baseline came from */
export function oiBaselineNote(oi: FnoOi): string {
  if (!oi.hasPrev) {
    return oi.broker === 'angel' ? 'Loading full-day OI change (previous close)…' : 'Tracking baseline — OI change appears on next refresh (~20s).';
  }
  if (oi.prevSource === 'session' && oi.baselineAt) return `Intraday change since ${clockLabel(oi.baselineAt)} (hub baseline).`;
  if (oi.prevPartial) return 'Loading full-day OI change (some strikes still syncing)…';
  return 'Change since previous close (full day).';
}

/** one strike's open interest on one side: the number, the change since the previous close under it, and a bar behind it */
export function OiCell({ leg, side, max, unit, lot, tag, strike }: { leg: OiLeg | undefined; side: 'ce' | 'pe'; max: number; unit: Unit; lot: number | undefined; tag?: string; strike: number }) {
  if (!leg) return <div class={`oc-oi ${side} none`} aria-hidden="true" />;
  const chg = oiChange(leg);
  const style = { '--w': String(barShare(leg.oi, max)) } as unknown as Record<string, string>;
  return (
    <div
      class={`oc-oi ${side}${tag ? ' peak' : ''}`}
      style={style}
      data-testid={`oc-oi-${side}-${strike}`}
      data-oi={leg.oi}
      title={`${strikeLabel(strike)} ${side.toUpperCase()}: open interest ${fmtOi(leg.oi)} shares${chg !== undefined ? `, ${fmtOi(chg, true)} change` : ''}${tag ? (tag === 'R' ? ' — the most call open interest (resistance)' : ' — the most put open interest (support)') : ''}`}
    >
      <span class="v" data-tag={tag}>
        {fmtOi(inUnit(leg.oi, unit, lot))}
      </span>
      {chg !== undefined ? <span class={`d ${chg > 0 ? 'up' : chg < 0 ? 'down' : ''}`}>{fmtOi(inUnit(chg, unit, lot), true)}</span> : null}
    </div>
  );
}

const pcrText = (x: number | undefined): string => (x === undefined ? '—' : x.toFixed(2));

/** PCR, max pain, support and resistance, the totals, and the future's own open interest with its buildup reading */
export function OiSummary({ oi, unit, lot, futLtp, futPc }: { oi: FnoOi; unit: Unit; lot: number | undefined; futLtp: number | undefined; futPc: number | undefined }) {
  const t = totals(oi.rows);
  const res = peakStrike(oi.rows, 'ce');
  const sup = peakStrike(oi.rows, 'pe');
  const pain = maxPain(oi.rows);
  const futChg = oiChange(oi.fut);
  const pc = futPc ?? oi.fut?.pc;
  const bu = oi.fut && futLtp !== undefined && pc !== undefined ? buildup(futLtp - pc, futChg) : undefined;
  return (
    <div class="oc-sum" data-testid="oc-oi-summary" role="group" aria-label="Open interest summary">
      <span class="chip" title="Put–call ratio by open interest: all puts ÷ all calls, over the strikes shown">
        <b>PCR</b> <span class="num" data-testid="oc-pcr">{pcrText(pcr(oi.rows))}</span>
      </span>
      <span class="chip" title="The expiry price at which option buyers together would lose the most, from the strikes shown">
        <b>MAX PAIN</b> <span class="num" data-testid="oc-maxpain">{pain !== undefined ? strikeLabel(pain) : '—'}</span>
      </span>
      <span class="chip" title="The strike with the most put open interest">
        <b>SUPPORT</b> <span class="num" data-testid="oc-sup">{sup !== undefined ? strikeLabel(sup) : '—'}</span>
      </span>
      <span class="chip" title="The strike with the most call open interest">
        <b>RESISTANCE</b> <span class="num" data-testid="oc-res">{res !== undefined ? strikeLabel(res) : '—'}</span>
      </span>
      <span class="chip" title="All put open interest in the strikes shown">
        <b>PUT OI</b> <span class="num">{fmtOi(inUnit(t.pe, unit, lot))}</span>
        {t.peChg !== undefined ? <span class={t.peChg >= 0 ? 'up' : 'down'}>{fmtOi(inUnit(t.peChg, unit, lot), true)}</span> : null}
      </span>
      <span class="chip" title="All call open interest in the strikes shown">
        <b>CALL OI</b> <span class="num">{fmtOi(inUnit(t.ce, unit, lot))}</span>
        {t.ceChg !== undefined ? <span class={t.ceChg >= 0 ? 'up' : 'down'}>{fmtOi(inUnit(t.ceChg, unit, lot), true)}</span> : null}
      </span>
      {oi.fut ? (
        <span class={`chip${bu ? (buildupBullish(bu) ? ' bull' : ' bear') : ''}`} data-testid="oc-fut-oi" title="Open interest of the future of this expiry. Price and open interest moving together read as buildup (new positions) or unwinding/covering (positions closing).">
          <b>FUTURE OI</b> <span class="num">{fmtOi(inUnit(oi.fut.oi, unit, lot))}</span>
          {futChg !== undefined ? <span class={futChg >= 0 ? 'up' : 'down'}>{fmtOi(inUnit(futChg, unit, lot), true)}</span> : null}
          {bu ? <span class="num" data-testid="oc-fut-buildup">{BUILDUP_TEXT[bu]}</span> : null}
        </span>
      ) : null}
    </div>
  );
}

// ---- the chart

const H_DESKTOP = 310;
const COMPACT_W = 332;
const H_PHONE = 360;
const M_FULL = { l: 62, r: 18, t: 34, b: 50 };
const M_COMPACT = { l: 46, r: 10, t: 32, b: 48 };

function useCompact(): boolean {
  const q = '(max-width: 820px)';
  const [c, setC] = useState(() => typeof matchMedia === 'function' && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(q);
    const on = (): void => setC(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return c;
}

/**
 * Sensibull-style strike-wise open interest chart:
 * - Put (green) bar on the LEFT, Call (red) bar on the RIGHT per strike
 * - Spot dashed line with pill label at top
 * - Floating tooltip box rendered ON TOP of the bars when hovering or clicking/tapping any strike
 * - Centered legend + selected strike quick strip (Put first, then Call) below the bars
 */
export function OiChart({
  oi,
  rows,
  mode,
  unit,
  lot,
  spot,
  pain,
  maxStrikes,
  compact: forceCompact,
  fullWidth = false,
  preFiltered = false,
  hideBottomDetail = false,
}: {
  oi: FnoOi;
  rows: OiRow[];
  mode: OiMode;
  unit: Unit;
  lot: number | undefined;
  spot: number | undefined;
  pain: number | undefined;
  maxStrikes: number;
  compact?: boolean;
  fullWidth?: boolean;
  preFiltered?: boolean;
  hideBottomDetail?: boolean;
}) {
  const auto = useCompact();
  const compact = forceCompact ?? auto;
  const phoneFull = fullWidth && auto;
  const [selected, setSelected] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [tipOpen, setTipOpen] = useState(false);
  const [measuredH, setMeasuredH] = useState(340);
  const [measuredW, setMeasuredW] = useState(920);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSelected(null);
    setHovered(null);
    setTipOpen(false);
  }, [oi.underlying, oi.expiry]);

  useEffect(() => {
    if (!fullWidth) return;
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = (): void => {
      const h = Math.floor(el.clientHeight);
      const w = Math.floor(el.clientWidth);
      if (h > 140) setMeasuredH(h);
      if (w > 240) setMeasuredW(w);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fullWidth]);

  const H = phoneFull ? 286 : fullWidth ? Math.max(220, measuredH - 4) : compact ? H_PHONE : H_DESKTOP;
  const M = compact ? M_COMPACT : M_FULL;
  const shown = preFiltered ? rows : windowAround(rows, spot, maxStrikes);
  const atmStrike = nearestStrike(shown, spot);
  const activeStrike = hovered ?? selected;
  const selIdx = Math.max(
    0,
    (() => {
      if (activeStrike !== null) {
        const i = shown.findIndex((r) => r.strike === activeStrike);
        if (i >= 0) return i;
      }
      const a = atmStrike !== undefined ? shown.findIndex((r) => r.strike === atmStrike) : -1;
      return a >= 0 ? a : Math.floor(shown.length / 2);
    })(),
  );
  const selRow = shown[selIdx];

  const colW = phoneFull ? 20 : fullWidth ? 20 : compact ? 15 : 28;
  const baseW = phoneFull ? Math.max(340, measuredW - 4) : fullWidth ? Math.max(640, measuredW - 8) : compact ? COMPACT_W : 640;
  const W = Math.max(baseW, M.l + M.r + shown.length * colW);
  const plotW = W - M.l - M.r;
  const slot = shown.length > 0 ? plotW / shown.length : 1;

  const scrollToIdx = (idx: number): void => {
    const el = wrapRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1 || shown.length === 0) return;
    const px = ((M.l + slot * (idx + 0.5)) / W) * el.scrollWidth;
    el.scrollLeft = Math.max(0, px - el.clientWidth / 2);
  };

  useEffect(() => {
    scrollToIdx(selIdx);
  }, [oi.underlying, oi.expiry, maxStrikes, shown.length, fullWidth]);

  if (shown.length === 0) return <div class="empty">No strikes in this range.</div>;

  const val = (leg: OiLeg | undefined): number => (leg ? (mode === 'oi' ? leg.oi : (oiChange(leg) ?? 0)) : 0);
  const scaled = (n: number): number => inUnit(n, unit, lot);
  const peakCe = peakStrike(shown, 'ce', mode === 'oi' ? 'oi' : 'change');
  const peakPe = peakStrike(shown, 'pe', mode === 'oi' ? 'oi' : 'change');
  let hi = 0;
  let lo = 0;
  for (const r of shown) {
    for (const leg of [r.pe, r.ce]) {
      const v = scaled(val(leg));
      if (v > hi) hi = v;
      if (v < lo) lo = v;
    }
  }
  const ticksUp = niceTicks(hi || 1);
  const top = ticksUp[ticksUp.length - 1];
  const ticksDown = lo < 0 ? niceTicks(-lo).map((v) => -v) : [];
  const bottom = ticksDown.length ? ticksDown[ticksDown.length - 1] : 0;
  const barW = Math.max(4, Math.min(fullWidth ? 16 : 13, slot * 0.36));
  const plotH = H - M.t - M.b;
  const span = top - bottom || 1;
  const y = (v: number): number => M.t + ((top - v) / span) * plotH;
  const xMid = (i: number): number => M.l + slot * (i + 0.5);
  const labelW = 11.5 * TEXT_SCALE[display.value.size] * 3.2 + 8;
  const every = Math.max(1, Math.ceil(labelW / slot));
  const painAt = shown.findIndex((r) => r.strike === pain);
  const labelled = (i: number): boolean => i % every === 0 && (painAt < 0 || i === painAt || Math.abs(i - painAt) >= every);

  // spot dashed line x coordinate
  let spotX: number | undefined;
  if (spot !== undefined && shown.length > 1) {
    const first = shown[0].strike;
    const last = shown[shown.length - 1].strike;
    if (spot >= first && spot <= last) {
      let i = 0;
      while (i < shown.length - 2 && shown[i + 1].strike <= spot) i++;
      const a = shown[i].strike;
      const b = shown[i + 1].strike;
      spotX = xMid(i) + ((spot - a) / (b - a || 1)) * slot;
    }
  }
  const painIdx = pain !== undefined ? shown.findIndex((r) => r.strike === pain) : -1;
  const label = `${oi.underlying} ${mode === 'oi' ? 'open interest' : 'change in open interest'} by strike, ${shown.length} strikes`;

  // Put LEFT (green), Call RIGHT (red) — matches Sensibull
  const bar = (leg: OiLeg | undefined, side: 'pe' | 'ce', i: number, strike: number, peak: boolean): preact.JSX.Element | null => {
    if (!leg) return null;
    const v = scaled(val(leg));
    const x = xMid(i) + (side === 'pe' ? -barW - 0.5 : 0.5);
    const y0 = y(0);
    const y1 = y(v);
    const h = Math.max(Math.abs(y1 - y0), v === 0 ? 0 : 1.5);
    return (
      <rect
        key={`${side}${strike}`}
        class={`oi-bar ${side}${peak ? ' peak' : ''}`}
        x={x}
        y={Math.min(y0, y1)}
        width={barW}
        height={h}
        rx={2}
        data-testid={`oi-bar-${side}-${strike}`}
        data-value={v}
      />
    );
  };

  const selPe = selRow.pe;
  const selCe = selRow.ce;
  const selPeChg = oiChange(selPe);
  const selCeChg = oiChange(selCe);
  const selPcr = selCe && selCe.oi > 0 ? (selPe?.oi ?? 0) / selCe.oi : undefined;
  const unitSuffix = unit === 'lots' ? 'lots' : 'qty';
  const chgClass = (v: number | undefined): string => (v === undefined || v === 0 ? '' : v > 0 ? 'up' : 'down');

  // Floating tooltip position OVER the bar (strictly clamped inside plot so it never clips top/bottom)
  const tipPct = (xMid(selIdx) / W) * 100;
  const flipLeft = tipPct > 56;
  const showFloating = tipOpen || hovered !== null;
  const tipAnchorY = Math.min(y(scaled(val(selPe))), y(scaled(val(selCe))), y(0));
  const tipTopPct = Math.max(10, Math.min(54, (tipAnchorY / H) * 100));

  const spotText = spot !== undefined ? `${oi.underlying} ${formatPrice(spot, 0)}` : undefined;
  const spotPillW = spotText ? Math.max(76, spotText.length * 7.2 + 16) : 0;

  return (
    <div class={`oi-chart-box${fullWidth ? ' full' : ''}`}>
      <div
        class="oi-chart-wrap"
        ref={wrapRef}
        data-testid="oi-chart-wrap"
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setHovered(null);
        }}
      >
        <div class="oi-plot-stage" style={phoneFull ? { width: `${W}px`, minWidth: '100%' } : compact && W > COMPACT_W ? { minWidth: `${W}px` } : fullWidth ? { minWidth: `${Math.min(W, 680)}px` } : undefined}>
          <svg
            class={`oi-chart${compact ? ' compact' : ''}${fullWidth ? ' full' : ''}`}
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={label}
            data-testid="oi-chart"
            data-mode={mode}
          >
            {showFloating || selected !== null ? (
              <rect class="sel-band" x={M.l + slot * selIdx} y={M.t} width={slot} height={plotH} rx={2} data-testid="oi-sel-band" />
            ) : null}
            {[...ticksUp, ...ticksDown.slice(1)].map((v) => (
              <g key={`t${v}`}>
                <line class={v === 0 ? 'zero' : 'grid'} x1={M.l} x2={W - M.r} y1={y(v)} y2={y(v)} />
                <text x={M.l - 8} y={y(v) + 4} text-anchor="end">
                  {fmtOi(v, mode === 'change' && v !== 0)}
                </text>
              </g>
            ))}
            {mode === 'change' ? <line class="zero" x1={M.l} x2={W - M.r} y1={y(0)} y2={y(0)} /> : null}
            {shown.map((r, i) => (
              <g key={r.strike}>
                {bar(r.pe, 'pe', i, r.strike, r.strike === peakPe)}
                {bar(r.ce, 'ce', i, r.strike, r.strike === peakCe)}
                {labelled(i) || r.strike === pain ? (
                  <text
                    x={xMid(i)}
                    y={H - M.b + 16}
                    text-anchor="middle"
                    class={r.strike === pain || r.strike === selRow.strike ? 'atm-t' : undefined}
                  >
                    {strikeLabel(r.strike)}
                  </text>
                ) : null}
              </g>
            ))}
            {painIdx >= 0 ? (
              <g data-testid="oi-pain">
                <path class="pain" d={`M${xMid(painIdx) - 4.5} ${H - M.b + 24} l4.5 -5.5 l4.5 5.5 z`} />
                <text x={xMid(painIdx)} y={H - 8} text-anchor="middle" class="atm-t">
                  max pain
                </text>
              </g>
            ) : null}
            {spotX !== undefined && spotText ? (
              <g data-testid="oi-spot">
                <line class="spot" x1={spotX} x2={spotX} y1={M.t - 4} y2={H - M.b} />
                <rect class="spot-pill" x={Math.max(M.l, Math.min(W - M.r - spotPillW, spotX - spotPillW / 2))} y={6} width={spotPillW} height={22} rx={5} />
                <text class="spot-t" x={Math.max(M.l + spotPillW / 2, Math.min(W - M.r - spotPillW / 2, spotX))} y={21} text-anchor="middle">
                  {spotText}
                </text>
              </g>
            ) : null}
            {showFloating || selected !== null ? (
              <line class="cross-line" x1={xMid(selIdx)} x2={xMid(selIdx)} y1={M.t} y2={H - M.b} />
            ) : null}
            {shown.map((r, i) => (
              <rect
                key={`hit-${r.strike}`}
                class="hit"
                x={M.l + slot * i}
                y={M.t}
                width={slot}
                height={plotH}
                data-testid={`oi-hit-${r.strike}`}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'mouse') setHovered(r.strike);
                }}
                onClick={() => {
                  if (tipOpen && selected === r.strike) {
                    setTipOpen(false);
                    setSelected(null);
                  } else {
                    setSelected(r.strike);
                    setTipOpen(true);
                  }
                }}
              />
            ))}
          </svg>

          {showFloating ? (
            <div
              class={`oi-float${flipLeft ? ' flip' : ''}`}
              style={{ left: `${tipPct}%`, top: `${tipTopPct}%` }}
              data-testid="oi-float"
              role="tooltip"
            >
              <div class="oi-float-head">
                <strong class="num">{strikeLabel(selRow.strike)}</strong>
                {selRow.strike === atmStrike ? <span class="atm-tag">ATM</span> : null}
                {selPcr !== undefined ? <span class="pcr-tag num">PCR {selPcr.toFixed(2)}</span> : null}
                {tipOpen && hovered === null ? (
                  <button
                    class="oi-float-x"
                    type="button"
                    aria-label="Close tooltip"
                    onClick={(e) => {
                      e.stopPropagation();
                      setTipOpen(false);
                      setSelected(null);
                    }}
                  >
                    <X size={12} />
                  </button>
                ) : null}
              </div>
              <div class="oi-float-row pe">
                <span class="lbl">
                  <i class="pe" /> {mode === 'change' ? 'Put OI chg' : 'Put OI'}
                </span>
                <span class={`tot num ${mode === 'change' ? chgClass(selPeChg) : ''}`}>
                  {mode === 'change' ? (selPeChg !== undefined ? fmtOi(scaled(selPeChg), true) : '—') : selPe ? fmtOi(scaled(selPe.oi)) : '—'}
                </span>
              </div>
              <div class="oi-float-row ce">
                <span class="lbl">
                  <i class="ce" /> {mode === 'change' ? 'Call OI chg' : 'Call OI'}
                </span>
                <span class={`tot num ${mode === 'change' ? chgClass(selCeChg) : ''}`}>
                  {mode === 'change' ? (selCeChg !== undefined ? fmtOi(scaled(selCeChg), true) : '—') : selCe ? fmtOi(scaled(selCe.oi)) : '—'}
                </span>
              </div>
              <div class="oi-float-sub single">
                <span>Side</span>
                <span>{mode === 'change' ? `Chg OI (${unitSuffix})` : `OI (${unitSuffix})`}</span>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Centered Sensibull-style legend */}
      <div class="oi-center-legend">
        <span>
          <i class="pe" /> {mode === 'change' ? 'Put OI chg' : 'Put OI'}
        </span>
        <span>
          <i class="ce" /> {mode === 'change' ? 'Call OI chg' : 'Call OI'}
        </span>
      </div>

      {/* Optional compact below-bar readout (hidden on full-screen desktop OI page, where the floating box on the bar is used) */}
      {hideBottomDetail ? null : (
      <div class="oi-detail" data-testid="oi-selected" role="region" aria-label={`Selected strike ${strikeLabel(selRow.strike)} open interest`}>
        <div class="oi-detail-head">
          <button
            class="oi-step"
            type="button"
            aria-label="Previous strike"
            data-testid="oi-sel-prev"
            disabled={selIdx <= 0}
            onClick={() => {
              const next = selIdx - 1;
              setHovered(null);
              setSelected(shown[next].strike);
              setTipOpen(true);
              scrollToIdx(next);
            }}
          >
            <ChevronLeft size={14} />
          </button>
          <span class="oi-sel-title">
            <span class="muted">Strike</span>{' '}
            <strong class="num" data-testid="oi-selected-strike">
              {strikeLabel(selRow.strike)}
            </strong>
            {selRow.strike === atmStrike ? <span class="atm-tag">ATM</span> : null}
            <span class="unit-tag">{unitSuffix}</span>
          </span>
          {selPcr !== undefined ? (
            <span class="strike-pcr" title="Put-call ratio for the selected strike">
              PCR <b class="num">{selPcr.toFixed(2)}</b>
            </span>
          ) : null}
          <button
            class="oi-step"
            type="button"
            aria-label="Next strike"
            data-testid="oi-sel-next"
            disabled={selIdx >= shown.length - 1}
            onClick={() => {
              const next = selIdx + 1;
              setHovered(null);
              setSelected(shown[next].strike);
              setTipOpen(true);
              scrollToIdx(next);
            }}
          >
            <ChevronRight size={14} />
          </button>
        </div>

        <div class="oi-detail-grid">
          <div class="oi-side pe" data-testid="oi-sel-pe">
            <div class="oi-side-hdr">
              <i class="pe" />
              <span>{mode === 'change' ? 'Put OI chg' : 'Put OI'}</span>
            </div>
            <div class="oi-kv">
              <span class="k">{mode === 'change' ? 'Change in OI' : 'Open Interest'}</span>
              <span class={`v num ${mode === 'change' ? chgClass(selPeChg) : ''}`} data-testid={mode === 'change' ? 'oi-sel-pe-chg' : 'oi-sel-pe-oi'}>
                {mode === 'change' ? (selPeChg !== undefined ? fmtOi(scaled(selPeChg), true) : '—') : selPe ? fmtOi(scaled(selPe.oi)) : '—'}
              </span>
            </div>
          </div>

          <div class="oi-side ce" data-testid="oi-sel-ce">
            <div class="oi-side-hdr">
              <i class="ce" />
              <span>{mode === 'change' ? 'Call OI chg' : 'Call OI'}</span>
            </div>
            <div class="oi-kv">
              <span class="k">{mode === 'change' ? 'Change in OI' : 'Open Interest'}</span>
              <span class={`v num ${mode === 'change' ? chgClass(selCeChg) : ''}`} data-testid={mode === 'change' ? 'oi-sel-ce-chg' : 'oi-sel-ce-oi'}>
                {mode === 'change' ? (selCeChg !== undefined ? fmtOi(scaled(selCeChg), true) : '—') : selCe ? fmtOi(scaled(selCe.oi)) : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>
      )}
    </div>
  );
}

/** Sensibull-style controls: OI Change first, Open Interest second; Show All / 5 / 10 / 15 / 20 / 25 strikes */
export function OiChartControls({
  mode,
  setMode,
  hasPrev,
  strikes,
  setStrikes,
  available,
}: {
  mode: OiMode;
  setMode: (m: OiMode) => void;
  hasPrev: boolean;
  strikes: number;
  setStrikes: (n: number) => void;
  available: number;
}) {
  return (
    <div class="oi-ctl">
      <div class="seg" role="group" aria-label="What the bars show">
        <button
          class={mode === 'change' ? 'on' : ''}
          aria-pressed={mode === 'change'}
          data-testid="oi-mode-change"
          title={hasPrev ? 'Change in open interest' : 'Session baseline captured — intraday OI change updates every 20s'}
          onClick={() => setMode('change')}
        >
          OI Change
        </button>
        <button class={mode === 'oi' ? 'on' : ''} aria-pressed={mode === 'oi'} data-testid="oi-mode-oi" onClick={() => setMode('oi')}>
          Open Interest
        </button>
      </div>
      <div class="seg" role="group" aria-label="Strikes above and below ATM">
        {OI_RANGE_PRESETS.map((n) => (
          <button
            key={n}
            class={strikes === n ? 'on' : ''}
            aria-pressed={strikes === n}
            data-testid={`oi-win-${n || 'all'}`}
            disabled={n !== 0 && available > 0 && available < n}
            onClick={() => setStrikes(n)}
          >
            {n === 0 ? 'Show All' : String(n)}
          </button>
        ))}
      </div>
    </div>
  );
}

export { barMax, clockLabel };
