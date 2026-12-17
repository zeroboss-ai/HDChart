// Volatility indicators (own pane).

import { ta } from '../ta';
import type { IndicatorDef } from '../types';
import { COLOR, defineIndicator, floatInput, intInput, linePlot, num, sourceInput, src } from './util';

const atr = defineIndicator({
  id: 'atr',
  name: 'Average True Range',
  shortName: 'ATR',
  group: 'Volatility',
  overlay: false,
  description: "Wilder's ATR: RMA of the true range, in price units.",
  inputs: [intInput('length', 'Length', 14, 1, 500)],
  run(c, v) {
    const len = num(v, 'length');
    return { plots: [linePlot('atr', `ATR ${len}`, ta.atr(c.h, c.l, c.c, len), COLOR.amber)] };
  },
});

const bbWidth = defineIndicator({
  id: 'bb_width',
  name: 'Bollinger Band Width',
  shortName: 'BBW',
  group: 'Volatility',
  overlay: false,
  description: '(Upper band - lower band) / basis. Low readings mark a squeeze.',
  inputs: [intInput('length', 'Length', 20, 1, 500), floatInput('mult', 'StdDev multiplier', 2, 0.1, 10), sourceInput('close')],
  run(c, v) {
    const b = ta.bb(src(c, v), num(v, 'length'), num(v, 'mult'));
    const out = new Float64Array(c.length).fill(NaN);
    for (let i = 0; i < c.length; i++) {
      if (b.basis[i] !== 0) out[i] = (b.upper[i] - b.lower[i]) / b.basis[i];
    }
    return { plots: [linePlot('bbw', 'BB Width', out, COLOR.blue)] };
  },
});

const stdev = defineIndicator({
  id: 'stdev',
  name: 'Standard Deviation',
  shortName: 'StdDev',
  group: 'Volatility',
  overlay: false,
  description: 'Population standard deviation of the price over the last N bars.',
  inputs: [intInput('length', 'Length', 20, 1, 500), sourceInput('close')],
  run(c, v) {
    const len = num(v, 'length');
    return { plots: [linePlot('stdev', `StdDev ${len}`, ta.stdev(src(c, v), len), COLOR.purple)] };
  },
});

export const VOLATILITY_INDICATORS: IndicatorDef[] = [atr, bbWidth, stdev];
