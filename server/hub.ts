// Hub core: ties together the instrument master, the broker REST client, the candle service, the owner/user sessions, the
// shared live feeds and the browser sockets. The HTTP layer (http.ts) and the process entry point (index.ts) sit on top.

import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { createHash } from 'node:crypto';
import { HUB_WS_PATH, type BrokerInfo, type CandlesResponse, type ConnectedInfo, type FnoChain, type FnoOi, type FnoUnderlying, type HubFeedState, type HubSymbol, type QuoteResponse, type SessionInfo } from '../shared/protocol';
import { AngelRest } from './angel/rest';
import { AngelCandleBackend, CandleService, type TokenSource } from './angel/candles';
import { InstrumentMaster, SYM_RE, type InstrumentRecord } from './angel/instruments';
import { isClientInterval, type ClientInterval } from './angel/limits';
import { UpstreamWs, type UpstreamEvents } from './angel/ws';
import { angelOiSource } from './brokers/angel';
import { BrokerError } from './brokers/errors';
import { FieldError, validateFields } from './brokers/fields';
import { brokerInfos, getBroker } from './brokers/registry';
import { MasterCache, type BrokerLink, type CandleBackend, type ConnectContext, type FnoSource, type OiSource, type SymbolMaster, type UpstreamLike } from './brokers/types';
import { YAHOO_NOTE, createYahooLink, searchFx } from './brokers/yahoo';
import { MARKET_EXCHANGES, isMarketCode, isPublicOnlyId, searchMarkets } from '../shared/markets';
import { COOKIE_PERSONAL, MAX_PERSONAL_ACCOUNTS, PersonalSession, PersonalSessions, parsePersonalIds } from './personal';
import { COOKIE_SID, COOKIE_UNLOCK, OwnerAuth, UnlockGate, UserSession, UserSessions, parseCookies } from './auth';
import { ClientConn, type Access, type ClientHost, type Transport } from './clients';
import type { HubConfig } from './config';
import { Feed } from './feed';
import { OiEmptyError, OiService } from './oiService';
import { clientIp, ConcurrencyLimiter, WindowLimiter } from './util/ip';
import { TtlLru } from './util/lru';
import { consoleLogger, registerSecret, safeText, type Logger } from './util/log';
import { totp as makeTotp } from './totp';
import { TradeService } from './trade/service';
import type { LookupFn } from './trade/net';
import { isMarketOpen } from './util/time';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface HubDeps {
  log?: Logger;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** tests: resolve a proxy host name without real DNS */
  lookup?: LookupFn;
}

/** who is asking (derived from cookies) */
export interface Identity {
  unlocked: boolean;
  session?: UserSession;
  /** the visitor's primary broker login ("bring your own broker") */
  personal?: PersonalSession;
  /** all connected broker logins for this browser cookie (primary first) */
  personalAccounts?: PersonalSession[];
}

export interface FeedAccess {
  state: HubFeedState;
  message?: string;
  tokens?: TokenSource;
  feed?: Feed;
  personal?: PersonalSession;
  /** served by the free delayed public feed (no broker involved) */
  pub?: boolean;
  /** when `pub`: why the broker-grade feed is not in use (the visitor may fix it by connecting / unlocking) */
  live?: HubFeedState;
}

/** either kind of per-visitor session (Angel publisher login or own broker login) */
type AnySession = UserSession | PersonalSession;

const PUBLIC_ONLY_OFF = 'Forex, US and world markets come from the free delayed feed, which is switched off on this server.';
const MIN_FROM = 946_684_800; // 2000-01-01
const MAX_SPAN_SEC = 20 * 365 * 86_400;

export class Hub implements ClientHost {
  readonly log: Logger;
  readonly now: () => number;
  readonly master: InstrumentMaster;
  readonly rest: AngelRest;
  readonly candleService: CandleService;
  readonly gate: UnlockGate;
  readonly owner?: OwnerAuth;
  readonly sessions: UserSessions;
  readonly personal: PersonalSessions;
  /** the order desk: static-IP proxy, arming, safety checks, broker order calls */
  readonly trade: TradeService;
  private readonly masters: MasterCache;
  private readonly fetchImpl: typeof fetch;
  private readonly connectIpLimit: WindowLimiter;
  private readonly connectAccountLimit: WindowLimiter;
  private readonly ownerFeed?: Feed;
  /** the free delayed public feed (Yahoo Finance, unofficial) — one shared link for every visitor, null when switched off */
  private readonly publicLink?: ReturnType<typeof createYahooLink>;
  private readonly publicFeed?: Feed;
  private readonly userFeeds = new Map<string, Feed>();
  private readonly userFeedTimers = new Map<string, NodeJS.Timeout>();
  private readonly clients = new Map<ClientConn, { ws: WebSocket; ip: string; pongOk: boolean }>();
  private readonly wss: WebSocketServer;
  private readonly perIp: ConcurrencyLimiter;
  private readonly quotes: TtlLru<QuoteResponse>;
  private readonly oiService: OiService;
  private timers: NodeJS.Timeout[] = [];
  private lastMarketOpen: boolean;
  private closed = false;
  /** resolves when the first instrument-master load attempt settled (tests await it) */
  readonly ready: Promise<void>;

