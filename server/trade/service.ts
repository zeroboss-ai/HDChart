// The hub's order desk. One TradeState per signed-in broker session (memory only). Every route the browser can reach goes through here,
// and every real order passes the same gates in the same order:
//
//   server switch (TRADING_ENABLED)  →  this broker can trade  →  visitor ARMED live trading (expires)  →  network ready
//   (static-IP proxy checked, or the operator allows this server's own IP)  →  symbol is a real NSE/BSE share  →  per-minute limit
//   →  not a repeat of the last few seconds  →  last price read from the broker  →  size / value / tick / price-band checks  →  send.
//
// Nothing here knows a broker's API: that is the adapter's `TradeBackend`.

import type { BrokerOrder, BrokerPosition, DefaultIpInfo, EgressResult, OrderRequest, TradeCheckResult, TradePlaced, TradeStatus } from '../../shared/protocol';
import { BrokerError } from '../brokers/errors';
import { getBroker } from '../brokers/registry';
import type { HubConfig } from '../config';
import type { PersonalSession } from '../personal';
import { safeText, type Logger } from '../util/log';
import { allOk, checkOrder, OrderLimiter, parseOrder, type Check } from './guard';
import { TradeNet, type LookupFn } from './net';
import { TradeError, type TradeCtx } from './types';

interface TradeState {
  net: TradeNet;
  limiter: OrderLimiter;
  armedUntil?: number;
  /** an order is on its way to the broker — a second one waits (double clicks, two tabs) */
  busy: boolean;
}

export interface TradeServiceDeps {
  cfg: HubConfig;
  log: Logger;
  now: () => number;
  /** the hub's normal route out (used when no proxy is set, and to learn this server's own IP) */
  fetchImpl: typeof fetch;
  lookup?: LookupFn;
}

export class TradeService {
  private readonly st = new WeakMap<PersonalSession, TradeState>();

  constructor(private readonly d: TradeServiceDeps) {}

  private get t(): HubConfig['trade'] {
    return this.d.cfg.trade;
  }

  private state(s: PersonalSession): TradeState {
    let x = this.st.get(s);
    if (!x) {
      const net = new TradeNet(this.d.fetchImpl, {
        allowPrivate: this.t.allowPrivateProxy,
        allowDirect: this.t.allowDirect,
        ipEchoUrl: this.t.ipEchoUrl,
        timeoutMs: this.t.timeoutMs,
        now: this.d.now,
        lookup: this.d.lookup,
      });
      x = { net, limiter: new OrderLimiter(this.t.ordersPerMin, this.d.now), busy: false };
      this.st.set(s, x);
      s.closers.push(() => net.close());
    }
    return x;
  }

  private armed(x: TradeState): boolean {
    return x.armedUntil !== undefined && x.armedUntil > this.d.now();
  }

  private ctx(x: TradeState): TradeCtx {
    return { fetch: x.net.fetch, publicIp: x.net.publicIp, timeoutMs: this.t.timeoutMs, now: this.d.now };
  }

  private requireOn(s: PersonalSession): NonNullable<PersonalSession['link']['trade']> {
    if (!this.t.enabled) throw new TradeError(403, 'trading_off', 'Placing orders is switched off on this server.');
    const b = s.link.trade;
    if (!b) throw new TradeError(501, 'not_supported', 'Placing orders is not available for this broker yet.');
    return b;
  }

  status(s: PersonalSession): TradeStatus {
    const x = this.state(s);
    const nr = x.net.notReady();
    const info = x.net.info;
    const bName = getBroker(s.link.broker)?.info.name ?? s.link.broker;
    const out: TradeStatus = {
      accountId: s.accountId,
      label: s.alias ? `${bName} · ${s.alias}` : s.link.label,
      enabled: this.t.enabled,
      supported: !!s.link.trade,
      broker: s.link.broker,
      allowDirect: this.t.allowDirect,
      networkReady: nr === null,
      armed: this.armed(x),
      limits: { maxQty: this.t.maxQty, maxValue: this.t.maxValue, priceBandPct: this.t.priceBandPct, ordersPerMin: this.t.ordersPerMin, fno: { enabled: this.t.allowFno, maxLots: this.t.maxLots, priceBandPct: this.t.fnoPriceBandPct } },
      unverified: true,
    };
    if (s.link.trade?.note) out.note = s.link.trade.note;
    if (nr) out.networkMessage = nr.message;
    if (info) {
      out.proxy = { ...info };
      if (x.net.publicIp) out.proxy.ip = x.net.publicIp;
      if (x.net.checkedAt !== undefined) out.proxy.checkedAt = x.net.checkedAt;
    }
    if (out.armed && x.armedUntil !== undefined) out.armedUntil = x.armedUntil;
    return out;
  }

