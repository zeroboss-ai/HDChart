// Trend / overlay indicators (drawn on the price pane).

import { ta } from '../ta';
import type { IndicatorDef, MarkerShape, Plot } from '../types';
import { COLOR, defineIndicator, floatInput, intInput, linePlot, num, rgba, selectInput, sourceInput, src } from './util';

type S = Float64Array;

function movingAverage(
  id: string,
  name: string,
  shortName: string,
  description: string,
  defLen: number,
  color: string,
  fn: (x: S, len: number) => S,
): IndicatorDef {
  return defineIndicator({
    id,
    name,
    shortName,
    group: 'Trend',
    overlay: true,
    description,
    inputs: [intInput('length', 'Length', defLen, 1, 1000), sourceInput('close')],
    run(c, v) {
      const len = num(v, 'length');
      return { plots: [linePlot('ma', `${shortName} ${len}`, fn(src(c, v), len), color)] };
    },
  });
}

const sma = movingAverage('sma', 'Simple Moving Average', 'SMA', 'Arithmetic mean of the last N values.', 20, COLOR.blue, ta.sma);
const ema = movingAverage('ema', 'Exponential Moving Average', 'EMA', 'Exponentially weighted average (alpha = 2/(N+1)), seeded with an SMA.', 20, COLOR.amber, ta.ema);
const wma = movingAverage('wma', 'Weighted Moving Average', 'WMA', 'Linearly weighted average: the newest bar counts N times, the oldest once.', 20, COLOR.purple, ta.wma);
const hma = movingAverage('hma', 'Hull Moving Average', 'HMA', 'Low-lag smoothing: WMA(2*WMA(N/2) - WMA(N), sqrt(N)).', 21, COLOR.teal, ta.hma);

const vwma = defineIndicator({
  id: 'vwma',
  name: 'Volume Weighted Moving Average',
  shortName: 'VWMA',
  group: 'Trend',
  overlay: true,
  description: 'Moving average where each bar is weighted by its volume.',
  inputs: [intInput('length', 'Length', 20, 1, 1000), sourceInput('close')],
  run(c, v) {
    const len = num(v, 'length');
    return { plots: [linePlot('ma', `VWMA ${len}`, ta.vwma(src(c, v), c.v, len), COLOR.pink)] };
  },
});

const vwap = defineIndicator({
  id: 'vwap',
  name: 'VWAP (session)',
  shortName: 'VWAP',
  group: 'Trend',
  overlay: true,
  description: 'Volume-weighted average price of (H+L+C)/3, restarting at the first bar of each local day of the symbol.',
  inputs: [],
  run(c) {
    return { plots: [linePlot('vwap', 'VWAP', ta.vwap(c.t, c.h, c.l, c.c, c.v, c.tz), COLOR.amber)] };
  },
});

const bbands = defineIndicator({
  id: 'bbands',
  name: 'Bollinger Bands',
  shortName: 'BB',
  group: 'Trend',
  overlay: true,
  description: 'SMA basis with bands at +/- N population standard deviations.',
  inputs: [intInput('length', 'Length', 20, 1, 500), floatInput('mult', 'StdDev multiplier', 2, 0.1, 10), sourceInput('close')],
  run(c, v) {
    const b = ta.bb(src(c, v), num(v, 'length'), num(v, 'mult'));
    return {
      plots: [
        linePlot('basis', 'Basis', b.basis, COLOR.amber, 1),
        linePlot('upper', 'Upper', b.upper, COLOR.blue, 1),
        linePlot('lower', 'Lower', b.lower, COLOR.blue, 1),
      ],
      fills: [{ a: 'upper', b: 'lower', up: rgba(COLOR.blue, 0.08) }],
    };
  },
});

const keltner = defineIndicator({
  id: 'keltner',
  name: 'Keltner Channels',
  shortName: 'KC',
  group: 'Trend',
  overlay: true,
  description: 'EMA basis with bands at +/- N x ATR.',
  inputs: [
    intInput('length', 'EMA length', 20, 1, 500),
    intInput('atrLength', 'ATR length', 10, 1, 500),
    floatInput('mult', 'ATR multiplier', 2, 0.1, 20),
    sourceInput('close'),
  ],
  run(c, v) {
    const basis = ta.ema(src(c, v), num(v, 'length'));
    const a = ta.atr(c.h, c.l, c.c, num(v, 'atrLength'));
    const m = num(v, 'mult');
    const upper = new Float64Array(c.length);
    const lower = new Float64Array(c.length);
    for (let i = 0; i < c.length; i++) {
      upper[i] = basis[i] + m * a[i];
      lower[i] = basis[i] - m * a[i];
    }
    return {
      plots: [
        linePlot('basis', 'Basis', basis, COLOR.amber, 1),
        linePlot('upper', 'Upper', upper, COLOR.purple, 1),
        linePlot('lower', 'Lower', lower, COLOR.purple, 1),
      ],
      fills: [{ a: 'upper', b: 'lower', up: rgba(COLOR.purple, 0.08) }],
    };
  },
});

