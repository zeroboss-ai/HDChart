// Open interest of one option chain: pick the strikes around the money that the broker's request limits allow, ask the broker once
// (concurrent visitors share the answer, and it is kept a few seconds), and shape the answer for the browser.
// Open interest moves slowly and every broker rations its REST calls, so this is a snapshot the screen refreshes now and then —
// not a stream.

import type { BrokerId, FnoChain, FnoOi, OiLeg, OiRow } from '../shared/protocol';
import type { InstrumentRecord } from './angel/instruments';
import type { OiSource, SymbolMaster } from './brokers/types';
import { TtlLru } from './util/lru';
import { istDay } from './util/time';

/** the broker answered, but with no open interest for any of the contracts asked */
export class OiEmptyError extends Error {}

export interface OiAsk {
  broker: BrokerId;
  source: OiSource;
  master: SymbolMaster;
  chain: FnoChain;
  /** the underlying's price: the window of strikes is centred on the strike nearest it (default: the middle strike) */
  centre?: number;
  /** most strikes each side of the money the screen wants (the broker's limits may allow fewer) */
  strikes: number;
}

/** index of the row nearest `price`, the middle row without a usable price, -1 without rows */
export function centreRow(rows: readonly { strike: number }[], price: number | undefined): number {
  if (rows.length === 0) return -1;
  if (price === undefined || !Number.isFinite(price) || price <= 0) return Math.floor(rows.length / 2);
  let best = 0;
  let d = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const x = Math.abs(rows[i].strike - price);
    if (x < d) {
      d = x;
      best = i;
    }
  }
  return best;
}

/**
 * The rows to read: up to `strikes` each side of the centre, fewer when `maxContracts` (the future plus a call and a put per strike) cannot hold them.
 * Returns the inclusive index range.
 */
export function strikeWindow(rowCount: number, centre: number, strikes: number, maxContracts: number, hasFut: boolean): { from: number; to: number } {
  if (rowCount <= 0 || centre < 0) return { from: 0, to: -1 };
  const rowsThatFit = Math.max(1, Math.floor((maxContracts - (hasFut ? 1 : 0)) / 2));
  const n = Math.max(0, Math.min(Math.floor(strikes), Math.floor((rowsThatFit - 1) / 2)));
  return { from: Math.max(0, centre - n), to: Math.min(rowCount - 1, centre + n) };
}