  // ---------------------------------------------------------------------------------------------- static-IP proxy

  async setProxy(s: PersonalSession, input: unknown): Promise<TradeStatus> {
    this.requireOn(s);
    const x = this.state(s);
    await x.net.setProxy(input);
    x.armedUntil = undefined; // a different route is a different risk: arm again
    return this.status(s);
  }

  clearProxy(s: PersonalSession): TradeStatus {
    const x = this.state(s);
    x.net.clearProxy();
    x.armedUntil = undefined;
    return this.status(s);
  }

  /** the DEFAULT IP — what the internet sees this server as — for the Static IP screen. Needs a broker login, not the trading switch. */
  async defaultIp(s: PersonalSession): Promise<DefaultIpInfo> {
    const ip = await this.state(s).net.defaultIp();
    const allowed = this.t.allowDirect;
    if (!ip) return { allowed, message: 'Could not find out this server’s public IP just now. Try again in a moment.' };
    return {
      ip,
      allowed,
      message: allowed
        ? `Orders sent without a proxy leave from ${ip}. Register exactly this IP with your broker — and only if this server's IP never changes.`
        : `This server’s IP is ${ip}, but it is not set up to send orders from its own IP (a shared host’s IP is not yours and can change). Use your own static IP.`,
    };
  }

  async checkIp(s: PersonalSession): Promise<EgressResult> {
    this.requireOn(s);
    return this.state(s).net.checkEgress();
  }

  // ---------------------------------------------------------------------------------------------- arming

  arm(s: PersonalSession, armed: unknown, confirm: unknown): TradeStatus {
    this.requireOn(s);
    const x = this.state(s);
    if (armed !== true) {
      x.armedUntil = undefined;
      return this.status(s);
    }
    if (confirm !== true) throw new TradeError(400, 'confirm_needed', 'Confirm that you understand real money orders will be sent.');
    const nr = x.net.notReady();
    if (nr) throw new TradeError(412, nr.code, nr.message);
    x.armedUntil = this.d.now() + this.t.armMinutes * 60_000;
    return this.status(s);
  }

  // ---------------------------------------------------------------------------------------------- orders

  private async lastPrice(s: PersonalSession, rec: Parameters<PersonalSession['link']['ltp']>[0]): Promise<number | undefined> {
    try {
      const p = await s.link.ltp(rec);
      return Number.isFinite(p) && p > 0 ? p : undefined;
    } catch {
      return undefined;
    }
  }

  private resolve(s: PersonalSession, req: OrderRequest) {
    const rec = s.link.master.resolve(req.sym) ?? s.link.master.resolveByTradingSymbol?.(req.sym);
    if (!rec) throw new TradeError(404, 'unknown_symbol', 'This broker does not list that symbol.');
    return rec;
  }

  /** "Check order (no send)": runs every gate and builds the exact request, but sends nothing. */
  async check(s: PersonalSession, body: unknown): Promise<TradeCheckResult> {
    const backend = this.requireOn(s);
    const x = this.state(s);
    const req = parseOrder(body);
    const rec = this.resolve(s, req);
    const ltp = await this.lastPrice(s, rec);
    const checks: Check[] = [];
    const nr = x.net.notReady();
    checks.push({ name: 'network', ok: nr === null, note: nr ? nr.message : x.net.info ? `Orders go through your proxy (${x.net.publicIp ?? 'IP not checked'})` : 'Orders leave from this server’s own IP (allowed by the operator)' });
    checks.push({ name: 'armed', ok: this.armed(x), note: this.armed(x) ? 'Live trading is armed' : 'Live trading is not armed yet (this check does not need it, a real order does).' });
    checks.push(...checkOrder(rec, req, ltp, this.t));
    const out: TradeCheckResult = { sent: false, ok: allOk(checks), checks };
    if (ltp !== undefined) out.lastPrice = ltp;
    try {
      const prep = backend.prepare(rec, req, this.ctx(x));
      out.request = { method: prep.method, url: prep.url, headers: prep.headers, body: prep.body };
    } catch (e) {
      checks.push({ name: 'request', ok: false, note: e instanceof Error ? safeText(e.message, 160) : 'Could not build the broker request.' });
      out.ok = false;
    }
    return out;
  }

