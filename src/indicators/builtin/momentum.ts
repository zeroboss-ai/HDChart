// Momentum oscillators (own pane).

import { ta } from '../ta';
import type { HLine, IndicatorDef } from '../types';
import { COLOR, defineIndicator, intInput, linePlot, num, rgba, sourceInput, src } from './util';

type S = Float64Array;

const hl = (value: number, color: string = COLOR.grey, style: HLine['style'] = 'dashed', title?: string): HLine => ({
  value,
  color,
  style,
  title,
});

const rsi = defineIndicator({
  id: 'rsi',
  name: 'Relative Strength Index',
  shortName: 'RSI',
  group: 'Momentum',
  overlay: false,
  description: "Wilder's RSI: 100 - 100/(1+RS) with RMA-smoothed average gains and losses. Overbought 70 / oversold 30.",
  inputs: [intInput('length', 'Length', 14, 1, 500), sourceInput('close')],
  run(c, v) {
    const len = num(v, 'length');
    return {
      plots: [linePlot('rsi', `RSI ${len}`, ta.rsi(src(c, v), len), COLOR.purple)],
      hlines: [hl(70, COLOR.red), hl(50, COLOR.grey, 'dotted'), hl(30, COLOR.green)],
    };
  },
});

const macd = defineIndicator({
  id: 'macd',
  name: 'MACD',
  shortName: 'MACD',
  group: 'Momentum',
  overlay: false,
  description: 'EMA(fast) - EMA(slow) with its signal EMA; histogram is coloured by sign and by whether it is growing.',
  inputs: [
    intInput('fast', 'Fast length', 12, 1, 500),
    intInput('slow', 'Slow length', 26, 1, 1000),
    intInput('signal', 'Signal length', 9, 1, 500),
    sourceInput('close'),
  ],
  run(c, v) {
    const m = ta.macd(src(c, v), num(v, 'fast'), num(v, 'slow'), num(v, 'signal'));
    const strongUp = COLOR.green;
    const weakUp = rgba(COLOR.green, 0.45);
    const strongDown = COLOR.red;
    const weakDown = rgba(COLOR.red, 0.45);
    const colors: (string | null)[] = new Array(c.length);
    for (let i = 0; i < c.length; i++) {
      const hv = m.hist[i];
      if (hv !== hv) {
        colors[i] = null;
        continue;
      }
      const prev = i > 0 ? m.hist[i - 1] : NaN;
      const growing = !(hv < prev); // no/NaN previous bar counts as growing
      colors[i] = hv >= 0 ? (growing ? strongUp : weakUp) : growing ? weakDown : strongDown;
    }
    return {
      plots: [
        { id: 'hist', title: 'Histogram', data: m.hist, color: COLOR.green, style: 'histogram', colors },
        linePlot('macd', 'MACD', m.macd, COLOR.blue),
        linePlot('signal', 'Signal', m.signal, COLOR.amber),
      ],
      hlines: [hl(0, COLOR.grey, 'dotted')],
    };
  },
});

const stoch = defineIndicator({
  id: 'stoch',
  name: 'Stochastic',
  shortName: 'Stoch',
  group: 'Momentum',
  overlay: false,
  description: 'Position of the close inside the last N bars range (0-100); %K optionally smoothed, %D = SMA of %K.',
  inputs: [
    intInput('kLength', '%K length', 14, 1, 500),
    intInput('kSmooth', '%K smoothing', 1, 1, 100),
    intInput('dLength', '%D smoothing', 3, 1, 100),
  ],
  run(c, v) {
    const s = ta.stoch(c.h, c.l, c.c, num(v, 'kLength'), num(v, 'kSmooth'), num(v, 'dLength'));
    return {
      plots: [linePlot('k', '%K', s.k, COLOR.blue), linePlot('d', '%D', s.d, COLOR.amber)],
      hlines: [hl(80, COLOR.red), hl(50, COLOR.grey, 'dotted'), hl(20, COLOR.green)],
    };
  },
});

