// Indian markets provider — talks to the HD Chart feed hub (server/*), never to the broker directly
// (browsers cannot set the HTTP headers Angel One's WebSocket requires). Wire format: shared/protocol.ts.
// Live bars are built from ticks locally (LiveBar) and reconciled against the hub's REST candles by the DataHub.

import type { BrokerInfo, ClientMsg, ConnectedInfo, FnoChain, FnoOi, FnoUnderlying, HubSymbol, ServerMsg, SessionInfo, CandlesResponse, CandleRow } from '../../shared/protocol';
import type {
  BarUpdate,
  Candle,
  FeedStatus,
  HistoryRequest,
  Interval,
  MarketProvider,
  MarketSession,
  Quote,
  SymbolInfo,
  Trade,
  DepthSnapshot,
  Unsubscribe,
} from '../types';
import { TickRuleClassifier } from '../analytics/tickRule';
import { LiveBar, decimalsOf, normalizeCandles } from './series';
import { MARKET_EXCHANGES, WORLD_SESSIONS, groupOfId, isMarketCode, marketCodeOfId, marketSymbol, searchMarkets, type MarketGroup, type MarketSymbol } from '../../shared/markets';
import { barsPerDay, marketPhase, type MarketPhase } from './time';
import { ConnectError, HubHttpError } from './connect';
import { ReconnectingSocket, type WsCtor } from './wsClient';
import { browserSymbolStore, type SymbolStore } from './symbolStore';

export interface IndiaTick {
  sym: string;
  ltp: number;
  ts: number;
  /** volume traded since the previous tick of this symbol (0 if unknown / first tick) */
  dVol: number;
  cumVol?: number;
  o?: number;
  h?: number;
  l?: number;
  pc?: number;
}

export interface IndiaStatusInput {
  session: SessionInfo | null;
  sessionError: boolean;
  socket: 'connecting' | 'open' | 'closed';
  now: number;
  lastTickAt: number;
  rttMs?: number;
  subs: number;
  session24: MarketSession;
  /** which symbols this status is about: Indian ones (default), forex, US or other world markets. All but the first are always the free delayed feed's. */
  group?: MarketGroup;
  /** US / world groups: the exchange sessions of the symbols currently subscribed (the group is "open" while any of them is) */
  sessions?: MarketSession[];
  /** exchange time (UNIX ms) of the newest tick of this group — how old the PRICE is, as opposed to when it arrived */
  lastTickTs?: number;
  /** the hub's own word on its feed: 'reconnecting' / 'down' when the upstream stopped answering */
  hubFeed?: 'connected' | 'reconnecting' | 'down' | 'market_closed' | null;
}

const sessionOfExchange = (e: HubSymbol['exchange']): MarketSession => (isMarketCode(e) ? MARKET_EXCHANGES[e].session : e === 'BSE' ? 'bse' : e === 'MCX' ? 'mcx' : e === 'FX' ? 'fx24x5' : 'nse');

/** a futures / options contract's own facts (lot, what it is on, expiry, strike, side) as the symbol's `meta` — empty for everything else */
function contractMeta(h: HubSymbol): Record<string, string | number> {
  if (h.exchange !== 'NFO' && h.exchange !== 'BFO' && h.exchange !== 'MCX') return {};
  const m: Record<string, string | number> = {};
  if (h.lotSize) m.lot = h.lotSize;
  if (h.deriv) {
    m.underlying = h.deriv.underlying;
    m.expiry = h.deriv.expiry;
    if (h.deriv.strike !== undefined) m.strike = h.deriv.strike;
    if (h.deriv.right) m.right = h.deriv.right;
  }
  return m;
}

/** "15 min", "40 s", "2 h 5 min" — how far behind a price is */
export function fmtAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 120) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

const SOURCE = 'Yahoo Finance (unofficial)';
/** a delayed Indian price is "normal" up to this age; beyond it during market hours something has stopped */
const IN_PUBLIC_STALE_MS = 25 * 60_000;
const FX_PUBLIC_STALE_MS = 10 * 60_000;
const US_PUBLIC_STALE_MS = 25 * 60_000;
/**
 * Other exchanges: Yahoo's delay is up to 30 min on some, and Tokyo / Hong Kong / Shanghai close for lunch (up to 90 min) which this app
 * does not model — so "no newer price" is only called stale after a long time. The hub's own word ("not answering") still shows at once.
 */
const WORLD_PUBLIC_STALE_MS = 125 * 60_000;

