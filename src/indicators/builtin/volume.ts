// Volume indicators (own pane).

import { ta } from '../ta';
import type { IndicatorDef, Plot } from '../types';
import { COLOR, defineIndicator, intInput, linePlot, num, rgba } from './util';

const volume = defineIndicator({
  id: 'volume',
  name: 'Volume',
  shortName: 'Vol',
  group: 'Volume',
  overlay: false,
  description: 'Traded volume per bar, green when the bar closed at/above its open and red otherwise, with a moving average.',
  inputs: [intInput('maLength', 'MA length (0 = off)', 20, 0, 500)],
  run(c, v) {
    const up = rgba(COLOR.green, 0.6);
    const down = rgba(COLOR.red, 0.6);
    const data = Float64Array.from(c.v.subarray(0, c.length));
    const colors: (string | null)[] = new Array(c.length);
    for (let i = 0; i < c.length; i++) {
      if (data[i] !== data[i]) colors[i] = null;
      else if (c.c[i] >= c.o[i]) colors[i] = up;
      else if (c.c[i] < c.o[i]) colors[i] = down;
      else colors[i] = null; // NaN open/close: neutral
    }
    const plots: Plot[] = [{ id: 'volume', title: 'Volume', data, color: up, style: 'histogram', colors }];
    const maLen = num(v, 'maLength');
    if (maLen >= 1) plots.push(linePlot('ma', `Vol MA ${maLen}`, ta.sma(data, maLen), COLOR.amber, 1));
    return { plots };
  },
});

const obv = defineIndicator({
  id: 'obv',
  name: 'On Balance Volume',
  shortName: 'OBV',
  group: 'Volume',
  overlay: false,
  description: 'Running total of volume, added on up-closes and subtracted on down-closes.',
  inputs: [],
  run(c) {
    return { plots: [linePlot('obv', 'OBV', ta.obv(c.c, c.v), COLOR.blue)] };
  },
});

const cmf = defineIndicator({
  id: 'cmf',
  name: 'Chaikin Money Flow',
  shortName: 'CMF',
  group: 'Volume',
  overlay: false,
  description: 'Sum of money-flow volume over N bars / sum of volume; above 0 means buying pressure.',
  inputs: [intInput('length', 'Length', 20, 1, 500)],
  run(c, v) {
    const len = num(v, 'length');
    const mfv = new Float64Array(c.length);
    for (let i = 0; i < c.length; i++) {
      const range = c.h[i] - c.l[i];
      // a zero-range bar carries no information about where it closed: contributes 0 (TradingView convention)
      if (range === 0) mfv[i] = c.v[i] === c.v[i] ? 0 : NaN;
      else mfv[i] = ((2 * c.c[i] - c.l[i] - c.h[i]) / range) * c.v[i];
    }
    const flow = ta.sum(mfv, len);
    const den = ta.sum(c.v, len);
    const out = new Float64Array(c.length).fill(NaN);
    for (let i = 0; i < c.length; i++) if (den[i] > 0) out[i] = flow[i] / den[i];
    return { plots: [linePlot('cmf', `CMF ${len}`, out, COLOR.green)], hlines: [{ value: 0, color: COLOR.grey, style: 'dotted' }] };
  },
});

export const VOLUME_INDICATORS: IndicatorDef[] = [volume, obv, cmf];
