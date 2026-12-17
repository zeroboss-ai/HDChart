// Open interest on the option chain screen: the two OI cells of a strike row, the summary strip (PCR, max pain, support, resistance, totals,
// the future's buildup) and the strike-wise OI chart. Everything here is drawn from one FnoOi snapshot (see data/oi.ts for the maths).

import { useEffect, useState } from 'preact/hooks';
import type { FnoOi, OiLeg, OiRow } from '../../shared/protocol';
import { formatPrice } from '../chart/format';
import { TEXT_SCALE, display } from '../state/display';
import { BUILDUP_TEXT, barMax, barShare, buildup, buildupBullish, clockLabel, fmtOi, inUnit, maxPain, niceTicks, oiChange, pcr, peakStrike, totals, windowAround, type Unit } from '../data/oi';
import { strikeLabel } from '../data/fno';

export type OiMode = 'oi' | 'change';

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
      title={`${strikeLabel(strike)} ${side.toUpperCase()}: open interest ${fmtOi(leg.oi)} shares${chg !== undefined ? `, ${fmtOi(chg, true)} since the previous close` : ''}${tag ? (tag === 'R' ? ' — the most call open interest (resistance)' : ' — the most put open interest (support)') : ''}`}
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
      <span class="chip" title="The strike with the most call open interest">
        <b>RESISTANCE</b> <span class="num" data-testid="oc-res">{res !== undefined ? strikeLabel(res) : '—'}</span>
      </span>
      <span class="chip" title="The strike with the most put open interest">
        <b>SUPPORT</b> <span class="num" data-testid="oc-sup">{sup !== undefined ? strikeLabel(sup) : '—'}</span>
      </span>
      <span class="chip" title="All call open interest in the strikes shown">
        <b>CALL OI</b> <span class="num">{fmtOi(inUnit(t.ce, unit, lot))}</span>
        {t.ceChg !== undefined ? <span class={t.ceChg >= 0 ? 'up' : 'down'}>{fmtOi(inUnit(t.ceChg, unit, lot), true)}</span> : null}
      </span>
      <span class="chip" title="All put open interest in the strikes shown">
        <b>PUT OI</b> <span class="num">{fmtOi(inUnit(t.pe, unit, lot))}</span>
        {t.peChg !== undefined ? <span class={t.peChg >= 0 ? 'up' : 'down'}>{fmtOi(inUnit(t.peChg, unit, lot), true)}</span> : null}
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

// room around the plot for the labels: the label text grows with Settings → Display → Text size (up to 16 px at Extra large), so the top and bottom margins leave space for it
const H_DESKTOP = 292;
const COMPACT_W = 332; // a narrow chart box: a 390 px phone's (370 px) or the computer's side panel (about 310 px) — the drawing scales to fit; 20 strikes fit in it without sideways scrolling
const H_PHONE = 380; // a phone has the height to spare and not the width: a taller, narrower picture
const M_FULL = { l: 58, r: 14, t: 24, b: 46 };
const M_COMPACT = { l: 44, r: 8, t: 24, b: 46 };

/** true on a phone-width screen (the same 820 px line the layout uses); follows rotation */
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
 * Strike-wise open interest: a pair of bars per strike (calls in the "down" colour, puts in the "up" colour — calls cap, puts hold),
 * the underlying's price as a dashed line, and max pain marked on the strike axis. In "change" mode bars go up or down from a zero line.
 */