/** "Tokyo closed", "US market closed", "All these markets are closed" — which closed market the badge is talking about */
function closedWord(group: MarketGroup, sessions: MarketSession[]): string {
  if (group === 'us') return 'US market closed';
  const labels = [...new Set(sessions.map((x) => (x in WORLD_SESSIONS ? WORLD_SESSIONS[x as keyof typeof WORLD_SESSIONS].label : '')).filter(Boolean))];
  return labels.length === 1 ? `${labels[0]} market closed` : 'Markets closed';
}

/** Pure status derivation — unit-tested. Never claims "live" without fresh data or a healthy connection, and never for the free delayed feed. */
export function computeIndiaStatus(i: IndiaStatusInput): FeedStatus {
  const base = { lastTickAt: i.lastTickAt };
  if (!i.session) {
    return { ...base, state: 'offline', detail: i.sessionError ? 'Indian feed needs the HD Chart server — not reachable' : 'Indian feed · connecting…' };
  }
  const s = i.session;
  const group = i.group ?? 'in';
  const fx = group === 'fx';
  const world = group === 'us' || group === 'world';
  // the free delayed feed is what this status describes when: it is forex / US / world, or no broker is connected and the hub fell back to it
  const pub = fx || world || s.source === 'public';
  const label = fx ? 'Forex' : group === 'us' ? 'US markets' : group === 'world' ? 'World markets' : 'Indian feed';
  if (fx || world) {
    if (!s.public) return { ...base, state: 'offline', detail: `${fx ? 'Forex comes' : `${label} come`} from the free delayed feed, which is switched off on this server` };
  } else {
    if (s.mock) return { ...base, state: 'simulated', detail: 'MOCK BROKER — not real prices' };
    if (s.feed === 'not_configured') return { ...base, state: 'offline', detail: 'Indian live feed is not configured on this server' };
    if (s.feed === 'unlock_required') return { ...base, state: 'login', detail: 'Enter the access code to unlock Indian live data' };
    if (s.feed === 'login_required') return { ...base, state: 'login', detail: s.personalLogin ? 'Connect a broker account to get live data' : 'Connect your Angel One account to get live data' };
    if (s.feed === 'error') return { ...base, state: 'offline', detail: s.message ? `Indian feed error — ${s.message}` : 'Indian feed error' };
  }
  if (i.socket === 'connecting') return { ...base, state: 'connecting', detail: `${label} · connecting…` };
  if (i.socket === 'closed') return { ...base, state: 'offline', detail: `${label} · reconnecting…` };
  const how = fx ? 'fx24x5' : i.session24;
  const sessions = i.sessions ?? [];
  let phase: MarketPhase;
  if (world) {
    // open while any of the subscribed exchanges is (a delayed price keeps arriving for ~15 min after a bell, like the Indian one)
    const anyOpen = (t: number): boolean => sessions.some((x) => marketPhase(x, t) !== 'closed');
    phase = sessions.length === 0 || anyOpen(i.now) || anyOpen(i.now - 16 * 60_000) ? 'open' : 'closed';
  } else {
    phase = marketPhase(how, i.now);
    // a delayed Indian price keeps arriving for ~15 minutes after the bell, and none arrives in the first minutes after the open
    if (pub && !fx && phase === 'closed' && marketPhase(how, i.now - 16 * 60_000) !== 'closed') phase = 'open';
  }
  if (phase === 'closed') return { ...base, state: 'closed', detail: fx ? 'Forex market closed (weekend)' : world ? `${closedWord(group, sessions)} · last prices from ${SOURCE}` : pub ? `Market closed · last prices from ${SOURCE}` : 'Market closed' };
  if (i.subs === 0) return { ...base, state: 'connecting', detail: `${label} · idle` };
  if (pub) {
    const up = pub && !fx && !world && s.live ? liveHint(s) : '';
    if (i.hubFeed === 'reconnecting' || i.hubFeed === 'down') return { ...base, state: 'stale', detail: `${SOURCE} is not answering — retrying${up}` };
    if (i.lastTickAt === 0) return { ...base, state: 'connecting', detail: `${SOURCE} · waiting for the first price` };
    const behind = i.lastTickTs ? Math.max(0, i.now - i.lastTickTs) : 0;
    const limit = fx ? FX_PUBLIC_STALE_MS : group === 'us' ? US_PUBLIC_STALE_MS : world ? WORLD_PUBLIC_STALE_MS : IN_PUBLIC_STALE_MS;
    if (behind > limit) return { ...base, state: 'stale', detail: `${SOURCE} · newest price is ${fmtAge(behind)} old${up}`, latencyMs: i.rttMs };
    return { ...base, state: 'delayed', detail: `${SOURCE} · prices about ${fmtAge(behind)} behind — not live${up}`, latencyMs: i.rttMs };
  }
  if (i.lastTickAt === 0) return { ...base, state: 'connecting', detail: 'Connected · waiting for first tick' };
  const age = i.now - i.lastTickAt;
  const rtt = i.rttMs !== undefined ? ` · ${Math.round(i.rttMs)} ms` : '';
  const who = s.connected?.name ?? 'Angel One';
  const polled = s.connected?.feed === 'polled' ? ' · near-live (polled)' : '';
  if (age < 10000) return { ...base, state: 'live', detail: `${who} via hub${polled}${rtt}`, latencyMs: i.rttMs };
  if (age < 60000) return { ...base, state: 'delayed', detail: `Connected · last tick ${Math.round(age / 1000)} s ago`, latencyMs: i.rttMs };
  return { ...base, state: 'stale', detail: `Connected · no tick for ${Math.round(age / 60000)} min (illiquid symbol or feed issue)`, latencyMs: i.rttMs };
}

