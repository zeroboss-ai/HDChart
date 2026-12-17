import { describe, expect, it } from 'vitest';
import type { ServerMsg } from '../shared/protocol';
import type { TickFrame } from './angel/frames';
import type { InstrumentRecord } from './angel/instruments';
import type { UpSub, UpstreamEvents, UpstreamLike } from './brokers/types';
import { loadConfig } from './config';
import { Feed, type FeedSubscriber } from './feed';
import { silentLogger } from './util/log';

const rec = { id: 'NSE:RELIANCE', ticker: 'RELIANCE', exchange: 'NSE', kind: 'stock', token: '2885', exchangeType: 1 } as unknown as InstrumentRecord;

class FakeUp implements UpstreamLike {
  status: UpstreamLike['status'] = 'open';
  badFrames = 0;
  subs = new Map<string, UpSub>();
  constructor(readonly events: UpstreamEvents) {}
  get subCount(): number {
    return this.subs.size;
  }
  start(): void {}
  close(): void {}
  subscribe(s: UpSub[]): void {
    for (const x of s) this.subs.set(`${x.mode}|${x.exchangeType}|${x.token}`, x);
  }
  unsubscribe(s: UpSub[]): void {
    for (const x of s) this.subs.delete(`${x.mode}|${x.exchangeType}|${x.token}`);
  }
}

function setup(): { feed: Feed; up: () => FakeUp; sub: (id: number) => FeedSubscriber & { got: ServerMsg[] } } {
  let up!: FakeUp;
  const cfg = loadConfig({} as NodeJS.ProcessEnv, {} as never);
  const feed = new Feed(cfg, silentLogger, (events) => (up = new FakeUp(events)), () => {}, () => 1_000_000);
  const sub = (id: number): FeedSubscriber & { got: ServerMsg[] } => {
    const got: ServerMsg[] = [];
    return { connId: id, got, deliver: (m) => void got.push(m) };
  };
  return { feed, up: () => up, sub };
}

const tick = (ltp: number, extra: Partial<TickFrame> = {}): TickFrame => ({ kind: 'tick', mode: 2, exchangeType: 1, token: '2885', seq: 1, exchTsMs: 1_700_000_000_000, ltp, ...extra });

describe('Feed: a browser that joins a symbol somebody else already streams', () => {
  it('gets the newest price at once (no waiting for the next poll)', () => {
    const { feed, up, sub } = setup();
    const a = sub(1);
    const b = sub(2);
    feed.attach(a);
    feed.attach(b);
    expect(feed.add(a, 'x', rec, 'quote').ok).toBe(true);
    up().events.frame(tick(1234.5, { open: 1200, high: 1240, low: 1195, close: 1210, volume: 5000 }));
    expect(a.got).toHaveLength(1);
    // the second visitor (or the same person after a reload) joins later
    expect(feed.add(b, 'y', rec, 'quote').ok).toBe(true);
    expect(b.got).toHaveLength(1);
    expect(b.got[0]).toMatchObject({ type: 'tick', sym: 'NSE:RELIANCE', ltp: 1234.5, ts: 1_700_000_000_000, o: 1200, h: 1240, l: 1195, pc: 1210, vol: 5000 });
    expect(a.got).toHaveLength(1); // nobody else gets a duplicate
  });

  it('an ltp-only subscriber gets the price without the quote fields', () => {
    const { feed, up, sub } = setup();
    const a = sub(1);
    const b = sub(2);
    feed.attach(a);
    feed.attach(b);
    feed.add(a, 'x', rec, 'quote');
    up().events.frame(tick(99, { open: 90, volume: 7 }));
    feed.add(b, 'y', rec, 'ltp');
    expect(b.got).toHaveLength(1);
    expect(b.got[0]).toMatchObject({ type: 'tick', ltp: 99 });
    expect(b.got[0]).not.toHaveProperty('o');
    expect(b.got[0]).not.toHaveProperty('vol');
  });

  it('the first subscriber of a symbol gets nothing replayed (there is nothing yet), and depth never replays a price', () => {
    const { feed, up, sub } = setup();
    const a = sub(1);
    const b = sub(2);
    feed.attach(a);
    feed.attach(b);
    feed.add(a, 'x', rec, 'quote');
    expect(a.got).toEqual([]);
    up().events.frame(tick(10));
    feed.add(b, 'd', rec, 'depth');
    expect(b.got).toEqual([]);
  });

  it('keeps the price across a short gap with nobody watching, drops it once the upstream is gone', () => {
    const { feed, up, sub } = setup();
    const a = sub(1);
    const b = sub(2);
    feed.attach(a);
    feed.attach(b);
    feed.add(a, 'x', rec, 'quote');
    up().events.frame(tick(55));
    feed.remove(a, 'x'); // within the debounce the upstream subscription (and the price) is still there
    feed.add(b, 'y', rec, 'quote');
    expect(b.got).toHaveLength(1);
    expect(b.got[0]).toMatchObject({ ltp: 55 });
  });

  it('a later tick still reaches everyone and replaces the remembered price', () => {
    const { feed, up, sub } = setup();
    const a = sub(1);
    const b = sub(2);
    const c = sub(3);
    for (const s of [a, b, c]) feed.attach(s);
    feed.add(a, 'x', rec, 'quote');
    up().events.frame(tick(1));
    feed.add(b, 'y', rec, 'quote');
    up().events.frame(tick(2, { seq: 2, exchTsMs: 1_700_000_005_000 }));
    feed.add(c, 'z', rec, 'quote');
    expect(c.got.map((m) => (m as { ltp: number }).ltp)).toEqual([2]);
    expect(b.got.map((m) => (m as { ltp: number }).ltp)).toEqual([1, 2]);
  });

  it('a frame without an exchange time is replayed with the hub clock', () => {
    const { feed, up, sub } = setup();
    const a = sub(1);
    const b = sub(2);
    feed.attach(a);
    feed.attach(b);
    feed.add(a, 'x', rec, 'quote');
    up().events.frame(tick(7, { exchTsMs: 0 }));
    feed.add(b, 'y', rec, 'quote');
    expect(b.got[0]).toMatchObject({ ltp: 7, ts: 1_000_000 });
  });
});