  constructor(
    readonly cfg: HubConfig,
    deps: HubDeps = {},
  ) {
    this.log = deps.log ?? consoleLogger;
    this.now = deps.now ?? Date.now;
    this.fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
    this.rest = new AngelRest(cfg, deps.fetchImpl);
    this.master = new InstrumentMaster({
      url: cfg.instrumentMasterUrl,
      file: cfg.instrumentMasterFile,
      dataDir: cfg.dataDir,
      timeoutMs: cfg.timing.instrumentTimeoutMs,
      refreshMs: cfg.timing.instrumentRefreshMs,
      log: this.log,
      fetchImpl: deps.fetchImpl,
    });
    this.candleService = new CandleService(cfg, this.log, this.now);
    // without COOKIE_SECRET the cookie key is derived from the owner credentials, so unlock cookies survive a restart
    const cookieKey = cfg.cookieSecret ?? (cfg.owner ? `${cfg.owner.apiKey}|${cfg.owner.clientCode}|${cfg.owner.totpSecret}` : undefined);
    this.gate = new UnlockGate(cfg.sharedFeedCode, cookieKey, cfg.timing.unlockTtlMs, this.now);
    this.sessions = new UserSessions(cfg, this.now, (s, why) => this.onSessionInvalid(s, why));
    this.personal = new PersonalSessions(cfg, this.now, (s, why) => this.onSessionInvalid(s, why));
    this.masters = new MasterCache(this.now);
    this.trade = new TradeService({ cfg, log: this.log, now: this.now, fetchImpl: this.fetchImpl, lookup: deps.lookup });
    this.connectIpLimit = new WindowLimiter(cfg.limits.connectPerMin, 60_000, this.now);
    this.connectAccountLimit = new WindowLimiter(cfg.limits.connectPerAccount10Min, 10 * 60_000, this.now);
    this.perIp = new ConcurrencyLimiter(cfg.limits.socketsPerIp);
    if (cfg.delayed.enabled) {
      const link = createYahooLink({ cfg, log: this.log, fetchImpl: this.fetchImpl, now: this.now, angelMaster: this.master });
      this.publicLink = link;
      this.publicFeed = new Feed(cfg, this.log, (events) => link.makeUpstream(events), () => {}, this.now, { depth: false });
    }
    this.quotes = new TtlLru<QuoteResponse>(500, this.now);
    this.oiService = new OiService(cfg.timing.oiTtlMs, this.now);
    this.lastMarketOpen = isMarketOpen(this.now());

    if (cfg.mode === 'owner') {
      this.owner = new OwnerAuth(cfg, this.rest, this.log, this.now);
      const owner = this.owner;
      this.ownerFeed = new Feed(cfg, this.log, (events) => new UpstreamWs({ cfg, log: this.log, tokens: () => owner.get(), now: this.now, events }), (r) => owner.invalidate(r), this.now);
    }
    this.wss = new WebSocketServer({ noServer: true, maxPayload: Math.max(1024, cfg.limits.maxMsgBytes * 2), perMessageDeflate: false });
    this.ready = this.master.start().catch(() => {});
    this.owner?.start();

    const every = (ms: number, fn: () => void): void => {
      const t = setInterval(fn, ms);
      t.unref?.();
      this.timers.push(t);
    };
    every(cfg.timing.marketCheckMs, () => this.checkMarket());
    every(cfg.timing.clientPingMs, () => this.pingClients());
    every(60_000, () => this.sweepSessions());
  }

  // ------------------------------------------------------------------------------------------------ identity & access

  identityFromHeaders(cookieHeader: string | undefined): Identity {
    const c = parseCookies(cookieHeader);
    const unlocked = this.gate.verify(c[COOKIE_UNLOCK]);
    const session = this.sessions.get(c[COOKIE_SID]);
    const personalAccounts = this.personal.getMany(parsePersonalIds(c[COOKIE_PERSONAL]));
    return { unlocked, session, personal: personalAccounts[0], personalAccounts };
  }

  /** Who may use what: the broker-grade feed when the visitor has one, otherwise (when switched on) the free delayed public feed. */
  feedAccess(id: Identity): FeedAccess {
    const a = this.brokerAccess(id);
    if (a.state === 'ready' || !this.publicFeed) return a;
    return { state: 'ready', feed: this.publicFeed, pub: true, live: a.state };
  }

  /** access through a broker (own login, owner session or Angel publisher login) — never the public feed */
  private brokerAccess(id: Identity): FeedAccess {
    // the visitor's own broker login always wins: it is theirs, so it needs no unlock code and uses nobody else's session
    if (id.personal && !id.personal.expired) return { state: 'ready', personal: id.personal, feed: this.feedForSession(id.personal) };
    switch (this.cfg.mode) {
      case 'none':
        if (this.cfg.personalLogin) return { state: 'login_required' };
        return { state: 'not_configured', message: 'Indian live data is not configured on this server.' };
      case 'owner': {
        if (this.gate.enabled && !id.unlocked) return { state: 'unlock_required' };
        const o = this.owner!;
        if (!o.ready) return { state: 'error', message: o.state === 'error' ? `Broker login failed: ${o.message ?? 'unknown error'}` : 'Signing in to the broker…' };
        return { state: 'ready', tokens: o, feed: this.ownerFeed };
      }
      case 'user': {
        const s = id.session;
        if (!s || s.expired) return { state: 'login_required' };
        return { state: 'ready', tokens: s, feed: this.feedForSession(s) };
      }
    }
  }

  sessionInfo(id: Identity): SessionInfo {
    const a = this.feedAccess(id);
    const now = this.now();
    const info: SessionInfo = {
      mode: this.cfg.mode,
      feed: a.state,
      needsCode: this.cfg.mode === 'owner' && this.gate.enabled,
      marketOpen: isMarketOpen(now),
      serverTime: now,
    };
    if (this.cfg.mode === 'user') info.loginUrl = (this.cfg.publicBaseUrl ?? '') + '/api/in/login';
    if (this.publicLink) info.public = { id: 'yahoo', name: 'Yahoo Finance', unofficial: true, note: YAHOO_NOTE };
    if (a.pub) {
      info.source = 'public';
      if (a.live) info.live = a.live;
    }
    if (this.cfg.personalLogin) info.personalLogin = true;
    const accounts = (id.personalAccounts ?? (id.personal ? [id.personal] : [])).filter((p) => !p.expired);
    if (accounts.length > 0) {
      const primary = accounts[0];
      const infos = this.connectedInfos(accounts, primary.accountId);
      info.connected = infos[0];
      info.accounts = infos;
    }
    if (a.message) info.message = a.message;
    if (this.cfg.mock && !a.pub) info.mock = true; // the mock broker is not what the public feed shows
    return info;
  }

