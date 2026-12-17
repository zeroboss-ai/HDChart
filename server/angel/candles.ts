// CandleService: chunking over a broker's per-call day limits, rate limiting, retries with backoff, merge/dedupe, hub-side
// aggregation (2h/4h/1w) and a chunk cache. Output is always ascending, de-duplicated and exact: a failed chunk yields
// `partial: true` instead of a guess.
//
// Speed (the part that decides how long a chart takes to appear):
//   * Chunks sit on a FIXED grid (multiples of the per-call span since 1970), not counted back from "now". Two requests a second apart
//     therefore ask for the SAME old chunks, so a chunk that is entirely in the past is answered from the cache (hours) and only the
//     newest chunk (seconds) goes to the broker again. 1h and 4h charts share their 1h chunks, 1d and 1w their daily ones.
//   * Several chunks are fetched at the same time (`candleConcurrency`, newest first). The broker's own pacing (`backend.pace()`) still
//     decides how fast calls actually go out, so the rate limits are kept.
//   * Chunks nobody is waiting for any more are not fetched twice: simultaneous requests share one call.

import type { CandleRow, CandlesResponse } from '../../shared/protocol';
import type { HubConfig } from '../config';
import { type TokenBucket, backoffMs, sleep } from '../util/bucket';
import { TtlLru } from '../util/lru';
import type { Logger } from '../util/log';
import { DAY_SEC } from '../util/time';
import { aggregateIntraday, aggregateWeekly, clipRange, dayStartOf, mergeCandles, weekStart, type Align } from './aggregate';
import type { InstrumentRecord } from './instruments';
import type { ClientInterval } from './limits';
import { planFor } from '../brokers/plan';
import type { CandleBackend } from '../brokers/types';
import { AngelError, type AngelRest, type AngelTokens } from './rest';

export interface TokenSource {
  /** per-account pacing for REST calls (Angel enforces its rate limits per account) */
  readonly bucket: TokenBucket;
  get(): Promise<AngelTokens>;
  /** the broker rejected the tokens: refresh them (once) */
  invalidate(reason: string): void;
}

/** Angel One as a candle backend: the shared account tokens + Angel's REST client + the (unverified) per-interval day limits. */
export class AngelCandleBackend implements CandleBackend {
  readonly key = 'angel';
  readonly native = ['1m', '3m', '5m', '15m', '30m', '1h', '1d'] as const;
  constructor(
    private readonly cfg: HubConfig,
    private readonly rest: AngelRest,
    private readonly tokens: TokenSource,
  ) {}
  maxDays(base: string): number {
    return this.cfg.maxDays[base] ?? 30;
  }
  pace(): Promise<void> {
    return this.tokens.bucket.take();
  }
  async fetch(rec: InstrumentRecord, base: string, from: number, to: number): Promise<{ rows: CandleRow[]; dropped: number }> {
    const t = await this.tokens.get();
    return this.rest.candles(t, rec, base, from, to);
  }
  authFailed(reason: string): void {
    this.tokens.invalidate(reason);
  }
}

/** a chunk that ended more than this long ago is final (the free feed runs ~15 min behind, a broker can lag too, so "just ended" is not yet final) */
const FINAL_AFTER_SEC = DAY_SEC;
const LIVE_CHUNK_TTL_MS = 5_000;

export class CandleService {
  private readonly chunks: TtlLru<CandleRow[]>;
  private readonly inflight = new Map<string, Promise<CandleRow[] | null>>();
  /** chunk requests that went to a broker (not to the cache), for tests and /health-style counters */
  fetched = 0;
  cacheHits = 0;

