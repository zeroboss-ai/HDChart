// One browser WebSocket connected to the hub: strict message validation, per-socket limits and backpressure.
// The class talks to a tiny `Transport` interface so it can be unit-tested without a real socket.

import type { ClientMsg, ServerMsg, SessionInfo } from '../shared/protocol';
import { isPublicOnlyId } from '../shared/markets';
import type { HubConfig } from './config';
import type { Feed, FeedSubscriber, WantMode } from './feed';
import type { InstrumentRecord } from './angel/instruments';
import { SYM_RE } from './angel/instruments';
import { safeText } from './util/log';

export interface Transport {
  isOpen(): boolean;
  /** bytes queued but not yet written to the network */
  buffered(): number;
  send(text: string): void;
  close(code: number, reason: string): void;
}

export type Access = { ok: true; feed: Feed } | { ok: false; code: string; message: string };

export interface ClientHost {
  cfg: HubConfig;
  /** look a symbol up in the master that belongs to this connection (its own broker's list, or the shared one) */
  resolve(sym: string, conn: ClientConn): InstrumentRecord | undefined;
  /** which feed may this connection use right now? */
  access(conn: ClientConn): Access;
  /** the feed forex comes from (the free delayed one), whatever this connection's own access is */
  accessFx(conn: ClientConn): Access;
  session(conn: ClientConn): SessionInfo;
  now(): number;
}

let nextId = 1;
const MODES = new Set<WantMode>(['ltp', 'quote', 'depth']);

export class ClientConn {
  readonly connId = nextId++;
  /** the feed this socket is attached to (set on the first successful sub) — its status messages describe the data the visitor trades on */
  feed: Feed | null = null;
  /** forex feed when it is not the feed above (a socket signed in to a broker still gets forex from the free delayed feed) */
  private fxFeed: Feed | null = null;
  /** subscriber identity on that second feed: it passes ticks only, because that feed's status describes a different source */
  private readonly fxSub: FeedSubscriber = {
    connId: this.connId,
    deliver: (m) => {
      if (m.type === 'tick' || m.type === 'depth') this.deliver(m);
    },
  };
  /** opaque binding to the visitor's identity (user-mode session id), set by the hub at upgrade time */
  sessionId: string | undefined;
  /** id of the visitor's own broker session ("bring your own broker"), set by the hub at upgrade time */
  personalId: string | undefined;
  /** set by the hub for cookie-based gates (owner unlock) */
  unlocked = false;
  readonly subs = new Map<string, { sym: string; mode: WantMode; feed: Feed; via: FeedSubscriber }>();
  private dropping = false;
  private slowNotified = false;
  dropped = 0;
  private tokens: number;
  private lastRefill: number;
  private violations = 0;
  alive = true;

  constructor(
    private readonly host: ClientHost,
    private readonly tx: Transport,
  ) {
    this.tokens = host.cfg.limits.msgPerSec * 2;
    this.lastRefill = host.now();
  }

  /** Send everything that is not a tick/depth (small, always delivered unless the socket is closed). */
  private raw(msg: ServerMsg): void {
    if (!this.tx.isOpen()) return;
    try {
      this.tx.send(JSON.stringify(msg));
    } catch {
      /* socket died between the check and the send; the close handler cleans up */
    }
  }

  /** Called by the Feed for every message. Ticks/depth are dropped while this socket is too slow; others never wait for it. */
  deliver(msg: ServerMsg): void {
    if (!this.tx.isOpen()) return;
    if (msg.type !== 'tick' && msg.type !== 'depth') {
      this.raw(msg);
      return;
    }
    const t = this.host.cfg.timing;
    const b = this.tx.buffered();
    if (this.dropping) {
      if (b < t.slowLowBytes) {
        this.dropping = false;
        this.slowNotified = false;
      } else {
        this.dropped++;
        return;
      }
    }
    if (b > t.slowHighBytes) {
      this.dropping = true;
      this.dropped++;
      if (!this.slowNotified) {
        this.slowNotified = true;
        this.raw({ type: 'error', code: 'slow_consumer', message: 'Your connection is too slow — some ticks were skipped. Bars are repaired from history.' });
      }
      return;
    }
    try {
      this.tx.send(JSON.stringify(msg));
    } catch {
      /* ignore */
    }
  }

  sendHello(): void {
    this.raw({ type: 'hello', session: this.host.session(this) });
  }

  error(code: string, message: string, id?: string): void {
    this.raw({ type: 'error', code, message, ...(id !== undefined ? { id } : {}) });
  }

  /** Entry point for one incoming WebSocket message. Never throws. */
  onMessage(data: string | Buffer): void {
    try {
      this.handle(data);
    } catch (e) {
      // a bug must not take the hub down; tell the client and carry on
      this.error('internal', 'could not process the message');
      void safeText(e);
    }
  }