/** what to say about getting live prices instead, depending on why the broker-grade feed is not in use */
function liveHint(s: SessionInfo): string {
  if (s.live === 'unlock_required') return ' · enter the access code for live prices';
  if (s.live === 'login_required' || s.live === 'not_configured') return s.personalLogin ? ' · connect a broker for live prices' : '';
  return '';
}

export interface HubClientOptions {
  /** '' = same origin (recommended). Otherwise e.g. "https://my-hub.example.com" (cookies then need SameSite=None) */
  base?: string;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: WsCtor;
  /** location lookup, injectable for tests */
  location?: { protocol: string; host: string };
}

export class HubClient {
  readonly base: string;
  session: SessionInfo | null = null;
  sessionError = false;
  /**
   * The newest tick of each group of symbols: `at` = local receive time (UNIX ms), `ts` = exchange time — how old the PRICE was
   * (the free feed's prices run up to ~15 min behind). Groups: Indian, forex, US, other world markets.
   */
  readonly ticks: Record<MarketGroup, { at: number; ts: number }> = { in: { at: 0, ts: 0 }, fx: { at: 0, ts: 0 }, us: { at: 0, ts: 0 }, world: { at: 0, ts: 0 } };
  /** the hub's latest word about its own feed */
  hubFeed: 'connected' | 'reconnecting' | 'down' | 'market_closed' | null = null;
  rttMs: number | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly loc: { protocol: string; host: string } | undefined;
  private socket: ReconnectingSocket;
  private tickSubs = new Map<string, Set<(t: IndiaTick) => void>>();
  private tickModes = new Map<string, 'ltp' | 'quote'>();
  private tickCbModes = new Map<(t: IndiaTick) => void, 'ltp' | 'quote'>();
  private depthSubs = new Map<string, Set<(d: DepthSnapshot) => void>>();
  private lastVol = new Map<string, number>();
  private symTicks = new Map<string, { at: number; ts: number }>();
  private listeners = new Set<() => void>();
  private errorListeners = new Set<(e: { code: string; message: string; id?: string }) => void>();
  private pingSentAt = 0;