export function OiChart({ oi, rows, mode, unit, lot, spot, pain, maxStrikes, compact: forceCompact }: { oi: FnoOi; rows: OiRow[]; mode: OiMode; unit: Unit; lot: number | undefined; spot: number | undefined; pain: number | undefined; maxStrikes: number; compact?: boolean }) {
  const auto = useCompact();
  const compact = forceCompact ?? auto; // the side panel is narrow on a computer too, so it asks for the narrow drawing itself
  const H = compact ? H_PHONE : H_DESKTOP;
  const M = compact ? M_COMPACT : M_FULL;
  const shown = windowAround(rows, spot, maxStrikes);
  if (shown.length === 0) return <div class="empty">No open interest to draw yet.</div>;
  const val = (leg: OiLeg | undefined): number => (leg ? (mode === 'oi' ? leg.oi : (oiChange(leg) ?? 0)) : 0);
  const scaled = (n: number): number => inUnit(n, unit, lot);
  const peakCe = peakStrike(shown, 'ce', mode === 'oi' ? 'oi' : 'change');
  const peakPe = peakStrike(shown, 'pe', mode === 'oi' ? 'oi' : 'change');
  let hi = 0;
  let lo = 0;
  for (const r of shown) {
    for (const leg of [r.ce, r.pe]) {
      const v = scaled(val(leg));
      if (v > hi) hi = v;
      if (v < lo) lo = v;
    }
  }
  const ticksUp = niceTicks(hi || 1);
  const top = ticksUp[ticksUp.length - 1];
  const ticksDown = lo < 0 ? niceTicks(-lo).map((v) => -v) : [];
  const bottom = ticksDown.length ? ticksDown[ticksDown.length - 1] : 0;
  const colW = compact ? 14 : 30;
  const W = Math.max(compact ? COMPACT_W : 640, M.l + M.r + shown.length * colW); // more strikes than fit are drawn at full size and scrolled sideways
  const plotW = W - M.l - M.r;
  const slot = plotW / shown.length;
  const barW = Math.max(4, Math.min(14, slot * 0.38));
  const plotH = H - M.t - M.b;
  const span = top - bottom || 1;
  const y = (v: number): number => M.t + ((top - v) / span) * plotH;
  const xMid = (i: number): number => M.l + slot * (i + 0.5);
  // label every n-th strike; bigger text (Settings → Display) needs more room per label, so it counts as more strikes
  const crowd = shown.length * TEXT_SCALE[display.value.size];
  // on a phone the picture is drawn 1:1, so work from the real label width (about 3.2 text heights for a 5-digit strike) against the room each strike has
  const labelW = 11.5 * TEXT_SCALE[display.value.size] * 3.2 + 8;
  const every = compact ? Math.max(1, Math.ceil(labelW / slot)) : crowd > 40 ? 4 : crowd > 24 ? 3 : crowd > 14 ? 2 : 1;
  const painAt = shown.findIndex((r) => r.strike === pain);
  // the bold max-pain label has its own spot: a regular label right next to it would overlap
  const labelled = (i: number): boolean => i % every === 0 && (painAt < 0 || i === painAt || Math.abs(i - painAt) >= every);

  // the underlying's price as an x position between the two strikes around it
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
  const label = `${oi.underlying} ${mode === 'oi' ? 'open interest' : 'change in open interest'} by strike, ${shown.length} strikes${peakCe !== undefined ? `; most calls at ${strikeLabel(peakCe)}` : ''}${peakPe !== undefined ? `; most puts at ${strikeLabel(peakPe)}` : ''}`;

  const bar = (leg: OiLeg | undefined, side: 'ce' | 'pe', i: number, strike: number, peak: boolean): preact.JSX.Element | null => {
    if (!leg) return null;
    const v = scaled(val(leg));
    const x = xMid(i) + (side === 'ce' ? -barW - 0.5 : 0.5);
    const y0 = y(0);
    const y1 = y(v);
    const h = Math.max(Math.abs(y1 - y0), v === 0 ? 0 : 1);
    const chg = oiChange(leg);
    return (
      <rect key={`${side}${strike}`} class={`${side}${peak ? ' peak' : ''}`} x={x} y={Math.min(y0, y1)} width={barW} height={h} rx={1.5} data-testid={`oi-bar-${side}-${strike}`} data-value={scaled(val(leg))}>
        <title>{`${strikeLabel(strike)} ${side.toUpperCase()} — open interest ${fmtOi(scaled(leg.oi))}${chg !== undefined ? `, change ${fmtOi(scaled(chg), true)}` : ''}${unit === 'lots' ? ' lots' : ' shares'}`}</title>
      </rect>
    );
  };

  return (
    <div class="oi-chart-wrap" data-testid="oi-chart-wrap">
      <svg class={`oi-chart${compact ? ' compact' : ''}`} style={compact && W > COMPACT_W ? { minWidth: `${W}px` } : undefined} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} data-testid="oi-chart" data-mode={mode}>
        {[...ticksUp, ...ticksDown.slice(1)].map((v) => (
          <g key={`t${v}`}>
            <line class={v === 0 ? 'zero' : 'grid'} x1={M.l} x2={W - M.r} y1={y(v)} y2={y(v)} />
            <text x={M.l - 6} y={y(v) + 3} text-anchor="end">
              {fmtOi(v, mode === 'change' && v !== 0)}
            </text>
          </g>
        ))}
        {mode === 'change' ? <line class="zero" x1={M.l} x2={W - M.r} y1={y(0)} y2={y(0)} /> : null}
        {shown.map((r, i) => (
          <g key={r.strike}>
            {bar(r.ce, 'ce', i, r.strike, r.strike === peakCe)}
            {bar(r.pe, 'pe', i, r.strike, r.strike === peakPe)}
            {labelled(i) || r.strike === pain ? (
              <text x={xMid(i)} y={H - M.b + 14} text-anchor="middle" class={r.strike === pain ? 'atm-t' : undefined}>
                {strikeLabel(r.strike)}
              </text>
            ) : null}
          </g>
        ))}
        {painIdx >= 0 ? (
          <g data-testid="oi-pain">
            <path class="pain" d={`M${xMid(painIdx) - 5} ${H - M.b + 20} l5 -6 l5 6 z`} />
            <text x={xMid(painIdx)} y={H - 4} text-anchor="middle" class="atm-t">
              max pain
            </text>
          </g>
        ) : null}
        {spotX !== undefined ? (
          <g data-testid="oi-spot">
            <line class="spot" x1={spotX} x2={spotX} y1={M.t - 4} y2={H - M.b} />
            <text class="spot-t" x={spotX} y={M.t - 8} text-anchor="middle">
              {formatPrice(spot as number, 2)}
            </text>
          </g>
        ) : null}
      </svg>
    </div>
  );
}