const donchian = defineIndicator({
  id: 'donchian',
  name: 'Donchian Channels',
  shortName: 'DC',
  group: 'Trend',
  overlay: true,
  description: 'Highest high / lowest low of the last N bars (current bar included) and their midpoint.',
  inputs: [intInput('length', 'Length', 20, 1, 500)],
  run(c, v) {
    const len = num(v, 'length');
    const upper = ta.highest(c.h, len);
    const lower = ta.lowest(c.l, len);
    const basis = new Float64Array(c.length);
    for (let i = 0; i < c.length; i++) basis[i] = (upper[i] + lower[i]) / 2;
    return {
      plots: [
        linePlot('upper', 'Upper', upper, COLOR.blue, 1),
        linePlot('lower', 'Lower', lower, COLOR.blue, 1),
        linePlot('basis', 'Basis', basis, COLOR.amber, 1, { lineStyle: 'dashed' }),
      ],
      fills: [{ a: 'upper', b: 'lower', up: rgba(COLOR.blue, 0.06) }],
    };
  },
});

/** shift a series forward by `d` bars (out[i] = x[i-d]); NaN for the first d bars. Causal. */
function shiftForward(x: S, d: number): S {
  if (d <= 0) return x;
  const out = new Float64Array(x.length).fill(NaN);
  for (let i = d; i < x.length; i++) out[i] = x[i - d];
  return out;
}

const ichimoku = defineIndicator({
  id: 'ichimoku',
  name: 'Ichimoku Cloud',
  shortName: 'Ichimoku',
  group: 'Trend',
  overlay: true,
  description:
    'Tenkan, Kijun and Senkou A/B. By default the cloud is NOT displaced forward (arrays cannot extend past the last bar); ' +
    'set Displacement (e.g. 26) to draw it shifted forward inside the loaded history. The Chikou span is omitted: it needs future bars.',
  inputs: [
    intInput('tenkan', 'Tenkan length', 9, 1, 200),
    intInput('kijun', 'Kijun length', 26, 1, 200),
    intInput('senkouB', 'Senkou B length', 52, 1, 400),
    intInput('displacement', 'Displacement (0 = not displaced)', 0, 0, 100),
  ],
  run(c, v) {
    const mid = (len: number): S => {
      const hh = ta.highest(c.h, len);
      const ll = ta.lowest(c.l, len);
      const out = new Float64Array(c.length);
      for (let i = 0; i < c.length; i++) out[i] = (hh[i] + ll[i]) / 2;
      return out;
    };
    const tenkan = mid(num(v, 'tenkan'));
    const kijun = mid(num(v, 'kijun'));
    const rawA = new Float64Array(c.length);
    for (let i = 0; i < c.length; i++) rawA[i] = (tenkan[i] + kijun[i]) / 2;
    const rawB = mid(num(v, 'senkouB'));
    const d = num(v, 'displacement');
    const suffix = d === 0 ? ' (not displaced)' : '';
    return {
      plots: [
        linePlot('tenkan', 'Tenkan', tenkan, COLOR.blue, 1),
        linePlot('kijun', 'Kijun', kijun, COLOR.amber, 1),
        linePlot('senkouA', `Senkou A${suffix}`, shiftForward(rawA, d), COLOR.green, 1),
        linePlot('senkouB', `Senkou B${suffix}`, shiftForward(rawB, d), COLOR.red, 1),
      ],
      fills: [{ a: 'senkouA', b: 'senkouB', up: rgba(COLOR.green, 0.14), down: rgba(COLOR.red, 0.14) }],
    };
  },
});

const supertrend = defineIndicator({
  id: 'supertrend',
  name: 'SuperTrend',
  shortName: 'ST',
  group: 'Trend',
  overlay: true,
  description: 'ATR-based trailing stop that flips when price closes through it (green = up-trend, red = down-trend).',
  inputs: [intInput('length', 'ATR length', 10, 1, 200), floatInput('mult', 'ATR multiplier', 3, 0.1, 20)],
  run(c, v) {
    const st = ta.supertrend(c.h, c.l, c.c, num(v, 'length'), num(v, 'mult'));
    const up = new Float64Array(c.length).fill(NaN);
    const down = new Float64Array(c.length).fill(NaN);
    for (let i = 0; i < c.length; i++) {
      if (st.dir[i] === 1) up[i] = st.line[i];
      else if (st.dir[i] === -1) down[i] = st.line[i];
    }
    return {
      plots: [linePlot('up', 'Up trend', up, COLOR.green, 2), linePlot('down', 'Down trend', down, COLOR.red, 2)],
    };
  },
});

/**
 * Parabolic SAR (Wilder). Initial trend from the first two valid bars (close up => long, SAR = previous low, EP = high).
 * Each bar: SAR += AF*(EP-SAR); a trend flip happens when price pierces the SAR (SAR then jumps to the old EP, AF resets);
 * otherwise EP/AF are extended on a new extreme; finally SAR may not enter the previous two bars' range.
 * UNVERIFIED: order of the penetration check vs the two-bar clamp and the init bar follow the commonly published
 * TradingView behaviour as recalled from memory; after the first reversal the state no longer depends on the init.
 * dir: 1 = long (SAR below price), -1 = short.
 */