  constructor(
    private readonly cfg: HubConfig,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {
    this.chunks = new TtlLru<CandleRow[]>(400, now);
  }

  async get(backend: CandleBackend, rec: InstrumentRecord, interval: ClientInterval, from: number, to: number): Promise<CandlesResponse> {
    const nowSec = Math.floor(this.now() / 1000);
    to = Math.min(to, nowSec);
    if (!(from < to)) return { sym: rec.id, interval, candles: [] };
    const plan = planFor(backend.native, interval);
    // aggregation needs whole source buckets: widen the fetch window to the enclosing day / week
    const al = backend.alignment?.(rec);
    const align: Align = al === 'utc' ? true : typeof al === 'object' ? al : false;
    let f = from;
    if (plan.aggregate?.kind === 'intraday') f = dayStartOf(from, align);
    else if (plan.aggregate?.kind === 'weekly') f = weekStart(from, align);
    const { rows, partial } = await this.fetchNative(backend, rec, plan.base, f, to);
    let out: CandleRow[] = rows;
    if (plan.aggregate?.kind === 'intraday') out = aggregateIntraday(rows, plan.aggregate.bucketSec, align);
    else if (plan.aggregate?.kind === 'weekly') out = aggregateWeekly(rows, align);
    out = clipRange(out, from, to);
    return { sym: rec.id, interval, candles: out, ...(partial ? { partial: true } : {}) };
  }

  /** the native bars of [from, to]: the grid chunks it touches, newest first, a few at a time; cached chunks cost nothing */
  private async fetchNative(backend: CandleBackend, rec: InstrumentRecord, base: string, from: number, to: number): Promise<{ rows: CandleRow[]; partial: boolean }> {
    const maxDays = backend.maxDays(base);
    const span = Math.max(DAY_SEC, maxDays * DAY_SEC - DAY_SEC); // one day of safety margin below the (unverified) limit
    const nowSec = Math.floor(this.now() / 1000);
    const cells: { a: number; end: number }[] = [];
    for (let k = Math.floor((to - 1) / span); k >= Math.floor(from / span); k--) cells.push({ a: k * span, end: (k + 1) * span }); // newest first
    const tm = this.cfg.timing;
    const t0 = this.now();
    const parts: (CandleRow[] | undefined)[] = new Array(cells.length);
    let partial = false;
    let next = 0;
    let fails = 0;
    let stop = false;
    const worker = async (): Promise<void> => {
      while (!stop) {
        const i = next++;
        if (i >= cells.length) return;
        if (i >= tm.maxCandleChunks || this.now() - t0 > tm.candleBudgetMs) {
          partial = true;
          stop = true;
          return;
        }
        const c = cells[i];
        const rows = await this.chunk(backend, rec, base, c.a, c.end, nowSec);
        if (rows === null) {
          partial = true;
          if (++fails >= 2) stop = true; // the broker is not answering: stop instead of burning the rate budget
        } else {
          fails = 0;
          parts[i] = rows;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(tm.candleConcurrency, cells.length)) }, () => worker()));
    if (parts.some((p) => p === undefined)) partial = true; // a chunk that failed, or one never started because we stopped
    return { rows: mergeCandles(parts.filter((p): p is CandleRow[] => p !== undefined)), partial };
  }

  /** one grid chunk [a, end]: from the cache, from a call already under way, or from the broker (and then cached unless it failed) */
  private chunk(backend: CandleBackend, rec: InstrumentRecord, base: string, a: number, end: number, nowSec: number): Promise<CandleRow[] | null> {
    const key = `${backend.key}|${rec.id}|${base}|${a}|${end}`;
    const hit = this.chunks.get(key);
    if (hit) {
      this.cacheHits++;
      return Promise.resolve(hit);
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const run = (async () => {
      this.fetched++;
      const rows = await this.fetchChunk(backend, rec, base, a, Math.min(end, nowSec));
      if (rows !== null) {
        // a chunk that ended long ago will not change; the newest one is only kept for a few seconds (enough for a second tab / visitor, short
        // enough that the reconcile after a bar closes still sees the closed bar)
        const final = end <= nowSec - FINAL_AFTER_SEC;
        this.chunks.set(key, rows, final ? this.cfg.timing.candleHistTtlMs : Math.min(this.cfg.timing.candleLiveTtlMs, LIVE_CHUNK_TTL_MS));
      }
      return rows;
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, run);
    return run;
  }

  private async fetchChunk(backend: CandleBackend, rec: InstrumentRecord, base: string, a: number, b: number): Promise<CandleRow[] | null> {
    const tm = this.cfg.timing;
    let authRetried = false;
    for (let attempt = 0; attempt <= tm.candleRetries; attempt++) {
      try {
        await backend.pace();
        const { rows, dropped } = await backend.fetch(rec, base, a, b);
        if (dropped > 0) this.log.warn('dropped malformed candle rows', { sym: rec.id, dropped });
        return rows;
      } catch (e) {
        const err = e instanceof AngelError ? e : new AngelError(String(e), 'network');
        if (err.kind === 'auth' && !authRetried) {
          authRetried = true;
          backend.authFailed('candles auth failure');
          await sleep(200);
          continue;
        }
        if (err.retryable && attempt < tm.candleRetries) {
          await sleep(backoffMs(attempt, tm.candleRetryBaseMs, 15_000));
          continue;
        }
        this.log.warn('candle chunk failed', { sym: rec.id, kind: err.kind, code: err.errorCode });
        return null;
      }
    }
    return null;
  }
}