export function OiChartControls({ mode, setMode, hasPrev, strikes, setStrikes, available }: { mode: OiMode; setMode: (m: OiMode) => void; hasPrev: boolean; strikes: number; setStrikes: (n: number) => void; available: number }) {
  return (
    <div class="oi-ctl">
      <div class="seg" role="group" aria-label="What the bars show">
        <button class={mode === 'oi' ? 'on' : ''} aria-pressed={mode === 'oi'} data-testid="oi-mode-oi" onClick={() => setMode('oi')}>
          Open interest
        </button>
        <button
          class={mode === 'change' ? 'on' : ''}
          aria-pressed={mode === 'change'}
          data-testid="oi-mode-change"
          disabled={!hasPrev}
          title={hasPrev ? undefined : 'Your broker does not send the previous close’s open interest, so the change cannot be worked out.'}
          onClick={() => hasPrev && setMode('change')}
        >
          Change in OI
        </button>
      </div>
      <div class="seg" role="group" aria-label="Strikes drawn">
        {[10, 20, 0].map((n) => (
          <button key={n} class={strikes === n ? 'on' : ''} aria-pressed={strikes === n} data-testid={`oi-win-${n || 'all'}`} disabled={n !== 0 && available <= n * 2 + 1} onClick={() => setStrikes(n)}>
            {n === 0 ? 'All' : `±${n}`}
          </button>
        ))}
      </div>
      <span class="oi-legend">
        <span>
          <i class="ce" />
          Calls
        </span>
        <span>
          <i class="pe" />
          Puts
        </span>
      </span>
    </div>
  );
}

export { barMax, clockLabel };