export function parabolicSar(h: S, l: S, c: S, start: number, inc: number, maxAf: number): { sar: S; dir: S } {
  const n = c.length;
  const sar = new Float64Array(n).fill(NaN);
  const dir = new Float64Array(n).fill(NaN);
  const ok = (i: number) => i >= 0 && Number.isFinite(h[i]) && Number.isFinite(l[i]) && Number.isFinite(c[i]);
  let init = false;
  let up = false;
  let s = 0;
  let ep = 0;
  let af = start;
  for (let i = 0; i < n; i++) {
    if (!ok(i)) {
      init = false;
      continue;
    }
    let first = false;
    if (!init) {
      if (!ok(i - 1)) continue; // need two consecutive valid bars
      up = c[i] > c[i - 1];
      s = up ? l[i - 1] : h[i - 1];
      ep = up ? h[i] : l[i];
      af = start;
      init = true;
      first = true;
    }
    s = s + af * (ep - s);
    let flipped = false;
    if (up) {
      if (s > l[i]) {
        flipped = true;
        up = false;
        s = Math.max(h[i], ep);
        ep = l[i];
        af = start;
      }
    } else if (s < h[i]) {
      flipped = true;
      up = true;
      s = Math.min(l[i], ep);
      ep = h[i];
      af = start;
    }
    if (!first && !flipped) {
      if (up) {
        if (h[i] > ep) {
          ep = h[i];
          af = Math.min(af + inc, maxAf);
        }
      } else if (l[i] < ep) {
        ep = l[i];
        af = Math.min(af + inc, maxAf);
      }
    }
    if (up) {
      s = Math.min(s, l[i - 1]);
      if (ok(i - 2)) s = Math.min(s, l[i - 2]);
    } else {
      s = Math.max(s, h[i - 1]);
      if (ok(i - 2)) s = Math.max(s, h[i - 2]);
    }
    sar[i] = s;
    dir[i] = up ? 1 : -1;
  }
  return { sar, dir };
}

const psar = defineIndicator({
  id: 'psar',
  name: 'Parabolic SAR',
  shortName: 'PSAR',
  group: 'Trend',
  overlay: true,
  description: 'Wilder stop-and-reverse dots: green below price in an up-trend, red above in a down-trend.',
  inputs: [
    floatInput('start', 'Start AF', 0.02, 0.001, 1, 0.001),
    floatInput('increment', 'Increment', 0.02, 0.001, 1, 0.001),
    floatInput('max', 'Max AF', 0.2, 0.01, 1, 0.01),
  ],
  run(c, v) {
    const start = num(v, 'start');
    const maxAf = Math.max(num(v, 'max'), start); // AF can never start above its cap
    const r = parabolicSar(c.h, c.l, c.c, start, num(v, 'increment'), maxAf);
    const colors: (string | null)[] = new Array(c.length);
    for (let i = 0; i < c.length; i++) colors[i] = r.dir[i] === 1 ? COLOR.green : r.dir[i] === -1 ? COLOR.red : null;
    return { plots: [{ id: 'sar', title: 'SAR', data: r.sar, color: COLOR.blue, style: 'circles', width: 2, colors }] };
  },
});

const maCross = defineIndicator({
  id: 'ma_cross',
  name: 'MA Cross',
  shortName: 'MA Cross',
  group: 'Trend',
  overlay: true,
  description: 'Fast and slow moving averages with arrows where the fast one crosses above (green) or below (red) the slow one.',
  inputs: [
    intInput('fast', 'Fast length', 9, 1, 500),
    intInput('slow', 'Slow length', 21, 1, 1000),
    selectInput('maType', 'MA type', 'EMA', ['EMA', 'SMA']),
    sourceInput('close'),
  ],
  run(c, v) {
    const x = src(c, v);
    const fn = v.maType === 'SMA' ? ta.sma : ta.ema;
    const fast = fn(x, num(v, 'fast'));
    const slow = fn(x, num(v, 'slow'));
    const upX = ta.crossover(fast, slow);
    const dnX = ta.crossunder(fast, slow);
    const shapes: MarkerShape[] = [];
    for (let i = 0; i < c.length; i++) {
      if (upX[i]) shapes.push({ kind: 'marker', t: c.t[i], shape: 'arrowUp', position: 'belowBar', color: COLOR.green });
      else if (dnX[i]) shapes.push({ kind: 'marker', t: c.t[i], shape: 'arrowDown', position: 'aboveBar', color: COLOR.red });
    }
    const plots: Plot[] = [
      linePlot('fast', `Fast ${num(v, 'fast')}`, fast, COLOR.blue),
      linePlot('slow', `Slow ${num(v, 'slow')}`, slow, COLOR.amber),
    ];
    return { plots, shapes };
  },
});

export const TREND_INDICATORS: IndicatorDef[] = [
  sma, ema, wma, hma, vwma, vwap, bbands, keltner, donchian, ichimoku, supertrend, psar, maCross,
];
