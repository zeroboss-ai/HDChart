// Helpers shared by the brokers' open-interest readers. Broker answers are read defensively: a field that is missing, not a number or
// negative is simply "not known" — a wrong open interest on a screen full of traders is worse than a blank.

import type { OiLeg } from '../../shared/protocol';

/** a finite number from a number or a numeric string ("1,23,400" is not accepted: brokers send plain digits), else undefined */
export function numberish(x: unknown): number | undefined {
  if (typeof x === 'number') return Number.isFinite(x) ? x : undefined;
  if (typeof x === 'string' && x.trim() !== '') {
    const n = Number(x);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** the first of these fields of `o` that holds a number */
export function firstNumber(o: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!o) return undefined;
  for (const k of keys) {
    const v = numberish(o[k]);
    if (v !== undefined) return v;
  }
  return undefined;
}

export interface LegInput {
  oi: number | undefined;
  prev?: number | undefined;
  ltp?: number | undefined;
  pc?: number | undefined;
  vol?: number | undefined;
}

/** An OiLeg from what a broker said, or undefined when there is no usable open interest (it must be a number ≥ 0). Other fields are kept only when sane. */
export function legOf(i: LegInput): OiLeg | undefined {
  if (i.oi === undefined || !Number.isFinite(i.oi) || i.oi < 0) return undefined;
  const leg: OiLeg = { oi: Math.round(i.oi) };
  if (i.prev !== undefined && Number.isFinite(i.prev) && i.prev >= 0) leg.prev = Math.round(i.prev);
  if (i.ltp !== undefined && Number.isFinite(i.ltp) && i.ltp > 0) leg.ltp = i.ltp;
  if (i.pc !== undefined && Number.isFinite(i.pc) && i.pc > 0) leg.pc = i.pc;
  if (i.vol !== undefined && Number.isFinite(i.vol) && i.vol >= 0) leg.vol = Math.round(i.vol);
  return leg;
}

export function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