  private allow(): boolean {
    const lim = this.host.cfg.limits.msgPerSec;
    const now = this.host.now();
    this.tokens = Math.min(lim * 2, this.tokens + ((now - this.lastRefill) / 1000) * lim);
    this.lastRefill = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  private handle(data: string | Buffer): void {
    const L = this.host.cfg.limits;
    const len = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
    if (len > L.maxMsgBytes) {
      this.error('too_large', 'message too large');
      return;
    }
    if (!this.allow()) {
      if (++this.violations === 1 || this.violations % 50 === 0) this.error('rate_limited', 'too many messages');
      if (this.violations > 500) this.tx.close(1008, 'rate limit');
      return;
    }
    let j: unknown;
    try {
      j = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    } catch {
      this.error('bad_json', 'invalid JSON');
      return;
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) {
      this.error('bad_message', 'expected an object');
      return;
    }
    const m = j as Partial<ClientMsg> & Record<string, unknown>;
    switch (m.op) {
      case 'ping': {
        const t = typeof m.t === 'number' && Number.isFinite(m.t) ? m.t : 0;
        this.raw({ type: 'pong', t, serverTime: this.host.now() });
        return;
      }
      case 'sub':
        this.onSub(m);
        return;
      case 'unsub': {
        const id = m.id;
        if (typeof id !== 'string' || id.length < 1 || id.length > 64) {
          this.error('bad_message', 'unsub needs an id');
          return;
        }
        const sub = this.subs.get(id);
        if (sub) {
          this.subs.delete(id);
          sub.feed.remove(sub.via, id);
        }
        return;
      }
      default:
        this.error('unknown_op', 'unknown operation');
    }
  }

  private onSub(m: Record<string, unknown>): void {
    const id = m.id;
    const sym = m.sym;
    const mode = m.mode;
    if (typeof id !== 'string' || id.length < 1 || id.length > 64) return this.error('bad_message', 'sub needs an id (1–64 chars)');
    if (typeof sym !== 'string' || !SYM_RE.test(sym)) return this.error('bad_symbol', 'invalid symbol', id);
    if (typeof mode !== 'string' || !MODES.has(mode as WantMode)) return this.error('bad_mode', 'mode must be ltp, quote or depth', id);
    if (!this.subs.has(id) && this.subs.size >= this.host.cfg.limits.maxSubsPerSocket) return this.error('sub_limit', `at most ${this.host.cfg.limits.maxSubsPerSocket} subscriptions per connection`, id);
    const isFx = isPublicOnlyId(sym); // forex, US and world markets: always the free delayed feed (the name "Fx" is historical)
    const acc = isFx ? this.host.accessFx(this) : this.host.access(this);
    if (!acc.ok) return this.error(acc.code, acc.message, id);
    const rec = this.host.resolve(sym, this);
    if (!rec) return this.error('unknown_symbol', 'symbol not found', id);
    let via: FeedSubscriber = this;
    if (isFx) {
      // Forex rides the same socket whatever the visitor's own access is. When their own feed is a different one (a broker), forex
      // gets a second, ticks-only attachment so the two sources' status messages never mix.
      const own = this.host.access(this);
      if (own.ok && own.feed !== acc.feed) {
        if (this.fxFeed && this.fxFeed !== acc.feed) this.dropFx();
        this.fxFeed = acc.feed;
        via = this.fxSub;
      } else if (this.feed !== acc.feed) {
        this.moveTo(acc.feed);
      }
    } else if (this.feed !== acc.feed) {
      // a connection's own feed can change (re-login): move over cleanly, keeping the forex subscriptions
      this.moveTo(acc.feed);
    }
    const r = acc.feed.add(via, id, rec, mode as WantMode);
    if (!r.ok) {
      this.subs.delete(id);
      return this.error(r.code, r.message, id);
    }
    this.subs.set(id, { sym, mode: mode as WantMode, feed: acc.feed, via });
  }

  /** leave the old primary feed (and the subscriptions held on it) and make `feed` the primary one */
  private moveTo(feed: Feed): void {
    const old = this.feed;
    if (old && old !== feed) {
      old.detach(this);
      for (const [k, v] of [...this.subs]) if (v.via === this) this.subs.delete(k);
    }
    this.feed = feed;
  }

  private dropFx(): void {
    this.fxFeed?.detach(this.fxSub);
    for (const [k, v] of [...this.subs]) if (v.via === this.fxSub) this.subs.delete(k);
    this.fxFeed = null;
  }

  /** The socket closed (or the hub is dropping it): release every upstream reference. */
  dispose(): void {
    this.alive = false;
    this.feed?.detach(this);
    this.feed = null;
    this.fxFeed?.detach(this.fxSub);
    this.fxFeed = null;
    this.subs.clear();
  }
}