  // ------------------------------------------------------------------------------------------------ REST-ish operations

  /** the symbol list that belongs to this visitor: their own broker's when connected, the public feed's when that is all they have, else the shared Angel One list */
  private masterFor(a: FeedAccess): SymbolMaster {
    if (a.personal) return a.personal.link.master;
    if (a.pub && this.publicLink) return this.publicLink.master;
    return this.master;
  }

  /**
   * Symbol search. `scope` narrows it: 'fx' = forex only, 'in' = Indian symbols only; none = the visitor's own list plus forex
   * (forex always comes from the free delayed feed, whichever broker is connected).
   */
  search(id: Identity, q: string, limit: number, scope?: 'in' | 'fx' | 'us' | 'world'): HubSymbol[] {
    if (scope === 'fx') return this.publicLink ? searchFx(q, limit) : [];
    if (scope === 'us' || scope === 'world') {
      if (!this.publicLink) return [];
      return searchMarkets(q, scope, limit).map((m) => ({
        id: m.id,
        ticker: m.ticker,
        name: m.name,
        exchange: m.ex,
        kind: m.kind,
        token: m.y,
        tickSize: MARKET_EXCHANGES[m.ex].tick,
      }));
    }
    const a = this.feedAccess(id);
    if (scope === 'in' && a.pub && this.publicLink) return this.publicLink.master.searchIndia(q, limit);
    const own = this.masterFor(a).search(q, limit);
    if (scope === 'in' || !this.publicLink || a.pub) return own; // (the public list already includes forex)
    const fx = searchFx(q, limit);
    const fxSlots = Math.min(fx.length, Math.max(1, Math.floor(limit / 2)));
    return [...own.slice(0, limit - fxSlots), ...fx.slice(0, fxSlots)];
  }

  /** the futures-and-options list of the visitor's broker, or an HttpError that says why there is none */
  private fnoFor(id: Identity): FnoSource {
    const a = this.needReady(id);
    if (a.pub) throw new HttpError(404, 'fno_unavailable', 'Futures and options need a connected broker (Angel One, Upstox, Kotak Neo or Groww). The free delayed feed does not carry them.');
    const f = this.masterFor(a).fno;
    if (!f) throw new HttpError(404, 'fno_unavailable', 'Your broker\'s list has no futures and options yet. It may still be loading — try again in a moment — or the broker\'s file was not in the layout HD Chart expects.');
    return f;
  }

  /** option-chain step 1: the underlyings that have futures and options (indices first), filtered by `q` */
  fnoUnderlyings(id: Identity, q: string, limit: number): FnoUnderlying[] {
    return this.fnoFor(id).underlyings(q, limit);
  }

  /** option-chain step 2: every strike of one expiry (the nearest unless one is asked for) */
  fnoChain(id: Identity, underlying: string, expiry: string | undefined): FnoChain {
    const c = this.fnoFor(id).chain(underlying, expiry);
    if (!c) throw new HttpError(404, 'unknown_underlying', expiry ? `No ${underlying} contracts for ${expiry}.` : `No futures or options for ${underlying}.`);
    return c;
  }

  /**
   * Open interest of one expiry's chain (the strikes around `centre`, as many as the broker's limits allow, at most `strikes` each side).
   * Needs a connected broker whose adapter has an open-interest call; the free delayed feed has none.
   */
  async fnoOi(id: Identity, underlying: string, expiry: string | undefined, centre: number | undefined, strikes: number): Promise<FnoOi> {
    const fno = this.fnoFor(id);
    const chain = fno.chain(underlying, expiry);
    if (!chain) throw new HttpError(404, 'unknown_underlying', expiry ? `No ${underlying} contracts for ${expiry}.` : `No futures or options for ${underlying}.`);
    const a = this.needReady(id);
    let source: OiSource | undefined;
    let broker: FnoOi['broker'];
    if (a.personal) {
      source = a.personal.link.oi;
      broker = a.personal.link.broker;
    } else if (a.tokens) {
      source = angelOiSource(this.rest, a.tokens);
      broker = 'angel';
    } else {
      throw new HttpError(404, 'oi_unavailable', 'Open interest needs a connected broker.');
    }
    if (!source) throw new HttpError(404, 'oi_unavailable', `${a.personal ? a.personal.link.label : 'This broker'} does not offer open interest through its API as HD Chart uses it.`);
    try {
      return await this.oiService.get({ broker, source, master: this.masterFor(a), chain, ...(centre !== undefined ? { centre } : {}), strikes });
    } catch (e) {
      if (e instanceof OiEmptyError) throw new HttpError(502, 'oi_empty', e.message);
      if (e instanceof BrokerError && e.kind === 'auth') {
        if (a.personal) {
          a.personal.invalidate('open interest auth failure');
          throw new HttpError(401, 'login_required', 'Your broker login ended. Connect again.');
        }
        a.tokens!.invalidate('open interest auth failure');
        throw new HttpError(503, 'error', 'Broker session is being renewed — retry in a moment.');
      }
      if (e instanceof BrokerError && e.kind === 'rate') throw new HttpError(503, 'rate_limited', 'Your broker is limiting requests right now. Open interest will refresh in a moment.');
      this.log.warn('open interest failed', { underlying, expiry: chain.expiry, err: safeText(e, 120) });
      throw new HttpError(502, 'upstream_unavailable', 'The broker did not return open interest.');
    }
  }