  constructor(opts: HubClientOptions = {}) {
    this.base = (opts.base ?? '').replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a));
    this.loc = opts.location ?? (typeof location !== 'undefined' ? location : undefined);
    this.socket = new ReconnectingSocket({
      urls: () => [this.wsUrl()],
      WebSocketImpl: opts.WebSocketImpl,
      onMessage: (d) => this.onMessage(d),
      onState: () => this.emit(),
      pingMs: 10000,
      pingMessage: () => {
        this.pingSentAt = Date.now();
        return JSON.stringify({ op: 'ping', t: this.pingSentAt } satisfies ClientMsg);
      },
      staleMs: 35000,
      watchdogActive: () => this.tickSubs.size > 0,
    });
  }

  private wsUrl(): string {
    if (this.base) return this.base.replace(/^http/, 'ws') + '/ws';
    const secure = this.loc?.protocol === 'https:';
    return `${secure ? 'wss' : 'ws'}://${this.loc?.host ?? 'localhost'}/ws`;
  }

  /** the newest tick of one symbol (receive time / exchange time), if it has had one since it was subscribed */
  tickOf(sym: string): { at: number; ts: number } | undefined {
    return this.symTicks.get(sym);
  }

  /** the Indian group's newest tick (receive time / exchange time), and forex's */
  get lastTickAt(): number {
    return this.ticks.in.at;
  }
  get lastTickTs(): number {
    return this.ticks.in.ts;
  }
  get lastFxTickAt(): number {
    return this.ticks.fx.at;
  }
  get lastFxTickTs(): number {
    return this.ticks.fx.ts;
  }

  get socketState(): 'connecting' | 'open' | 'closed' {
    return this.socket.state;
  }

  onChange(cb: () => void): Unsubscribe {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }

  /** the hub's per-symbol complaints ("sub_limit", "unknown_symbol" …) — the option chain listens for the connection's price limit */
  onHubError(cb: (e: { code: string; message: string; id?: string }) => void): Unsubscribe {
    this.errorListeners.add(cb);
    return () => this.errorListeners.delete(cb);
  }

  async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchImpl(this.base + path, { credentials: this.base ? 'include' : 'same-origin', ...init });
    if (!res.ok) {
      let msg = `Server error ${res.status}`;
      let code = 'error';
      try {
        const body = (await res.json()) as { error?: string; message?: string };
        msg = body.message ?? body.error ?? msg;
        if (typeof body.error === 'string') code = body.error;
      } catch {
        /* ignore */
      }
      throw new HubHttpError(msg, code, res.status);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async refreshSession(): Promise<SessionInfo | null> {
    try {
      this.session = await this.json<SessionInfo>('/api/in/session');
      this.sessionError = false;
    } catch {
      this.sessionError = true;
    }
    this.emit();
    return this.session;
  }

  async unlock(code: string): Promise<boolean> {
    const res = await this.fetchImpl(this.base + '/api/in/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: this.base ? 'include' : 'same-origin',
      body: JSON.stringify({ code }),
    });
    if (!res.ok) return false;
    await this.refreshSession();
    this.socket.forceReconnect(); // re-handshake so the cookie takes effect
    return true;
  }

  /** futures and options, step 1: the underlyings (indices first) that have contracts in the connected broker's list */
  async fnoUnderlyings(q = ''): Promise<FnoUnderlying[]> {
    return this.json<FnoUnderlying[]>(`/api/in/fno/underlyings?q=${encodeURIComponent(q)}&limit=300`);
  }

  /** futures and options, step 2: every strike of one expiry (the nearest when `expiry` is left out) */
  async fnoChain(underlying: string, expiry?: string): Promise<FnoChain> {
    return this.json<FnoChain>(`/api/in/fno/chain?u=${encodeURIComponent(underlying)}${expiry ? `&expiry=${encodeURIComponent(expiry)}` : ''}`);
  }

  /**
   * futures and options, step 3: open interest of one expiry's strikes around `centre` (the underlying's price), as many as the broker's
   * request limits allow. A snapshot — the screen asks again every so often.
   */
  async fnoOi(underlying: string, expiry: string, centre?: number, strikes = 40): Promise<FnoOi> {
    const q = new URLSearchParams({ u: underlying, expiry, strikes: String(strikes) });
    if (centre !== undefined && Number.isFinite(centre) && centre > 0 && centre < 1e9) q.set('centre', String(Math.round(centre * 100) / 100));
    return this.json<FnoOi>(`/api/in/fno/oi?${q.toString()}`);
  }

  /** the brokers this hub can connect to, with what each one needs (the form is built from this) */
  async brokers(): Promise<{ enabled: boolean; brokers: BrokerInfo[] }> {
    return this.json<{ enabled: boolean; brokers: BrokerInfo[] }>('/api/in/brokers');
  }

  /**
   * Sign this browser in to a broker account through the hub. Multiple accounts (same or different brokers) stay connected
   * together; existing accounts remain live. On success the socket re-opens only if this became the primary feed account.
   */
  async connect(broker: string, fields: Record<string, string>, alias?: string, loginMode?: 'daily' | 'auto'): Promise<ConnectedInfo> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.base + '/api/in/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: this.base ? 'include' : 'same-origin',
        body: JSON.stringify({ broker, fields, ...(alias ? { alias } : {}), ...(loginMode ? { loginMode } : {}) }),
      });
    } catch {
      throw new ConnectError('Could not reach the HD Chart server. Check your connection and try again.', 'network', 0);
    }
    let body: { connected?: ConnectedInfo; accounts?: ConnectedInfo[]; error?: string; message?: string } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      /* not JSON */
    }
    if (!res.ok || !body.connected) throw new ConnectError(body.message ?? `The server refused the sign-in (${res.status}).`, body.error ?? 'error', res.status);
    const prevPrimary = this.session?.connected?.id;
    await this.refreshSession();
    const nextPrimary = this.session?.connected?.id;
    if (!prevPrimary || prevPrimary !== nextPrimary) this.socket.forceReconnect();
    return body.connected;
  }

  /** end one broker account (when `accountId` is given) or all broker accounts for this browser (saved device details stay untouched) */
  async disconnect(accountId?: string): Promise<void> {
    const prevPrimary = this.session?.connected?.id;
    try {
      await this.fetchImpl(this.base + '/api/in/disconnect', {
        method: 'POST',
        headers: accountId ? { 'content-type': 'application/json' } : undefined,
        credentials: this.base ? 'include' : 'same-origin',
        ...(accountId ? { body: JSON.stringify({ accountId }) } : {}),
      });
    } catch {
      /* the cookie may already be gone; refresh below shows the truth */
    }
    await this.refreshSession();
    if (!accountId || prevPrimary === accountId || !this.session?.connected) this.socket.forceReconnect();
  }

  /** switch which connected account feeds live charts and option chains */
  async setActiveAccount(accountId: string): Promise<ConnectedInfo | undefined> {
    const res = await this.json<{ connected: ConnectedInfo; accounts: ConnectedInfo[] }>('/api/in/account/active', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountId }),
    });
    await this.refreshSession();
    this.socket.forceReconnect();
    return res.connected;
  }

  subscribeTicks(sym: string, cb: (t: IndiaTick) => void, mode: 'ltp' | 'quote' = 'quote'): Unsubscribe {
    let set = this.tickSubs.get(sym);
    if (!set) {
      set = new Set();
      this.tickSubs.set(sym, set);
      this.tickModes.set(sym, mode);
      this.send({ op: 'sub', id: sym, sym, mode });
    } else if (mode === 'quote' && this.tickModes.get(sym) !== 'quote') {
      this.tickModes.set(sym, 'quote');
      this.send({ op: 'sub', id: sym, sym, mode: 'quote' });
    }
    this.tickCbModes.set(cb, mode);
    set.add(cb);
    this.socket.start();
    if (!this.session) void this.refreshSession();
    return () => {
      const s = this.tickSubs.get(sym);
      if (!s) return;
      s.delete(cb);
      this.tickCbModes.delete(cb);
      if (s.size === 0) {
        this.tickSubs.delete(sym);
        this.tickModes.delete(sym);
        this.lastVol.delete(sym);
        this.symTicks.delete(sym);
        this.send({ op: 'unsub', id: sym });
        this.emit();
      } else if (this.tickModes.get(sym) === 'quote' && ![...s].some((fn) => this.tickCbModes.get(fn) === 'quote')) {
        this.tickModes.set(sym, 'ltp');
        this.send({ op: 'sub', id: sym, sym, mode: 'ltp' });
      }
    };
  }

  /** level-2 depth (NSE cash only — the hub answers `depth_unsupported` otherwise, in which case no data simply arrives) */
  subscribeDepth(sym: string, cb: (d: DepthSnapshot) => void): Unsubscribe {
    const id = sym + '#d';
    let set = this.depthSubs.get(sym);
    if (!set) {
      set = new Set();
      this.depthSubs.set(sym, set);
      this.send({ op: 'sub', id, sym, mode: 'depth' });
    }
    set.add(cb);
    this.socket.start();
    return () => {
      const s = this.depthSubs.get(sym);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) {
        this.depthSubs.delete(sym);
        this.send({ op: 'unsub', id });
      }
    };
  }

  isSubscribed(sym: string): boolean {
    return this.tickSubs.has(sym);
  }

  get subscriptionCount(): number {
    return this.tickSubs.size;
  }

  /** how many symbols of one group are subscribed (forex ids start with "FX:", US ones with "US:", other exchanges have their own code) */
  subscriptionCountOf(group: MarketGroup): number {
    let n = 0;
    for (const k of this.tickSubs.keys()) if (groupOfId(k) === group) n++;
    return n;
  }

  /** the exchange sessions of the subscribed symbols of a US / world group (to tell whether any of those markets is open) */
  sessionsOf(group: MarketGroup): MarketSession[] {
    const out = new Set<MarketSession>();
    for (const k of this.tickSubs.keys()) {
      if (groupOfId(k) !== group) continue;
      const code = marketCodeOfId(k);
      if (code) out.add(MARKET_EXCHANGES[code].session);
    }
    return [...out];
  }

  private send(m: ClientMsg): void {
    this.socket.send(JSON.stringify(m)); // silently dropped when not open; hello handler re-sends everything
  }

  private onMessage(raw: string): void {
    let m: ServerMsg;
    try {
      m = JSON.parse(raw) as ServerMsg;
    } catch {
      return;
    }
    switch (m.type) {
      case 'hello':
        this.session = m.session;
        this.sessionError = false;
        for (const sym of this.tickSubs.keys()) this.send({ op: 'sub', id: sym, sym, mode: this.tickModes.get(sym) ?? 'quote' });
        for (const sym of this.depthSubs.keys()) this.send({ op: 'sub', id: sym + '#d', sym, mode: 'depth' });
        this.emit();
        break;
      case 'tick': {
        if (!Number.isFinite(m.ltp) || m.ltp <= 0) return;
        const set = this.tickSubs.get(m.sym);
        if (!set) return;
        let dVol = 0;
        if (m.vol !== undefined && Number.isFinite(m.vol)) {
          const prev = this.lastVol.get(m.sym);
          if (prev !== undefined && m.vol >= prev) dVol = m.vol - prev;
          this.lastVol.set(m.sym, m.vol); // a decrease = new session / reset: just re-baseline
        }
        const g = this.ticks[groupOfId(m.sym)];
        g.at = Date.now();
        g.ts = Number.isFinite(m.ts) ? m.ts : 0;
        this.symTicks.set(m.sym, { at: g.at, ts: g.ts });
        const t: IndiaTick = { sym: m.sym, ltp: m.ltp, ts: m.ts, dVol, cumVol: m.vol, o: m.o, h: m.h, l: m.l, pc: m.pc };
        for (const cb of [...set]) cb(t);
        break;
      }
      case 'pong':
        this.rttMs = Math.max(0, Date.now() - m.t);
        this.emit();
        break;
      case 'status':
      case 'error':
        if (m.type === 'status') this.hubFeed = m.feed;
        if (m.type === 'error' && (m.code === 'unlock_required' || m.code === 'login_required' || m.code === 'not_configured')) void this.refreshSession();
        if (m.type === 'error') for (const l of [...this.errorListeners]) l({ code: m.code, message: m.message, id: m.id });
        this.emit();
        break;
      case 'depth': {
        const set = this.depthSubs.get(m.sym);
        if (!set || set.size === 0) return;
        const conv = (rows: [number, number, number][]) => (Array.isArray(rows) ? rows : []).map((r) => ({ p: r[0], q: r[1] })).filter((l) => Number.isFinite(l.p) && l.p > 0 && Number.isFinite(l.q) && l.q > 0);
        const snap: DepthSnapshot = { t: Number.isFinite(m.ts) ? m.ts : Date.now(), bids: conv(m.bids), asks: conv(m.asks) };
        for (const cb of [...set]) cb(snap);
        break;
      }
    }
  }

  stop(): void {
    this.socket.close();
  }
}