const stochrsi = defineIndicator({
  id: 'stochrsi',
  name: 'Stochastic RSI',
  shortName: 'StochRSI',
  group: 'Momentum',
  overlay: false,
  description: 'Stochastic oscillator applied to the RSI instead of price (0-100).',
  inputs: [
    intInput('rsiLength', 'RSI length', 14, 1, 500),
    intInput('stochLength', 'Stochastic length', 14, 1, 500),
    intInput('kSmooth', '%K smoothing', 3, 1, 100),
    intInput('dSmooth', '%D smoothing', 3, 1, 100),
    sourceInput('close'),
  ],
  run(c, v) {
    const r = ta.rsi(src(c, v), num(v, 'rsiLength'));
    const s = ta.stoch(r, r, r, num(v, 'stochLength'), num(v, 'kSmooth'), num(v, 'dSmooth'));
    return {
      plots: [linePlot('k', '%K', s.k, COLOR.blue), linePlot('d', '%D', s.d, COLOR.amber)],
      hlines: [hl(80, COLOR.red), hl(50, COLOR.grey, 'dotted'), hl(20, COLOR.green)],
    };
  },
});

const cci = defineIndicator({
  id: 'cci',
  name: 'Commodity Channel Index',
  shortName: 'CCI',
  group: 'Momentum',
  overlay: false,
  description: '(price - SMA) / (0.015 x mean absolute deviation). Readings beyond +/-100 are considered strong.',
  inputs: [intInput('length', 'Length', 20, 1, 500), sourceInput('hlc3')],
  run(c, v) {
    const len = num(v, 'length');
    return {
      plots: [linePlot('cci', `CCI ${len}`, ta.cci(src(c, v), len), COLOR.teal)],
      hlines: [hl(100, COLOR.red), hl(0, COLOR.grey, 'dotted'), hl(-100, COLOR.green)],
    };
  },
});

const williamsR = defineIndicator({
  id: 'williams_r',
  name: 'Williams %R',
  shortName: '%R',
  group: 'Momentum',
  overlay: false,
  description: 'Close relative to the highest high of the last N bars, scaled -100 (lowest) to 0 (highest).',
  inputs: [intInput('length', 'Length', 14, 1, 500)],
  run(c, v) {
    const len = num(v, 'length');
    const hh = ta.highest(c.h, len);
    const ll = ta.lowest(c.l, len);
    const out = new Float64Array(c.length).fill(NaN);
    for (let i = 0; i < c.length; i++) {
      const range = hh[i] - ll[i];
      if (range > 0) out[i] = (100 * (c.c[i] - hh[i])) / range;
    }
    return {
      plots: [linePlot('wr', `%R ${len}`, out, COLOR.sky)],
      hlines: [hl(-20, COLOR.red), hl(-50, COLOR.grey, 'dotted'), hl(-80, COLOR.green)],
    };
  },
});

const roc = defineIndicator({
  id: 'roc',
  name: 'Rate of Change',
  shortName: 'ROC',
  group: 'Momentum',
  overlay: false,
  description: 'Percentage change of the price over the last N bars.',
  inputs: [intInput('length', 'Length', 9, 1, 500), sourceInput('close')],
  run(c, v) {
    const len = num(v, 'length');
    const x = src(c, v);
    const out = new Float64Array(c.length).fill(NaN);
    for (let i = len; i < c.length; i++) {
      const p = x[i - len];
      if (p !== 0) out[i] = (100 * (x[i] - p)) / p; // NaN inputs propagate; a zero base is undefined
    }
    return { plots: [linePlot('roc', `ROC ${len}`, out, COLOR.blue)], hlines: [hl(0, COLOR.grey, 'dotted')] };
  },
});

const mfi = defineIndicator({
  id: 'mfi',
  name: 'Money Flow Index',
  shortName: 'MFI',
  group: 'Momentum',
  overlay: false,
  description: 'Volume-weighted RSI on (H+L+C)/3. Overbought 80 / oversold 20. Needs volume data.',
  inputs: [intInput('length', 'Length', 14, 1, 500)],
  run(c, v) {
    const len = num(v, 'length');
    return {
      plots: [linePlot('mfi', `MFI ${len}`, ta.mfi(c.h, c.l, c.c, c.v, len), COLOR.teal)],
      hlines: [hl(80, COLOR.red), hl(50, COLOR.grey, 'dotted'), hl(20, COLOR.green)],
    };
  },
});