  private needReady(id: Identity): FeedAccess {
    const a = this.feedAccess(id);
    if (a.state === 'ready' && (a.tokens || a.personal || a.pub)) return a;
    const status = a.state === 'unlock_required' || a.state === 'login_required' ? 401 : 503;
    const loginText = this.cfg.mode === 'user' ? 'Connect your Angel One account first.' : 'Connect a broker account first.';
    throw new HttpError(status, a.state, a.message ?? (a.state === 'unlock_required' ? 'Enter the access code first.' : a.state === 'login_required' ? loginText : 'Feed not available.'));
  }

  private resolveSym(sym: string, id: Identity): InstrumentRecord {
    if (!SYM_RE.test(sym)) throw new HttpError(400, 'bad_symbol', 'invalid symbol');
    if (isPublicOnlyId(sym)) {
      if (!this.publicLink) throw new HttpError(404, 'unknown_symbol', PUBLIC_ONLY_OFF);
      const r = this.publicLink.master.resolve(sym);
      if (!r) throw new HttpError(404, 'unknown_symbol', 'symbol not found');
      return r;
    }
    const rec = this.masterFor(this.feedAccess(id)).resolve(sym);
    if (!rec) throw new HttpError(404, 'unknown_symbol', 'symbol not found');
    return rec;
  }

