// Two small SVG charts for Trader Mode: the straddle price through the day and the payoff at expiry. They size themselves to the panel they
// are in (the panels can be dragged to any size), draw with the theme's colours, and have a hover/keyboard readout.

import { useEffect, useRef, useState } from 'preact/hooks';
import { summarise, totalPnl, payoffPoints, payoffRange, type PayoffLeg } from '../../trader/payoff';
import type { SeriesPoint } from '../../trader/straddle';
import { hhmm, inr, inr2, signed } from './fmt';

/** the width and height of an element, kept up to date as it is resized */
export function useSize<T extends HTMLElement>(): [{ current: T | null }, { w: number; h: number }] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = (): void => setSize((s) => (Math.abs(s.w - el.clientWidth) < 1 && Math.abs(s.h - el.clientHeight) < 1 ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

const PAD = { l: 8, r: 52, t: 10, b: 20 };

function niceRange(lo: number, hi: number): [number, number] {
  if (!(hi > lo)) return [lo - 1, hi + 1];
  const pad = (hi - lo) * 0.1;
  return [lo - pad, hi + pad];
}

/** the straddle price line, with a readout under the pointer (or the arrow keys) */
export function StraddleLine({ points, label }: { points: readonly SeriesPoint[]; label: string }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = points.length;
  let body = null;
  if (w > 40 && h > 40 && n >= 2) {
    const ys = points.map((p) => p.v);
    const [lo, hi] = niceRange(Math.min(...ys), Math.max(...ys));
    const x0 = PAD.l;
    const x1 = w - PAD.r;
    const t0 = points[0].t;
    const t1 = points[n - 1].t;
    const X = (t: number): number => x0 + ((t - t0) / Math.max(1, t1 - t0)) * (x1 - x0);
    const Y = (v: number): number => PAD.t + (1 - (v - lo) / (hi - lo)) * (h - PAD.t - PAD.b);
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
    const up = points[n - 1].v >= points[0].v;
    const area = `${d} L${X(t1).toFixed(1)},${(h - PAD.b).toFixed(1)} L${X(t0).toFixed(1)},${(h - PAD.b).toFixed(1)} Z`;
    const idxAt = (clientX: number, rect: DOMRect): number => {
      const t = t0 + ((clientX - rect.left - x0) / Math.max(1, x1 - x0)) * (t1 - t0);
      let best = 0;
      for (let i = 1; i < n; i++) if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i;
      return best;
    };
    const cur = hover !== null ? points[Math.min(hover, n - 1)] : points[n - 1];
    const ticks = [lo + (hi - lo) * 0.1, (lo + hi) / 2, hi - (hi - lo) * 0.1];
    body = (
      <svg
        width={w}
        height={h}
        role="img"
        aria-label={`${label} straddle price through the day: now ${inr2(points[n - 1].v)}`}
        tabIndex={0}
        onPointerMove={(e) => setHover(idxAt(e.clientX, (e.currentTarget as SVGSVGElement).getBoundingClientRect()))}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setHover((v) => Math.max(0, (v ?? n - 1) - 1));
          else if (e.key === 'ArrowRight') setHover((v) => Math.min(n - 1, (v ?? n - 1) + 1));
          else if (e.key === 'Escape') setHover(null);
        }}
        onBlur={() => setHover(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={x0} x2={x1} y1={Y(v)} y2={Y(v)} class="tc-grid" />
            <text x={w - PAD.r + 6} y={Y(v) + 4} class="tc-axis">
              {inr2(v)}
            </text>
          </g>
        ))}
        <path d={area} class={`tc-area ${up ? 'up' : 'down'}`} />
        <path d={d} class={`tc-line ${up ? 'up' : 'down'}`} fill="none" />
        <text x={x0} y={h - 5} class="tc-axis">
          {hhmm(t0)}
        </text>
        <text x={x1} y={h - 5} class="tc-axis" text-anchor="end">
          {hhmm(t1)}
        </text>
        <circle cx={X(cur.t)} cy={Y(cur.v)} r={3.5} class={`tc-dot ${up ? 'up' : 'down'}`} />
        {hover !== null ? <line x1={X(cur.t)} x2={X(cur.t)} y1={PAD.t} y2={h - PAD.b} class="tc-cross" /> : null}
        <g transform={`translate(${Math.min(w - PAD.r - 108, Math.max(x0, X(cur.t) - 54))},${PAD.t})`} class="tc-tip" pointer-events="none">
          <rect width="108" height="20" rx="5" />
          <text x="54" y="14" text-anchor="middle">
            {hhmm(cur.t)} · {inr2(cur.v)}
          </text>
        </g>
      </svg>
    );
  }
  return (
    <div ref={ref} class="tc-box" data-testid="straddle-chart">
      {body ?? <div class="tw-empty">{n < 2 ? 'Not enough bars yet.' : ''}</div>}
    </div>
  );
}