const adx = defineIndicator({
  id: 'adx',
  name: 'Average Directional Index',
  shortName: 'ADX',
  group: 'Momentum',
  overlay: false,
  description: 'Trend strength (ADX) with the +DI / -DI directional lines. ADX above ~25 suggests a trending market.',
  inputs: [intInput('length', 'Length', 14, 1, 200)],
  run(c, v) {
    const a = ta.adx(c.h, c.l, c.c, num(v, 'length'));
    return {
      plots: [
        linePlot('adx', 'ADX', a.adx, COLOR.blue, 2),
        linePlot('plusDI', '+DI', a.plusDI, COLOR.green, 1),
        linePlot('minusDI', '-DI', a.minusDI, COLOR.red, 1),
      ],
      hlines: [hl(25, COLOR.grey, 'dotted')],
    };
  },
});

const awesome = defineIndicator({
  id: 'awesome',
  name: 'Awesome Oscillator',
  shortName: 'AO',
  group: 'Momentum',
  overlay: false,
  description: 'SMA(5) - SMA(34) of the bar midpoint (H+L)/2; green bars while rising, red while falling.',
  inputs: [intInput('fast', 'Fast length', 5, 1, 200), intInput('slow', 'Slow length', 34, 1, 500)],
  run(c, v) {
    const mid = ta.source(c, 'hl2');
    const f = ta.sma(mid, num(v, 'fast'));
    const s = ta.sma(mid, num(v, 'slow'));
    const ao = new Float64Array(c.length);
    const colors: (string | null)[] = new Array(c.length);
    for (let i = 0; i < c.length; i++) {
      ao[i] = f[i] - s[i];
      if (ao[i] !== ao[i]) colors[i] = null;
      else colors[i] = !(ao[i] < (i > 0 ? ao[i - 1] : NaN)) ? COLOR.green : COLOR.red;
    }
    return {
      plots: [{ id: 'ao', title: 'AO', data: ao, color: COLOR.green, style: 'histogram', colors }],
      hlines: [hl(0, COLOR.grey, 'dotted')],
    };
  },
});

/**
 * Aroon Up/Down over a window of len+1 bars: 100*(len - barsSinceExtreme)/len. When the extreme price occurs more
 * than once in the window the MOST RECENT occurrence counts (as in TA-Lib).
 * UNVERIFIED: TradingView's tie-break for repeated extremes was not checked.
 */
export function aroon(h: S, l: S, len: number): { up: S; down: S } {
  const n = h.length;
  const up = new Float64Array(n).fill(NaN);
  const down = new Float64Array(n).fill(NaN);
  for (let i = len; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    let hiIdx = -1;
    let loIdx = -1;
    let bad = false;
    for (let j = i - len; j <= i; j++) {
      const a = h[j];
      const b = l[j];
      if (a !== a || b !== b) {
        bad = true;
        break;
      }
      if (a >= hi) {
        hi = a;
        hiIdx = j;
      }
      if (b <= lo) {
        lo = b;
        loIdx = j;
      }
    }
    if (bad) continue;
    up[i] = (100 * (len - (i - hiIdx))) / len;
    down[i] = (100 * (len - (i - loIdx))) / len;
  }
  return { up, down };
}

const aroonDef = defineIndicator({
  id: 'aroon',
  name: 'Aroon',
  shortName: 'Aroon',
  group: 'Momentum',
  overlay: false,
  description: 'How recently the highest high (Up) and lowest low (Down) of the last N+1 bars occurred, 0-100.',
  inputs: [intInput('length', 'Length', 14, 1, 500)],
  run(c, v) {
    const a = aroon(c.h, c.l, num(v, 'length'));
    return {
      plots: [linePlot('up', 'Aroon Up', a.up, COLOR.green), linePlot('down', 'Aroon Down', a.down, COLOR.red)],
      hlines: [hl(70, COLOR.grey, 'dotted'), hl(30, COLOR.grey, 'dotted')],
    };
  },
});

export const MOMENTUM_INDICATORS: IndicatorDef[] = [
  rsi, macd, stoch, stochrsi, cci, williamsR, roc, mfi, adx, awesome, aroonDef,
];