  async candles(id: Identity, sym: string, interval: string, from: number, to: number): Promise<CandlesResponse> {
    const rec = this.resolveSym(sym, id);
    if (!isClientInterval(interval)) throw new HttpError(400, 'bad_interval', 'unsupported interval');
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < MIN_FROM || to <= from) throw new HttpError(400, 'bad_range', 'invalid time range');
    if (to - from > MAX_SPAN_SEC) throw new HttpError(400, 'bad_range', 'time range too large');
    // forex, US and world markets never need a login: they are the free delayed feed's. Indian symbols go through the visitor's broker or, failing that, the same free feed.
    const a: FeedAccess = isPublicOnlyId(sym) ? { state: 'ready', pub: true } : this.needReady(id);
    const who = a.pub ? 'The free delayed feed (Yahoo Finance)' : 'The broker';
    const backend: CandleBackend = a.pub ? this.publicLink!.candles : a.personal ? a.personal.link.candles : new AngelCandleBackend(this.cfg, this.rest, a.tokens!);
    try {
      const res = await this.candleService.get(backend, rec, interval as ClientInterval, from, to);
      // all chunks failed: say so instead of returning an empty list that looks like "no data"
      if (res.partial && res.candles.length === 0) {
        // "the feed is down" and "there is no such symbol" look the same to the candle service: ask the feed once more to tell them apart
        if (a.pub && (await this.feedHasNoSuchSymbol(rec))) {
          const hint = isMarketCode(rec.exchange) ? ' Check the ticker, or type it with its exchange: US:AMD, LSE:SHEL, TSE:7203, HKEX:0700.' : ' Check the symbol.';
          throw new HttpError(404, 'unknown_symbol', `Yahoo Finance has no data for ${rec.id.split(':')[1] ?? rec.id}.${hint}`);
        }
        throw new HttpError(502, 'upstream_unavailable', `${who} did not return candles. Try again shortly.`);
      }
      return res;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e instanceof BrokerError && e.kind === 'auth') {
        if (a.personal) throw new HttpError(401, 'login_required', 'Your broker login ended. Connect again.');
        throw new HttpError(503, 'error', 'Broker session is being renewed — retry in a moment.');
      }
      this.log.warn('candles failed', { sym, interval, err: safeText(e, 120) });
      throw new HttpError(502, 'upstream_unavailable', `${who} did not return candles.`);
    }
  }

  /** true only when the free feed itself answers "no such symbol" (not for timeouts, rate limits or outages) */
  private async feedHasNoSuchSymbol(rec: InstrumentRecord): Promise<boolean> {
    try {
      await this.publicLink!.ltp(rec);
      return false;
    } catch (e) {
      return e instanceof BrokerError && e.kind === 'bad_request';
    }
  }

  async quote(id: Identity, sym: string, fresh = false): Promise<QuoteResponse> {
    const rec = this.resolveSym(sym, id);
    const a: FeedAccess = isPublicOnlyId(sym) ? { state: 'ready', pub: true } : this.needReady(id);
    const key = `${a.pub ? 'yahoo' : a.personal ? a.personal.link.broker : 'angel'}|${rec.id}`;
    if (!fresh) {
      const hit = this.quotes.get(key);
      if (hit) return hit;
    }
    try {
      let ltp: number;
      if (a.pub) {
        ltp = await this.publicLink!.ltp(rec);
      } else if (a.personal) {
        ltp = await a.personal.link.ltp(rec); // the adapter paces its own REST calls
      } else {
        const tokens = a.tokens!;
        await tokens.bucket.take();
        ltp = await this.rest.ltp(await tokens.get(), rec);
      }
      const q: QuoteResponse = { sym: rec.id, ltp, ts: this.now() };
      this.quotes.set(key, q, this.cfg.timing.quoteTtlMs);
      return q;
    } catch (e) {
      if (e instanceof BrokerError && e.kind === 'auth') {
        if (a.personal) {
          a.personal.invalidate('quote auth failure');
          throw new HttpError(401, 'login_required', 'Your broker login ended. Connect again.');
        }
        a.tokens!.invalidate('quote auth failure');
        throw new HttpError(503, 'error', 'Broker session is being renewed — retry in a moment.');
      }
      throw new HttpError(502, 'upstream_unavailable', a.pub ? 'The free delayed feed did not return a quote.' : 'The broker did not return a quote.');
    }
  }

  // ------------------------------------------------------------------------------------------------ own broker login ("bring your own broker")

  /** what the browser may know about its own broker login — never a secret */
  connectedInfo(p: PersonalSession, primaryId?: string, labelOverride?: string): ConnectedInfo {
    const def = getBroker(p.link.broker);
    const name = def?.info.name ?? p.link.broker;
    const label = labelOverride ?? (p.alias ? `${name} · ${p.alias}` : p.link.label);
    const info: ConnectedInfo = {
      id: p.accountId,
      broker: p.link.broker,
      name,
      label,
      ...(p.alias ? { alias: p.alias } : {}),
      ...(p.loginMode ? { loginMode: p.loginMode } : {}),
      active: primaryId ? p.accountId === primaryId : true,
      tradeSupported: !!p.link.trade,
    };
    const end = this.personal.endOf(p);
    if (Number.isFinite(end)) info.expiresAt = end;
    if (def) info.feed = def.info.feed;
    if (p.link.feedNote) info.feedNote = p.link.feedNote;
    return info;
  }

  /** build ConnectedInfo list for all connected accounts, auto-numbering duplicate labels (e.g. two Groww / Upstox logins with no nickname) */
  connectedInfos(list: readonly PersonalSession[], primaryId?: string): ConnectedInfo[] {
    const counts = new Map<string, number>();
    const totals = new Map<string, number>();
    const baseLabel = (p: PersonalSession): string => {
      const name = getBroker(p.link.broker)?.info.name ?? p.link.broker;
      return p.alias ? `${name} · ${p.alias}` : p.link.label;
    };
    for (const p of list) {
      const b = baseLabel(p);
      totals.set(b, (totals.get(b) ?? 0) + 1);
    }
    return list.map((p) => {
      const b = baseLabel(p);
      const n = (counts.get(b) ?? 0) + 1;
      counts.set(b, n);
      const display = (totals.get(b) ?? 0) > 1 ? `${b} #${n}` : b;
      return this.connectedInfo(p, primaryId, display);
    });
  }

  /** locate a specific connected broker account strictly within this browser's cookie sessions */
  findAccount(id: Identity, accountId?: string): PersonalSession | undefined {
    const list = (id.personalAccounts ?? (id.personal ? [id.personal] : [])).filter((p) => !p.expired);
    if (!accountId) return list[0];
    return list.find((p) => p.accountId === accountId);
  }

  /** move an already-connected account to the front so it becomes the primary live data feed */
  setActiveAccount(id: Identity, accountId: unknown): PersonalSession[] {
    const list = (id.personalAccounts ?? (id.personal ? [id.personal] : [])).filter((p) => !p.expired);
    if (typeof accountId !== 'string' || !accountId) throw new HttpError(400, 'bad_request', 'Account id is required.');
    const hit = list.find((p) => p.accountId === accountId);
    if (!hit) throw new HttpError(404, 'account_not_found', 'That broker account is not connected.');
    return [hit, ...list.filter((p) => p.accountId !== accountId)];
  }

  brokerList(): BrokerInfo[] {
    return brokerInfos();
  }

  private connectContext(): ConnectContext {
    return { cfg: this.cfg, log: this.log, fetchImpl: this.fetchImpl, now: this.now, masters: this.masters, angelMaster: this.master };
  }

  private isSameAccount(a: PersonalSession, broker: string, label: string, alias?: string): boolean {
    if (a.link.broker !== broker) return false;
    if (alias && a.alias) return a.alias.toLowerCase() === alias.toLowerCase();
    if (!alias && !a.alias) {
      // Only treat identical labels as the same account when the adapter embeds a real account code (Angel / Kotak),
      // never for generic labels like "Groww · API key" or "Upstox · market data".
      const generic = label === 'Groww · API key' || label === 'Upstox · market data';
      return !generic && a.link.label.toLowerCase() === label.toLowerCase();
    }
    return false;
  }

  /**
   * Log in to a broker account and ADD it alongside any already-connected accounts in this browser.
   * Re-logging into the same account (same broker + client code, or same broker + nickname) replaces that old session in place.
   */
  async connectAccount(ip: string, body: unknown, existing: readonly PersonalSession[] = []): Promise<{ session: PersonalSession; accounts: PersonalSession[] }> {
    if (!this.cfg.personalLogin) throw new HttpError(404, 'not_found', 'Connecting your own broker is switched off on this server.');
    if (!this.connectIpLimit.hit('c|' + ip)) throw new HttpError(429, 'rate_limited', 'Too many connection attempts. Wait a minute and try again.');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_request', 'Expected { broker, fields }.');
    const b = body as { broker?: unknown; fields?: unknown; alias?: unknown; loginMode?: unknown };
    const def = getBroker(b.broker);
    if (!def) throw new HttpError(400, 'unknown_broker', 'Unknown broker.');
    const rawAlias = typeof b.alias === 'string' ? b.alias.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 32) : '';
    const alias = rawAlias || undefined;
    const loginMode: 'daily' | 'auto' | undefined = b.loginMode === 'daily' || b.loginMode === 'auto' ? b.loginMode : undefined;
    let fields: Record<string, string>;
    try {
      fields = validateFields(def.info, b.fields);
    } catch (e) {
      if (e instanceof FieldError) throw new HttpError(400, 'bad_fields', e.message);
      throw e;
    }
    // A `totp` field may carry the authenticator SECRET instead of a 6-digit code (non-browser clients; the web app derives the code itself
    // and sends only digits). Turn it into this minute's code here, and keep the secret out of every log.
    for (const f of def.info.fields) {
      const v = fields[f.key];
      if (f.kind !== 'totp' || !v || /^\d{6}$/.test(v)) continue;
      registerSecret(v);
      try {
        fields[f.key] = makeTotp(v, this.now() / 1000);
      } catch {
        throw new HttpError(400, 'bad_fields', `${f.label} must be a 6-digit code or the authenticator secret.`);
      }
    }
    // Per-account throttle (guessing a PIN / MPIN for one account from many IPs). The key is a hash, so no identifier is kept.
    const who = fields.clientCode ?? fields.ucc ?? fields.mobile ?? fields.apiKey ?? fields.token ?? '';
    const acct = createHash('sha256').update(`${def.info.id}|${who}`).digest('hex').slice(0, 32);
    if (!this.connectAccountLimit.hit('a|' + acct)) throw new HttpError(429, 'rate_limited', 'Too many attempts for this account. Wait a few minutes — repeated wrong details can lock your broker account.');
    for (const f of def.info.fields) if ((f.kind === 'secret' || f.kind === 'totp') && fields[f.key]) registerSecret(fields[f.key]);

    const liveExisting = existing.filter((p) => !p.expired);
    if (liveExisting.length >= MAX_PERSONAL_ACCOUNTS) {
      // Allow re-login only if it matches an existing account; otherwise cap cleanly
      const maybeAliasMatch = alias ? liveExisting.some((p) => p.link.broker === def.info.id && p.alias?.toLowerCase() === alias.toLowerCase()) : false;
      if (!maybeAliasMatch) {
        throw new HttpError(400, 'too_many_accounts', `You can connect at most ${MAX_PERSONAL_ACCOUNTS} broker accounts at once. Disconnect one first.`);
      }
    }

    let link: BrokerLink;
    try {
      link = await def.connect(fields, this.connectContext());
    } catch (e) {
      if (e instanceof BrokerError) {
        // adapter messages are written secret-free; safeText is a second net
        if (e.kind === 'auth') throw new HttpError(401, 'login_rejected', safeText(e.message, 200));
        if (e.kind === 'bad_request') throw new HttpError(400, 'broker_refused', safeText(e.message, 200));
        if (e.kind === 'rate') throw new HttpError(429, 'broker_rate_limited', `${def.info.name} is limiting requests. Wait a minute and try again.`);
        this.log.warn('broker connect failed', { broker: def.info.id, kind: e.kind, err: safeText(e, 120) });
        throw new HttpError(502, 'broker_unreachable', `Could not reach ${def.info.name}. Try again shortly.`);
      }
      this.log.warn('broker connect crashed', { broker: def.info.id, err: safeText(e, 120) });
      throw new HttpError(502, 'broker_unreachable', `Could not sign in to ${def.info.name}.`);
    }
    const session = this.personal.create(link, alias, loginMode);
    if (!session) {
      link.close();
      throw new HttpError(503, 'busy', 'The hub is full right now. Try again later.');
    }
    link.onInvalid = (why) => session.invalidate(why);

    // Replace only an old session for the exact same account; keep all other connected accounts alive!
    const kept: PersonalSession[] = [];
    let replacedPrimary = false;
    for (let i = 0; i < liveExisting.length; i++) {
      const old = liveExisting[i];
      if (old.id !== session.id && this.isSameAccount(old, def.info.id, link.label, alias)) {
        if (i === 0) replacedPrimary = true;
        this.closeSessionFeed(old.id, 'login_required', 'You reconnected this broker account.');
        this.personal.drop(old.id);
      } else {
        kept.push(old);
      }
    }
    const accounts = replacedPrimary || kept.length === 0 ? [session, ...kept] : [...kept, session];
    this.log.info('broker connected', { broker: def.info.id, accounts: accounts.length });
    return { session, accounts };
  }

  /** Backwards-compatible wrapper returning just the newly created session. */
  async connectBroker(ip: string, body: unknown, previous?: PersonalSession): Promise<PersonalSession> {
    const r = await this.connectAccount(ip, body, previous ? [previous] : []);
    return r.session;
  }

  /** Disconnect one specific account (when `accountId` is given) or all accounts for this browser; returns remaining live accounts. */
  disconnectAccount(id: Identity, accountId?: string): PersonalSession[] {
    const list = (id.personalAccounts ?? (id.personal ? [id.personal] : [])).filter((p) => !p.expired);
    if (!accountId) {
      for (const p of list) {
        this.closeSessionFeed(p.id, 'login_required', 'You disconnected your broker.');
        this.personal.drop(p.id);
      }
      return [];
    }
    const keep: PersonalSession[] = [];
    for (const p of list) {
      if (p.accountId === accountId) {
        this.closeSessionFeed(p.id, 'login_required', 'You disconnected this broker account.');
        this.personal.drop(p.id);
      } else {
        keep.push(p);
      }
    }
    return keep;
  }

  disconnect(id: Identity): void {
    this.disconnectAccount(id);
  }

  // ------------------------------------------------------------------------------------------------ publisher login (user mode)

  beginLogin(): { redirect: string; state: string } {
    const p = this.cfg.publisher;
    if (this.cfg.mode !== 'user' || !p) throw new HttpError(404, 'not_found', 'Publisher login is not enabled.');
    const state = this.sessions.newState();
    if (!state) throw new HttpError(503, 'busy', 'Too many login attempts right now.');
    const u = new URL(p.loginUrl);
    u.searchParams.set('api_key', p.apiKey);
    u.searchParams.set('state', state);
    return { redirect: u.toString(), state };
  }

  async completeLogin(q: Record<string, unknown>, cookieState: string | undefined): Promise<UserSession> {
    const p = this.cfg.publisher;
    if (this.cfg.mode !== 'user' || !p) throw new HttpError(404, 'not_found', 'Publisher login is not enabled.');
    if (!this.sessions.consumeState(cookieState)) throw new HttpError(400, 'bad_state', 'Login expired — start again.');
    if (typeof q.state === 'string' && q.state !== cookieState) throw new HttpError(400, 'bad_state', 'Login state mismatch.');
    const tok = (k: string): string => {
      const v = q[k];
      if (typeof v !== 'string' || !/^[A-Za-z0-9._~+/=-]{10,4096}$/.test(v)) throw new HttpError(400, 'bad_login', 'The broker did not return a valid login.');
      return v;
    };
    const jwt = tok('auth_token');
    const feed = tok('feed_token');
    const refresh = typeof q.refresh_token === 'string' && /^[A-Za-z0-9._~+/=-]{10,4096}$/.test(q.refresh_token) ? q.refresh_token : '';
    let clientCode: string;
    try {
      clientCode = (await this.rest.profile(p.apiKey, jwt)).clientCode;
    } catch (e) {
      this.log.warn('publisher login: profile lookup failed', { err: safeText(e, 120) });
      throw new HttpError(502, 'profile_failed', 'Could not read your Angel One profile.');
    }
    const s = this.sessions.create({ jwt, refresh, feed, apiKey: p.apiKey, clientCode, at: this.now() });
    if (!s) throw new HttpError(503, 'busy', 'The hub is full right now. Try again later.');
    return s;
  }

  logout(id: Identity): void {
    const s = id.session;
    if (!s) return;
    this.closeSessionFeed(s.id, 'login_required', 'You signed out.');
    this.sessions.drop(s.id);
  }

  // ------------------------------------------------------------------------------------------------ user feeds

  private feedForSession(s: AnySession): Feed {
    let f = this.userFeeds.get(s.id);
    if (!f || f.isClosed) {
      const make = (events: UpstreamEvents): UpstreamLike =>
        s instanceof PersonalSession ? s.link.makeUpstream(events) : new UpstreamWs({ cfg: this.cfg, log: this.log, tokens: () => s.get(), now: this.now, events });
      f = new Feed(this.cfg, this.log, make, (why) => s.invalidate(why), this.now);
      this.userFeeds.set(s.id, f);
    }
    const t = this.userFeedTimers.get(s.id);
    if (t) {
      clearTimeout(t);
      this.userFeedTimers.delete(s.id);
    }
    return f;
  }

  private closeSessionFeed(sid: string, code: string, message: string): void {
    const f = this.userFeeds.get(sid);
    this.userFeeds.delete(sid);
    const t = this.userFeedTimers.get(sid);
    if (t) clearTimeout(t);
    this.userFeedTimers.delete(sid);
    if (f) {
      f.broadcast({ type: 'error', code, message });
      f.broadcast({ type: 'status', feed: 'down', detail: message });
      f.close();
    }
    for (const [c] of this.clients) {
      if (c.sessionId === sid || c.personalId === sid) c.feed = null;
    }
  }

  private onSessionInvalid(s: AnySession, why: string): void {
    this.log.info('user session ended', { why: safeText(why, 60) });
    if (s instanceof PersonalSession) {
      const name = getBroker(s.link.broker)?.info.name ?? 'Broker';
      this.closeSessionFeed(s.id, 'login_required', `Your ${name} login ended. Connect again.`);
      this.personal.drop(s.id);
    } else {
      this.closeSessionFeed(s.id, 'login_required', 'Your Angel One login expired. Connect again.');
      this.sessions.drop(s.id);
    }
  }

  private releaseSocket(sid: string | undefined): void {
    if (!sid) return;
    const s: AnySession | undefined = this.personal.get(sid) ?? this.sessions.get(sid);
    if (!s) return;
    s.sockets = Math.max(0, s.sockets - 1);
    if (s.sockets === 0 && this.userFeeds.has(sid) && !this.userFeedTimers.has(sid)) {
      const t = setTimeout(() => {
        this.userFeedTimers.delete(sid);
        if (s.sockets === 0) {
          const f = this.userFeeds.get(sid);
          this.userFeeds.delete(sid);
          f?.close();
        }
      }, this.cfg.timing.userUpstreamGraceMs);
      t.unref?.();
      this.userFeedTimers.set(sid, t);
    }
  }

  private sweepSessions(): void {
    for (const s of this.sessions.sweep()) this.closeSessionFeed(s.id, 'login_required', 'Your login expired. Connect again.');
    for (const s of this.personal.sweep()) this.closeSessionFeed(s.id, 'login_required', 'Your broker login expired. Connect again.');
  }

  // ------------------------------------------------------------------------------------------------ ClientHost (browser sockets)

  resolve(sym: string, conn: ClientConn): InstrumentRecord | undefined {
    if (isPublicOnlyId(sym)) return this.publicLink?.master.resolve(sym); // forex, US and world markets are always the free delayed feed's
    return this.masterFor(this.feedAccess(this.identityOf(conn))).resolve(sym);
  }

  /** the feed forex, US and world ticks come from, whatever broker this socket is signed in to */
  accessFx(_conn: ClientConn): Access {
    if (this.publicFeed) return { ok: true, feed: this.publicFeed };
    return { ok: false, code: 'feed_unavailable', message: PUBLIC_ONLY_OFF };
  }

  access(conn: ClientConn): Access {
    const a = this.feedAccess(this.identityOf(conn));
    if (a.state === 'ready' && a.feed) return { ok: true, feed: a.feed };
    const code = a.state === 'ready' ? 'feed_unavailable' : a.state === 'error' ? 'feed_unavailable' : a.state;
    const message = a.message ?? (a.state === 'unlock_required' ? 'Enter the access code to unlock Indian live data.' : a.state === 'login_required' ? (this.cfg.mode === 'user' ? 'Connect your Angel One account.' : 'Connect a broker account.') : 'Feed not available.');
    return { ok: false, code, message };
  }

  session(conn: ClientConn): SessionInfo {
    return this.sessionInfo(this.identityOf(conn));
  }

  /** the identity a live socket was opened with (looked up again, so an expired login is noticed) */
  private identityOf(conn: ClientConn): Identity {
    return {
      unlocked: conn.unlocked,
      session: conn.sessionId ? this.sessions.get(conn.sessionId) : undefined,
      personal: conn.personalId ? this.personal.get(conn.personalId) : undefined,
    };
  }

  // ------------------------------------------------------------------------------------------------ WebSocket upgrade

  /** Origin check shared by HTTP (state-changing requests) and WebSocket upgrades. Requests without Origin (non-browser) pass. */
  originAllowed(origin: string | undefined, host: string | undefined): boolean {
    if (!origin) return true;
    let o: URL;
    try {
      o = new URL(origin);
    } catch {
      return false;
    }
    if (this.cfg.allowedOrigins.includes(o.origin)) return true;
    if (this.cfg.publicBaseUrl && o.origin === this.cfg.publicBaseUrl) return true;
    return !!host && o.host.toLowerCase() === host.toLowerCase();
  }

  attach(server: HttpServer): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => this.onUpgrade(req, socket, head));
  }

  private reject(socket: Duplex, status: number, text: string): void {
    try {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {
      /* ignore */
    }
    socket.destroy();
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => {});
    if (this.closed) return this.reject(socket, 503, 'Service Unavailable');
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://x').pathname;
    } catch {
      /* fallthrough */
    }
    if (pathname !== HUB_WS_PATH) return this.reject(socket, 404, 'Not Found');
    if (!this.originAllowed(req.headers.origin, req.headers.host)) return this.reject(socket, 403, 'Forbidden');
    if (this.clients.size >= this.cfg.limits.maxSockets) return this.reject(socket, 503, 'Service Unavailable');
    const ip = clientIp(req, this.cfg.trustProxy);
    if (!this.perIp.acquire(ip)) return this.reject(socket, 429, 'Too Many Requests');
    const id = this.identityFromHeaders(req.headers.cookie);
    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, ip, id));
  }

  private onConnection(ws: WebSocket, ip: string, id: Identity): void {
    const tx: Transport = {
      isOpen: () => ws.readyState === WebSocket.OPEN,
      buffered: () => ws.bufferedAmount,
      send: (text) => ws.send(text),
      close: (code, reason) => ws.close(code, reason),
    };
    const conn = new ClientConn(this, tx);
    conn.sessionId = id.session?.id;
    conn.personalId = id.personal?.id;
    conn.unlocked = id.unlocked;
    const meta = { ws, ip, pongOk: true };
    this.clients.set(conn, meta);
    if (id.session) id.session.sockets++;
    if (id.personal) id.personal.sockets++;

    ws.on('pong', () => {
      meta.pongOk = true;
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return conn.error('bad_message', 'text frames only');
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      conn.onMessage(buf);
    });
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      this.clients.delete(conn);
      this.perIp.release(ip);
      conn.dispose();
      this.releaseSocket(conn.sessionId);
      this.releaseSocket(conn.personalId);
    };
    ws.on('close', finish);
    ws.on('error', () => {
      finish();
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    });

    conn.sendHello();
    // let the new socket follow status broadcasts of its feed even before it subscribes to anything
    const a = this.access(conn);
    if (a.ok) a.feed.attach(conn);
  }

  // ------------------------------------------------------------------------------------------------ periodic work

  private checkMarket(): void {
    const open = isMarketOpen(this.now());
    if (open === this.lastMarketOpen) return;
    this.lastMarketOpen = open;
    const feeds: Feed[] = [...(this.ownerFeed ? [this.ownerFeed] : []), ...(this.publicFeed ? [this.publicFeed] : []), ...this.userFeeds.values()];
    for (const f of feeds) {
      if (!open) f.broadcast({ type: 'status', feed: 'market_closed', detail: 'NSE session closed (09:15–15:30 IST, holidays are not modelled)' });
      else if (f.lastStatus) f.broadcast(f.lastStatus);
    }
  }

  private pingClients(): void {
    for (const m of this.clients.values()) {
      if (!m.pongOk) {
        this.log.info('dropping unresponsive browser socket');
        try {
          m.ws.terminate();
        } catch {
          /* ignore */
        }
        continue;
      }
      m.pongOk = false;
      try {
        m.ws.ping();
      } catch {
        /* ignore */
      }
    }
  }

  get stats(): { sockets: number; userSessions: number; personalSessions: number; upstreamSubs: number; upstreamState: string; badFrames: number } {
    const f = this.ownerFeed;
    return { sockets: this.clients.size, userSessions: this.sessions.size, personalSessions: this.personal.size, upstreamSubs: f?.upstreamSubs ?? 0, upstreamState: f?.upstreamState ?? 'idle', badFrames: f?.badFrames ?? 0 };
  }

  /** the owner's shared feed (tests inspect it) */
  get sharedFeed(): Feed | undefined {
    return this.ownerFeed;
  }

  /** coarse health for /health — never contains secrets */
  health(): { ok: true; mode: string; feed: string; publicFeed?: true; mock?: boolean } {
    const a = this.brokerAccess({ unlocked: true });
    return { ok: true, mode: this.cfg.mode, feed: a.state, ...(this.publicFeed ? { publicFeed: true } : {}), ...(this.cfg.mock ? { mock: true } : {}) };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const t of this.userFeedTimers.values()) clearTimeout(t);
    this.userFeedTimers.clear();
    for (const [, m] of this.clients) {
      try {
        m.ws.close(1001, 'server shutting down');
      } catch {
        /* ignore */
      }
    }
    const killer = setTimeout(() => {
      for (const [, m] of this.clients) {
        try {
          m.ws.terminate();
        } catch {
          /* ignore */
        }
      }
    }, 500);
    killer.unref?.();
    this.ownerFeed?.close();
    this.publicFeed?.close();
    this.publicLink?.close();
    for (const f of this.userFeeds.values()) f.close();
    this.userFeeds.clear();
    this.owner?.stop();
    this.sessions.closeAll();
    this.personal.closeAll();
    this.master.stop();
    this.wss.close();
  }
}
