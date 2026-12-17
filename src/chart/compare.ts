// Compare-symbol maths (pure, no chart or DOM): put a second symbol on the main chart as a line.
//
// Two problems have to be solved honestly:
//  1. The two symbols do not trade on the same clock (NSE daily bars start at a different time than crypto's, an
//     hourly NSE bar starts at :15). We match each compare bar to the main bar NEAREST in time, but only within
//     half a bar — anything further away is a different bar and is left out rather than guessed.
//  2. lightweight-charts' Percentage scale uses ONE base for every series on the scale (the first visible close of
//     the earliest series). Left alone, a second symbol with another price level would be drawn at the wrong
//     percentage. So the compare line is rescaled to the main symbol's price level at the first visible bar, which
//     makes the shared scale read "% change since the left edge" for BOTH lines.

import type { Candle } from '../types';

/**
 * For every main bar, the close of the compare symbol's bar that falls on it, or null when it has none.
 * `mainTimes` and `cmp` must be ascending (the data hub guarantees it). When two compare bars land on one main bar
 * the later one wins (it is the more recent close). Compare bars after the last main bar's own period are dropped,
 * so a bar-replay never shows prices from the future.
 */
export function alignCompare(mainTimes: ArrayLike<number>, cmp: ArrayLike<Pick<Candle, 't' | 'c'>>, intervalSec: number): (number | null)[] {
  const n = mainTimes.length;
  const out: (number | null)[] = new Array(n).fill(null);
  if (n === 0 || cmp.length === 0 || !(intervalSec > 0)) return out;
  const half = intervalSec / 2;
  const limit = mainTimes[n - 1] + intervalSec;
  let j = 0;
  for (let k = 0; k < cmp.length; k++) {
    const ct = cmp[k].t;
    if (ct >= limit) break;
    while (j + 1 < n && Math.abs(mainTimes[j + 1] - ct) < Math.abs(mainTimes[j] - ct)) j++;
    if (Math.abs(mainTimes[j] - ct) <= half && Number.isFinite(cmp[k].c)) out[j] = cmp[k].c;
  }
  return out;
}

export interface Rebased {
  /** compare closes expressed in the main symbol's price units (null where the compare symbol has no bar) */
  values: (number | null)[];
  /** the multiplier applied, or null when no line can be drawn */
  factor: number | null;
  /** index of the compare bar used as the base (first one at or after the first visible bar) */
  baseIndex: number;
}

/**
 * Rescale so that the compare line starts exactly where the main series starts at the first visible bar.
 * `mainBase` is the main series' value at `firstVisible` (what the chart's Percentage scale uses as 0 %).
 * If the compare symbol has no bar from there on, the first one it has is used instead.
 */
export function rebaseCompare(closes: (number | null)[], firstVisible: number, mainBase: number | null | undefined): Rebased {
  const none: Rebased = { values: closes.map(() => null), factor: null, baseIndex: -1 };
  if (!(typeof mainBase === 'number' && mainBase > 0 && Number.isFinite(mainBase))) return none;
  let b = -1;
  for (let i = Math.max(0, firstVisible); i < closes.length; i++) {
    if (closes[i] !== null) {
      b = i;
      break;
    }
  }
  if (b < 0) b = closes.findIndex((v) => v !== null);
  if (b < 0) return none;
  const base = closes[b] as number;
  if (!(base > 0)) return none;
  const factor = mainBase / base;
  return { values: closes.map((v) => (v === null ? null : v * factor)), factor, baseIndex: b };
}

/** % change of the last compare bar versus the base bar, or null */
export function compareChangePct(closes: (number | null)[], baseIndex: number): number | null {
  if (baseIndex < 0) return null;
  const base = closes[baseIndex];
  let last: number | null = null;
  for (let i = closes.length - 1; i >= 0; i--) {
    if (closes[i] !== null) {
      last = closes[i];
      break;
    }
  }
  if (base === null || last === null || !(base > 0)) return null;
  return (last / base - 1) * 100;
}