/** profit and loss at expiry for a set of legs, with the price now, the breakevens and the extremes marked */
export function PayoffChart({ legs, spot }: { legs: readonly PayoffLeg[]; spot: number | undefined }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  let body = null;
  if (w > 60 && h > 60 && legs.length > 0) {
    const sum = summarise(legs);
    const { lo, hi } = payoffRange(legs, spot, sum.breakevens);
    const pts = payoffPoints(legs, lo, hi);
    const ys = pts.map((p) => p.y);
    const [ylo, yhi] = niceRange(Math.min(0, ...ys), Math.max(0, ...ys));
    const x0 = PAD.l;
    const x1 = w - PAD.r;
    const X = (x: number): number => x0 + ((x - lo) / (hi - lo)) * (x1 - x0);
    const Y = (y: number): number => PAD.t + (1 - (y - ylo) / (yhi - ylo)) * (h - PAD.t - PAD.b);
    const y0 = Y(0);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
    const area = `${d} L${X(hi).toFixed(1)},${y0.toFixed(1)} L${X(lo).toFixed(1)},${y0.toFixed(1)} Z`;
    const id = `pc-${Math.round(w)}-${Math.round(h)}`;
    const at = hover ?? spot;
    const atPnl = at !== undefined ? totalPnl(legs, at) : undefined;
    body = (
      <svg
        width={w}
        height={h}
        role="img"
        aria-label={`Profit and loss at expiry. ${sum.maxProfit === null ? 'Profit unlimited' : `Best case ${signed(sum.maxProfit)}`}, ${sum.maxLoss === null ? 'loss unlimited' : `worst case ${signed(sum.maxLoss)}`}.`}
        tabIndex={0}
        onPointerMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          setHover(lo + ((e.clientX - r.left - x0) / Math.max(1, x1 - x0)) * (hi - lo));
        }}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          const step = (hi - lo) / 100;
          if (e.key === 'ArrowLeft') setHover((v) => Math.max(lo, (v ?? spot ?? (lo + hi) / 2) - step));
          else if (e.key === 'ArrowRight') setHover((v) => Math.min(hi, (v ?? spot ?? (lo + hi) / 2) + step));
          else if (e.key === 'Escape') setHover(null);
        }}
        onBlur={() => setHover(null)}
      >
        <defs>
          <clipPath id={`${id}-pos`}>
            <rect x={x0} y={0} width={x1 - x0} height={Math.max(0, y0)} />
          </clipPath>
          <clipPath id={`${id}-neg`}>
            <rect x={x0} y={y0} width={x1 - x0} height={Math.max(0, h - y0)} />
          </clipPath>
        </defs>
        <path d={area} class="pc-area up" clip-path={`url(#${id}-pos)`} />
        <path d={area} class="pc-area down" clip-path={`url(#${id}-neg)`} />
        <line x1={x0} x2={x1} y1={y0} y2={y0} class="pc-zero" />
        <path d={d} class="pc-line" fill="none" />
        {sum.breakevens.map((b) => (
          <g key={b}>
            <circle cx={X(b)} cy={y0} r={3.5} class="pc-be" />
            <text x={X(b)} y={y0 + 14} text-anchor="middle" class="tc-axis">
              {inr(b)}
            </text>
          </g>
        ))}
        {spot !== undefined && spot > lo && spot < hi ? (
          <g>
            <line x1={X(spot)} x2={X(spot)} y1={PAD.t} y2={h - PAD.b} class="pc-spot" />
            <text x={X(spot)} y={h - 5} text-anchor="middle" class="tc-axis">
              {inr(spot)}
            </text>
          </g>
        ) : null}
        <text x={w - PAD.r + 6} y={Y(yhi) + 12} class="tc-axis">
          {signed(yhi)}
        </text>
        <text x={w - PAD.r + 6} y={Y(ylo) - 4} class="tc-axis">
          {signed(ylo)}
        </text>
        {hover !== null && atPnl !== undefined ? (
          <g>
            <line x1={X(hover)} x2={X(hover)} y1={PAD.t} y2={h - PAD.b} class="tc-cross" />
            <circle cx={X(hover)} cy={Y(atPnl)} r={3.5} class="pc-dot" />
            <g transform={`translate(${Math.min(w - PAD.r - 130, Math.max(x0, X(hover) - 65))},${PAD.t})`} class="tc-tip" pointer-events="none">
              <rect width="130" height="20" rx="5" />
              <text x="65" y="14" text-anchor="middle">
                {inr(hover)} → {signed(atPnl)}
              </text>
            </g>
          </g>
        ) : null}
      </svg>
    );
  }
  return (
    <div ref={ref} class="tc-box" data-testid="payoff-chart">
      {body}
    </div>
  );
}