export class OiService {
  private readonly cache: TtlLru<FnoOi>;
  private readonly flight = new Map<string, Promise<FnoOi>>();
  /** per-IST-day first-seen OI per contract for brokers (like Kotak Neo) whose quote API omits previous-close OI */
  private readonly baselines = new Map<string, { day: number; at: number; oi: Map<string, number> }>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.cache = new TtlLru<FnoOi>(200, now);
  }

  private baselineFor(key: string, nowMs: number): { day: number; at: number; oi: Map<string, number> } {
    const day = istDay(Math.floor(nowMs / 1000));
    const cur = this.baselines.get(key);
    if (cur && cur.day === day) return cur;
    if (!cur && this.baselines.size >= 200) {
      const oldest = this.baselines.keys().next().value;
      if (oldest !== undefined) this.baselines.delete(oldest);
    }
    const fresh = { day, at: nowMs, oi: new Map<string, number>() };
    this.baselines.set(key, fresh);
    return fresh;
  }

  async get(ask: OiAsk): Promise<FnoOi> {
    const rows = ask.chain.rows;
    const mid = centreRow(rows, ask.centre);
    const win = strikeWindow(rows.length, mid, ask.strikes, ask.source.maxContracts, !!ask.chain.fut);
    if (win.to < win.from) throw new OiEmptyError('This expiry lists no strikes.');
    const key = `${ask.broker}|${ask.chain.underlying}|${ask.chain.expiry}|${rows[win.from].strike}|${rows[win.to].strike}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const pending = this.flight.get(key);
    if (pending) return pending;
    const p = this.load(ask, key, mid, win).finally(() => this.flight.delete(key));
    this.flight.set(key, p);
    return p;
  }

  private async load(ask: OiAsk, key: string, mid: number, win: { from: number; to: number }): Promise<FnoOi> {
    const { chain, master } = ask;
    const rows = chain.rows;
    // nearest the money first: when a broker's answer is cut short, the far strikes are the ones that go missing
    const order: number[] = [];
    for (let i = win.from; i <= win.to; i++) order.push(i);
    order.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
    const recs: InstrumentRecord[] = [];
    const add = (id: string | undefined): void => {
      const r = id ? master.resolve(id) : undefined;
      if (r) recs.push(r);
    };
    add(chain.fut?.id);
    for (const i of order) {
      add(rows[i].ce?.id);
      add(rows[i].pe?.id);
    }
    const spot = chain.spot ? master.resolve(chain.spot) : undefined;
    const got = await ask.source.read({ underlying: chain.underlying, expiry: chain.expiry, ...(spot ? { spot } : {}), recs });
    if (got.size === 0) throw new OiEmptyError('The broker answered, but sent no open interest for these contracts.');

    const nowMs = this.now();
    const out: OiRow[] = [];
    let brokerPrev = false;
    let totalLegs = 0;
    let prevLegs = 0;
    const take = (id: string | undefined): OiLeg | undefined => {
      if (!id) return undefined;
      const leg = got.get(id);
      if (!leg) return undefined;
      totalLegs++;
      if (leg.prev !== undefined) {
        brokerPrev = true;
        prevLegs++;
      }
      return leg;
    };
    const fut = take(chain.fut?.id);
    for (let i = win.from; i <= win.to; i++) {
      const ce = take(rows[i].ce?.id);
      const pe = take(rows[i].pe?.id);
      if (ce || pe) out.push({ strike: rows[i].strike, ...(ce ? { ce } : {}), ...(pe ? { pe } : {}) });
    }
    // Angel One has a dedicated `getOIData` endpoint for real full-day previous-close OI, so keep waiting for it honestly.
    // Brokers without a separate previous-close OI call (like Kotak Neo's quotes API) fall back to an intraday hub baseline
    // so the OI Change chart keeps showing live changes instead of staying blank forever.
    let sessionPrev = false;
    const baseKey = `${ask.broker}|${chain.underlying}|${chain.expiry}`;
    const base = !brokerPrev && ask.broker !== 'angel' ? this.baselineFor(baseKey, nowMs) : undefined;
    if (base) {
      for (const r of out) {
        if (r.ce) {
          const seen = base.oi.get(`ce:${r.strike}`);
          if (seen !== undefined) {
            r.ce = { ...r.ce, prev: seen };
            sessionPrev = true;
            prevLegs++;
          } else {
            base.oi.set(`ce:${r.strike}`, r.ce.oi);
          }
        }
        if (r.pe) {
          const seen = base.oi.get(`pe:${r.strike}`);
          if (seen !== undefined) {
            r.pe = { ...r.pe, prev: seen };
            sessionPrev = true;
            prevLegs++;
          } else {
            base.oi.set(`pe:${r.strike}`, r.pe.oi);
          }
        }
      }
    }
    const hasPrev = brokerPrev || sessionPrev;
    const prevPartial = hasPrev && totalLegs > 0 && prevLegs < totalLegs;
    const prevSource: 'broker' | 'session' | undefined = brokerPrev ? 'broker' : sessionPrev ? 'session' : undefined;
    const res: FnoOi = {
      underlying: chain.underlying,
      expiry: chain.expiry,
      broker: ask.broker,
      at: nowMs,
      ...(fut ? { fut } : {}),
      rows: out,
      ...(win.from > 0 || win.to < rows.length - 1 ? { partial: true } : {}),
      hasPrev,
      ...(prevSource ? { prevSource } : {}),
      ...(prevPartial ? { prevPartial: true } : {}),
      ...(prevSource === 'session' && base ? { baselineAt: base.at } : {}),
    };
    // While Angel's full-day previous-close OI is still warming up (missing or partial), keep cache short (3s) so all strikes fill in fast.
    const angelWarming = ask.broker === 'angel' && (!brokerPrev || prevPartial);
    this.cache.set(key, res, angelWarming ? Math.min(this.ttlMs, 3_000) : this.ttlMs);
    return res;
  }
}