export interface IndiaProviderOptions extends HubClientOptions {
  client?: HubClient;
  /**
   * 'fx' / 'us' / 'world' = that view of the same hub connection (its own status, symbols and market hours); default Indian markets.
   * US and world symbols come from the built-in list in shared/markets.ts (searched here, in the browser); prices and candles from the hub.
   */
  variant?: 'india' | 'fx' | 'us' | 'world';
  /** symbols this browser already looked up (skips one round trip when a chart opens); `null` = none. Default: this browser's localStorage. */
  symbolStore?: SymbolStore | null;
}

export class IndiaProvider implements MarketProvider {
  readonly id: 'india' | 'fx' | 'us' | 'world';
  readonly exactBars = false;
  /** the free feed (and a broker's history call) can take a second or more per request: draw from the newest bars first, the rest comes in behind */
  readonly firstBars = 400;
  readonly client: HubClient;
  private infoCache = new Map<string, SymbolInfo>();
  private readonly store: SymbolStore | null;
  private statusListeners = new Set<(s: FeedStatus) => void>();
  private cur: FeedStatus = { state: 'connecting', detail: 'Indian feed · idle', lastTickAt: 0 };
  private statusTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: IndiaProviderOptions = {}) {
    this.id = opts.variant ?? 'india';
    this.store = opts.symbolStore === undefined ? browserSymbolStore() : opts.symbolStore;
    this.client = opts.client ?? new HubClient(opts);
    if (this.id !== 'india') this.cur = { state: 'connecting', detail: `${this.id === 'fx' ? 'Forex' : this.id === 'us' ? 'US markets' : 'World markets'} · idle`, lastTickAt: 0 };
    this.client.onChange(() => this.recompute());
  }

  private get group(): MarketGroup {
    return this.id === 'india' ? 'in' : this.id;
  }

  /** a US / world symbol of the built-in list (or one typed in by hand) as the app's SymbolInfo */
  private marketInfo(m: MarketSymbol): SymbolInfo {
    const cached = this.infoCache.get(m.id);
    if (cached) return cached;
    const ex = MARKET_EXCHANGES[m.ex];
    const ses = m.session ?? ex.session;
    const info: SymbolInfo = {
      id: m.id,
      provider: m.ex === 'US' ? 'us' : 'world',
      ticker: m.ticker,
      name: m.custom ? `${m.ticker} · typed in` : m.name, // not in the built-in list: Yahoo confirms it when the chart opens
      exchange: m.ex,
      kind: m.kind,
      currency: ex.currency,
      tickSize: ex.tick,
      precision: Math.max(2, decimalsOf(ex.tick)),
      session: ses,
      tz: ses === 'fx24x5' ? 'UTC' : WORLD_SESSIONS[ses].tz,
      hasTrades: false,
      hasDepth: false, // the free feed has no order book
      tradesApprox: m.kind === 'stock', // volume comes with the quote, so the aggressor side can be ESTIMATED (an index has no volume)
      meta: { yahoo: m.y, ...(m.custom ? { custom: 1 } : {}) }, // custom: 1 = typed in by hand, not in the built-in list
    };
    this.infoCache.set(m.id, info);
    return info;
  }

  private toInfo(h: HubSymbol): SymbolInfo {
    // the free delayed feed has no order book, so the depth heatmap is only offered while a broker's feed is the source (cached per source,
    // so connecting or disconnecting a broker is picked up the next time the symbol is opened)
    const free = h.exchange !== 'FX' && this.client.session?.source === 'public';
    const key = free ? h.id + '|free' : h.id;
    const cached = this.infoCache.get(key);
    if (cached) return cached;
    const session = sessionOfExchange(h.exchange);
    const fx = h.exchange === 'FX';
    const info: SymbolInfo = {
      id: h.id,
      provider: fx ? 'fx' : 'india',
      ticker: h.ticker,
      name: h.name,
      exchange: h.exchange,
      kind: h.kind,
      currency: fx ? h.ticker.slice(3) : 'INR', // EURUSD is quoted in USD; gold (XAUUSD) in USD
      tickSize: h.tickSize,
      precision: Math.max(fx ? 3 : 2, decimalsOf(h.tickSize)),
      session,
      tz: fx ? 'UTC' : 'Asia/Kolkata',
      hasTrades: false, // no exchange trade feed: aggressor side is ESTIMATED from quote updates (tradesApprox)
      hasDepth: h.exchange === 'NSE' && h.kind === 'stock' && !free,
      tradesApprox: !fx, // forex has no volume at all, so there is nothing to estimate from
      meta: { token: h.token, ...contractMeta(h) },
    };
    this.infoCache.set(key, info);
    return info;
  }

  /** the hub's own answer to a search (Indian shares, indices, contracts / forex, by view) */
  private async hubSearch(query: string, limit: number): Promise<HubSymbol[]> {
    try {
      // each view asks only for its own kind, so the same pair never shows up twice in a mixed search
      const rows = await this.client.json<HubSymbol[]>(`/api/in/search?q=${encodeURIComponent(query)}&limit=${limit}&scope=${this.group}`);
      return rows.filter((r) => (r.exchange === 'FX') === (this.id === 'fx'));
    } catch {
      return [];
    }
  }

  async search(query: string, limit = 20): Promise<SymbolInfo[]> {
    if (this.group === 'us' || this.group === 'world') return searchMarkets(query, this.group, limit).map((m) => this.marketInfo(m)); // the list is built in: no network
    return (await this.hubSearch(query, limit)).map((r) => this.toInfo(r));
  }

  async resolve(id: string): Promise<SymbolInfo | null> {
    if (this.group === 'us' || this.group === 'world') {
      const m = marketSymbol(id);
      return m && groupOfId(m.id) === this.group ? this.marketInfo(m) : null;
    }
    const hit = this.infoCache.get(!id.startsWith('FX:') && this.client.session?.source === 'public' ? id + '|free' : id);
    if (hit) return hit;
    // remembered from an earlier visit (shares, indices, forex — never contracts): no round trip before the candles can be asked for
    const stored = this.store?.get(id);
    if (stored && ((stored.exchange === 'FX') === (this.id === 'fx'))) return this.toInfo(stored);
    const ticker = id.split(':')[1] ?? '';
    const h = (await this.hubSearch(ticker, 10)).find((r) => r.id === id);
    if (!h) return null;
    this.store?.put(h);
    return this.toInfo(h);
  }

  async history(sym: SymbolInfo, interval: Interval, req: HistoryRequest): Promise<Candle[]> {
    const to = req.before !== undefined ? req.before : Math.floor(Date.now() / 1000) + 3600;
    const perDay = Math.max(barsPerDay(sym.session, interval), 0.1);
    const spanDays = Math.ceil((req.limit / perDay) * 1.45) + 3;
    const from = to - spanDays * 86400;
    const q = `/api/in/candles?sym=${encodeURIComponent(sym.id)}&interval=${interval}&from=${Math.floor(from)}&to=${Math.floor(to)}`;
    const res = await this.client.json<CandlesResponse>(q);
    const cs = (res.candles as CandleRow[]).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
    let out = normalizeCandles(cs);
    if (req.before !== undefined) out = out.filter((c) => c.t < req.before!);
    return out.slice(-req.limit);
  }

  async referencePrice(sym: SymbolInfo): Promise<number | null> {
    try {
      const r = await this.client.json<{ ltp: number }>(`/api/in/quote?sym=${encodeURIComponent(sym.id)}`);
      return Number.isFinite(r.ltp) && r.ltp > 0 ? r.ltp : null;
    } catch {
      return null;
    }
  }

  subscribeBars(sym: SymbolInfo, interval: Interval, cb: (u: BarUpdate) => void): Unsubscribe {
    const lb = new LiveBar(sym.session, interval);
    this.startStatusTimer();
    const off = this.client.subscribeTicks(sym.id, (t) => {
      const r = lb.push(t.ltp, t.ts, t.dVol);
      if (r) cb({ candle: r.candle, isNew: r.isNew, partial: true });
    });
    return () => {
      off();
      this.maybeStopTimer();
    };
  }

  subscribeQuote(sym: SymbolInfo, cb: (q: Quote) => void): Unsubscribe {
    this.startStatusTimer();
    const off = this.client.subscribeTicks(sym.id, (t) => {
      cb({ sym: sym.id, last: t.ltp, ts: t.ts, rx: Date.now(), prevClose: t.pc, open: t.o, high: t.h, low: t.l, volume: t.cumVol });
    });
    return () => {
      off();
      this.maybeStopTimer();
    };
  }

  /**
   * ESTIMATED trades: the broker sends quote snapshots (last price + cumulative volume), not individual trades. Volume that
   * appeared between two snapshots is assigned to one side by the tick rule (see TickRuleClassifier). Every trade has approx:true.
   */
  subscribeTrades(sym: SymbolInfo, cb: (t: Trade) => void): Unsubscribe {
    const clf = new TickRuleClassifier();
    this.startStatusTimer();
    const off = this.client.subscribeTicks(sym.id, (t) => {
      if (t.cumVol === undefined) return;
      const tr = clf.push(t.ltp, t.cumVol, t.ts);
      if (tr) cb(tr);
    });
    return () => {
      off();
      this.maybeStopTimer();
    };
  }

  subscribeDepth(sym: SymbolInfo, cb: (d: DepthSnapshot) => void): Unsubscribe {
    return this.client.subscribeDepth(sym.id, cb);
  }

  private startStatusTimer(): void {
    if (this.statusTimer) return;
    this.statusTimer = setInterval(() => this.recompute(), 1000);
  }

  private maybeStopTimer(): void {
    if (this.client.subscriptionCountOf(this.group) === 0 && this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
    this.recompute();
  }

  /**
   * US / world: each symbol has its own exchange hours, so its feed state is worked out from ITS session and ITS newest price — a closed
   * Tokyo chart says CLOSED while London is still ticking. (Indian and forex symbols share one state: `status()`.)
   */
  statusFor(sym: SymbolInfo): FeedStatus {
    const g = this.group;
    if (g !== 'us' && g !== 'world') return this.cur;
    const tk = this.client.tickOf(sym.id);
    return computeIndiaStatus({
      session: this.client.session,
      sessionError: this.client.sessionError,
      socket: this.client.socketState,
      now: Date.now(),
      lastTickAt: tk?.at ?? 0,
      lastTickTs: tk?.ts ?? 0,
      hubFeed: this.client.hubFeed,
      rttMs: this.client.rttMs,
      subs: this.client.isSubscribed(sym.id) ? 1 : 0,
      session24: 'nse',
      group: g,
      sessions: [sym.session],
    });
  }

  private recompute(): void {
    const g = this.group;
    const tk = this.client.ticks[g];
    const s = computeIndiaStatus({
      session: this.client.session,
      sessionError: this.client.sessionError,
      socket: this.client.socketState,
      now: Date.now(),
      lastTickAt: tk.at,
      lastTickTs: tk.ts,
      hubFeed: this.client.hubFeed,
      rttMs: this.client.rttMs,
      subs: this.client.subscriptionCountOf(g),
      session24: 'nse',
      group: g,
      sessions: g === 'us' || g === 'world' ? this.client.sessionsOf(g) : undefined,
    });
    if (s.state === this.cur.state && s.detail === this.cur.detail) return;
    this.cur = s;
    for (const l of [...this.statusListeners]) l(s);
  }

  onStatus(cb: (s: FeedStatus) => void): Unsubscribe {
    this.statusListeners.add(cb);
    cb(this.cur);
    return () => this.statusListeners.delete(cb);
  }

  status(): FeedStatus {
    return this.cur;
  }
}