  async place(s: PersonalSession, body: unknown): Promise<TradePlaced> {
    const backend = this.requireOn(s);
    const x = this.state(s);
    const req = parseOrder(body);
    if (!this.armed(x)) throw new TradeError(403, 'not_armed', 'Live trading is not armed. Arm it first, then place the order.');
    const nr = x.net.notReady();
    if (nr) throw new TradeError(412, nr.code, nr.message);
    const rec = this.resolve(s, req);
    if (x.busy) throw new TradeError(409, 'busy', 'Another order is still being sent. Wait a moment.');
    if (!x.limiter.canSend()) throw new TradeError(429, 'order_rate', `Too many orders. Try again in ${x.limiter.retryAfterSec()} seconds.`);
    if (x.limiter.isDuplicate(req)) throw new TradeError(409, 'duplicate', 'You just sent exactly this order. Check the orders list before sending it again.');
    x.busy = true;
    try {
      const ltp = await this.lastPrice(s, rec);
      const checks = checkOrder(rec, req, ltp, this.t);
      const bad = checks.find((c) => !c.ok);
      if (bad) throw new TradeError(422, 'order_refused', bad.note);
      // counted BEFORE the call: if the answer is lost, an instant retry must not become a second order
      x.limiter.record(req);
      const r = await backend.place(rec, req, this.ctx(x));
      this.d.log.info('order sent', { broker: s.link.broker });
      const out: TradePlaced = { orderId: r.orderId, broker: s.link.broker };
      if (x.net.publicIp) out.fromIp = x.net.publicIp;
      return out;
    } catch (e) {
      throw this.asTradeError(e, 'place');
    } finally {
      x.busy = false;
    }
  }

  async cancel(s: PersonalSession, orderId: unknown): Promise<void> {
    const backend = this.requireOn(s);
    const x = this.state(s);
    if (typeof orderId !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(orderId)) throw new TradeError(400, 'bad_order', 'Order id is missing or odd.');
    const nr = x.net.notReady();
    if (nr) throw new TradeError(412, nr.code, nr.message);
    try {
      await backend.cancel(orderId, this.ctx(x));
      this.d.log.info('order cancel sent', { broker: s.link.broker });
    } catch (e) {
      throw this.asTradeError(e, 'cancel');
    }
  }

  async orders(s: PersonalSession): Promise<BrokerOrder[]> {
    const backend = this.requireOn(s);
    try {
      return await backend.orders(this.ctx(this.state(s)));
    } catch (e) {
      throw this.asTradeError(e, 'orders');
    }
  }

  async positions(s: PersonalSession): Promise<BrokerPosition[]> {
    const backend = this.requireOn(s);
    try {
      const rows = await backend.positions(this.ctx(this.state(s)));
      const master = s.link.master;
      if (!master.resolveByTradingSymbol) return rows;
      return rows.map((p) => {
        const rec = p.ticker ? master.resolveByTradingSymbol!(p.ticker) : undefined;
        if (!rec) return p;
        return {
          ...p,
          sym: rec.id,
          ...(rec.lotSize && rec.lotSize > 0 ? { lotSize: rec.lotSize } : {}),
          ...(rec.deriv?.expiry ? { expiry: rec.deriv.expiry } : {}),
        };
      });
    } catch (e) {
      throw this.asTradeError(e, 'positions');
    }
  }

  private asTradeError(e: unknown, what: 'place' | 'cancel' | 'orders' | 'positions'): TradeError {
    if (e instanceof TradeError) return e;
    if (e instanceof BrokerError) {
      if (e.kind === 'rate') return new TradeError(429, 'broker_rate_limited', 'Your broker is limiting requests. Wait a minute.');
      if (what === 'place' && (e.kind === 'network' || e.kind === 'server')) {
        // the order may or may not have reached the exchange: never invite an instant retry
        return new TradeError(502, 'order_unconfirmed', `${safeText(e.message, 160)}. The order may or may not have been placed — look at the Orders list before trying again.`);
      }
      return new TradeError(e.kind === 'bad_request' || e.kind === 'auth' ? 422 : 502, what === 'place' ? 'order_rejected' : 'broker_error', safeText(e.message, 200));
    }
    this.d.log.warn('trade call crashed', { what, err: safeText(e, 120) });
    return new TradeError(502, 'broker_error', 'Something went wrong talking to your broker.');
  }
}
