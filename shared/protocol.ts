// Wire protocol between the browser and the HD Chart "feed hub" server (Indian markets, forex, US and world markets).
// Crypto does NOT use the hub — browsers talk to exchange WebSockets directly.
// Symbol ids look like "NSE:RELIANCE", "NSE:NIFTY", "BSE:SENSEX", "FX:EURUSD", "US:AAPL", "LSE:SHEL" (see shared/markets.ts).

import type { MarketCode } from './markets';

export type HubMode = 'owner' | 'user' | 'none';
// owner = hub holds one broker session (env credentials) shared with unlocked visitors
// user  = each visitor connects their own Angel One account via Publisher Login
// none  = Indian live data not configured

export type HubFeedState = 'ready' | 'login_required' | 'unlock_required' | 'error' | 'not_configured';

// ---- "bring your own broker" (personal sessions) ----
export type BrokerId = 'angel' | 'upstox' | 'kotak' | 'groww';

/** One input of a broker's connect form. The server publishes the list, so the browser never hard-codes a broker. */
export interface FieldSpec {
  key: string;
  label: string;
  /** text = identifier (mobile, client code…); secret = password-style box; totp = authenticator code OR its secret key */
  kind: 'text' | 'secret' | 'totp';
  required: boolean;
  placeholder?: string;
  help: string;
  /** regular-expression source the value must match (checked in the browser and again on the server) */
  pattern?: string;
  maxLen?: number;
  /**
   * browser = never sent to the server (a TOTP secret is turned into a 6-digit code first);
   * server = sent to the hub over your connection and kept in the hub's memory only, never written to disk or logs.
   */
  stays: 'browser' | 'server';
  inputMode?: 'text' | 'numeric';
}

export interface BrokerInfo {
  id: BrokerId;
  name: string;
  tagline: string;
  fields: FieldSpec[];
  /** at least one of these field keys must be filled (Groww: authenticator code or API secret) */
  anyOf?: string[];
  /** where to find each value, in order */
  steps: string[];
  /** plain statement of price / plan requirement */
  cost: string;
  feed: 'stream' | 'polled';
  feedNote: string;
  /** how long one login lasts */
  loginLife: string;
  docsUrl: string;
  /** docs = written from the broker's published docs/SDK but never run against a live account here; none = not even that */
  verified: 'docs' | 'none';
  caveats: string[];
}

export interface ConnectRequest {
  broker: BrokerId;
  fields: Record<string, string>;
  /** optional user-chosen label for distinguishing multiple accounts of the same broker (e.g. "Main", "HUF") */
  alias?: string;
  /** 'daily' = one-time 6-digit TOTP (valid until next morning); 'auto' = browser-derived from saved authenticator secret */
  loginMode?: 'daily' | 'auto';
}

export interface ConnectedInfo {
  /** server-generated opaque public account id (distinct from the HttpOnly session cookie secret) */
  id?: string;
  broker: BrokerId;
  name: string;
  /** short, secret-free description, e.g. "Kotak Neo · ABC12" or "Kotak Neo · Main" */
  label: string;
  /** optional user nickname */
  alias?: string;
  /** 'daily' = logged in with 6-digit TOTP for today only; 'auto' = auto-login using saved authenticator secret */
  loginMode?: 'daily' | 'auto';
  /** true for the account currently feeding live market data / charts */
  active?: boolean;
  /** true when order placement is supported for this broker adapter */
  tradeSupported?: boolean;
  /** UNIX ms when this login is known to end, if the broker says */
  expiresAt?: number;
  /** 'stream' = broker pushes every tick; 'polled' = prices are asked for every second or so (near-live) */
  feed?: 'stream' | 'polled';
  feedNote?: string;
}

export interface SessionInfo {
  mode: HubMode;
  feed: HubFeedState;
  /** shared-feed access code required (owner mode) */
  needsCode: boolean;
  /** URL to start Publisher Login (user mode) */
  loginUrl?: string;
  /** NSE regular session currently open (Mon–Fri 09:15–15:30 IST; holidays are NOT modelled) */
  marketOpen: boolean;
  serverTime: number;
  /** human-readable problem, if feed === 'error' */
  message?: string;
  /** true when the upstream is the built-in MOCK broker (dev/test). Never real prices; UI must label it SIMULATED. */
  mock?: boolean;
  /** visitors may connect their own broker account (POST /api/in/connect) */
  personalLogin?: boolean;
  /** the broker this browser is connected to right now (primary feed account) */
  connected?: ConnectedInfo;
  /** all broker accounts connected in this browser session (primary feed account first) */
  accounts?: ConnectedInfo[];
  /** this server also offers the free, delayed public feed (no login). Forex always comes from it. */
  public?: PublicFeedInfo;
  /** 'public' = this browser's Indian prices come from the free delayed feed (no broker connected) */
  source?: 'public';
  /** when source is 'public': why the broker-grade live feed is not in use (login_required, unlock_required, not_configured, error) */
  live?: HubFeedState;
}

/** The free delayed source — shown to the visitor so they know what they are looking at. */
export interface PublicFeedInfo {
  id: 'yahoo';
  name: string;
  /** Yahoo's web API is unofficial: no contract, may change or block without notice, personal use only */
  unofficial: true;
  note: string;
}

export interface HubSymbol {
  /** "NSE:RELIANCE" */
  id: string;
  ticker: string;
  name: string;
  exchange: 'NSE' | 'BSE' | 'NFO' | 'BFO' | 'MCX' | 'CDS' | 'FX' | MarketCode;
  kind: 'stock' | 'index' | 'future' | 'option' | 'forex';
  token: string;
  tickSize: number;
  /** futures and options: shares (or index units) in one lot */
  lotSize?: number;
  /** futures and options only — what the contract is on, when it ends and (options) its strike and side */
  deriv?: ContractInfo;
}

/** The structured identity of a futures / options contract. The symbol id ("NFO:NIFTY30DEC2524000CE") is built from it, the same way for every broker. */
export interface ContractInfo {
  /** "NIFTY", "RELIANCE", "M&M" */
  underlying: string;
  /** last trading day, IST: "2025-12-30" */
  expiry: string;
  /** options only */
  strike?: number;
  /** options only: CE = call, PE = put */
  right?: 'CE' | 'PE';
}

// ---- futures & options browsing (GET /api/in/fno/*) ----

/** One underlying that has futures / options (the first list of the option chain). */
export interface FnoUnderlying {
  name: string;
  kind: 'index' | 'stock';
  /** the symbol id of the cash market it is quoted in ("NSE:NIFTY"), when the broker lists it — its price finds the at-the-money strike */
  spot?: string;
  lotSize?: number;
  /** how many future expiry dates are listed */
  expiries: number;
}

export interface ChainLeg {
  /** the contract's symbol id */
  id: string;
  lot: number;
  tick: number;
}

export interface ChainRow {
  strike: number;
  ce?: ChainLeg;
  pe?: ChainLeg;
}

export interface FnoChain {
  underlying: string;
  kind: 'index' | 'stock';
  spot?: string;
  /** this chain's expiry, "2025-12-30" */
  expiry: string;
  /** every listed expiry of this underlying, nearest first */
  expiries: string[];
  /** the future of this expiry, if one exists (stock and index monthlies have one; weekly index expiries do not) */
  fut?: ChainLeg;
  /** every strike, lowest first */
  rows: ChainRow[];
}

// ---- open interest (GET /api/in/fno/oi) ----

/** One contract's open interest, in shares (lots × lot size), as the broker reports it. */
export interface OiLeg {
  oi: number;
  /** open interest at the previous close, when the broker says — the change in OI is `oi - prev` */
  prev?: number;
  /** the contract's last price and today's traded quantity, when the same answer carried them (buildup labels use the price change) */
  ltp?: number;
  /** price at the previous close */
  pc?: number;
  vol?: number;
}

export interface OiRow {
  strike: number;
  ce?: OiLeg;
  pe?: OiLeg;
}

export interface FnoOi {
  underlying: string;
  expiry: string;
  broker: BrokerId;
  /** when the hub read it (UNIX ms) */
  at: number;
  /** the future of this expiry */
  fut?: OiLeg;
  /** only the strikes that were asked for and answered, lowest first */
  rows: OiRow[];
  /** true when only the strikes nearest the money were asked for (the broker's request limits) */
  partial?: boolean;
  /** at least one contract came with a baseline OI (broker's previous close or hub's session baseline), so "change in OI" can be shown */
  hasPrev: boolean;
  /** where `prev` came from: the broker's previous close ('broker') or this hub's first snapshot today ('session') */
  prevSource?: 'broker' | 'session';
  /** true when some strikes are still missing `prev` (e.g. background previous-close OI sync is still in progress) */
  prevPartial?: boolean;
  /** UNIX ms when the hub captured the intraday baseline (present when prevSource === 'session') */
  baselineAt?: number;
}

/** [t(sec), o, h, l, c, v] */
export type CandleRow = [number, number, number, number, number, number];

export interface CandlesResponse {
  sym: string;
  interval: string;
  candles: CandleRow[];
  /** true if the requested range could not be fully served (rate limit / API window) */
  partial?: boolean;
}

export interface QuoteResponse {
  sym: string;
  ltp: number;
  ts: number;
}

// ---- client -> server (WebSocket /ws) ----
export type ClientMsg =
  | { op: 'sub'; id: string; sym: string; mode: 'ltp' | 'quote' | 'depth' }
  | { op: 'unsub'; id: string }
  | { op: 'ping'; t: number };

// ---- server -> client ----
export type ServerMsg =
  | { type: 'hello'; session: SessionInfo }
  | {
      type: 'tick';
      sym: string;
      /** last traded price (rupees) */
      ltp: number;
      /** exchange timestamp, UNIX ms */
      ts: number;
      /** cumulative day volume (quote/snap modes) */
      vol?: number;
      lastQty?: number;
      o?: number;
      h?: number;
      l?: number;
      /** previous close */
      pc?: number;
      avg?: number;
    }
  | {
      type: 'depth';
      sym: string;
      ts: number;
      /** [price, qty, orders] best first */
      bids: [number, number, number][];
      asks: [number, number, number][];
    }
  | { type: 'status'; feed: 'connected' | 'reconnecting' | 'down' | 'market_closed'; detail?: string }
  | { type: 'error'; code: string; message: string; id?: string }
  | { type: 'pong'; t: number; serverTime: number };

export const HUB_WS_PATH = '/ws';

// ------------------------------------------------------------------------------------------------ placing orders (HTTP, /api/in/trade/*)
// Everything here is secret-free: the proxy's username / password and the broker tokens never leave the hub.

export type TradeSide = 'BUY' | 'SELL';
export type TradeProduct = 'INTRADAY' | 'DELIVERY';

/** A limit order. Market orders are not offered: brokers refuse them for API orders. */
export interface OrderRequest {
  /** "NSE:RELIANCE" */
  sym: string;
  side: TradeSide;
  /** whole shares */
  qty: number;
  /** limit price, rupees */
  price: number;
  product: TradeProduct;
}

export type OrderState = 'open' | 'partial' | 'filled' | 'cancelled' | 'rejected' | 'unknown';

export interface BrokerOrder {
  id: string;
  /** the broker's own trading symbol, e.g. "RELIANCE-EQ" */
  ticker: string;
  side?: TradeSide;
  qty: number;
  price: number;
  filled: number;
  state: OrderState;
  text?: string;
  /** UNIX ms, if the broker gave a usable time */
  time?: number;
}

export interface BrokerPosition {
  ticker: string;
  /** net quantity; negative = short */
  qty: number;
  avgPrice: number;
  ltp?: number;
  pnl?: number;
  product?: string;
  /** HD Chart canonical symbol id ("NFO:NIFTY29DEC2626400CE"), enriched server-side from the broker's master list */
  sym?: string;
  /** contract lot size (e.g. 65 for NIFTY, 30 for BANKNIFTY, 120 for MIDCPNIFTY) when resolved */
  lotSize?: number;
  /** ISO expiry date ("2026-12-29") for derivatives when resolved */
  expiry?: string;
}

/** The static-IP proxy, as far as the browser may know: never the username or password. */
export interface ProxyInfo {
  /** "proxy.example.com:8080" */
  host: string;
  scheme: 'http' | 'https';
  login: boolean;
}

export interface EgressResult {
  ok: boolean;
  /** the IP the internet sees this hub as when no proxy is used */
  direct?: string;
  /** the IP the internet sees through the proxy: register THIS one with the broker */
  viaProxy?: string;
  same: boolean;
  message: string;
}

/** "Which IP would my orders leave from if I use no proxy?" — what the internet sees this hub as (the DEFAULT IP) */
export interface DefaultIpInfo {
  /** the hub's public IP as an IP-echo service sees it; missing when it could not be read just now */
  ip?: string;
  /** the server operator lets orders leave from this IP (TRADE_ALLOW_DIRECT=1). Without that, only a visitor's own static-IP proxy sends orders. */
  allowed: boolean;
  message: string;
}

export interface TradeStatus {
  /** server-generated opaque public account id this status belongs to */
  accountId?: string;
  /** display label of the broker account this status belongs to */
  label?: string;
  /** the server operator switched order placing on (TRADING_ENABLED=1) */
  enabled: boolean;
  /** this broker's order code exists */
  supported: boolean;
  broker: BrokerId;
  /** broker-specific warning shown with the controls (e.g. a read-only token cannot place orders) */
  note?: string;
  proxy?: ProxyInfo & { ip?: string; checkedAt?: number };
  /** orders may leave from this server's own IP (the operator allows it) */
  allowDirect: boolean;
  /** the network side is ready: proxy checked, or direct allowed */
  networkReady: boolean;
  networkMessage?: string;
  /** live orders are armed (the visitor confirmed) */
  armed: boolean;
  armedUntil?: number;
  limits: { maxQty: number; maxValue: number; priceBandPct: number; ordersPerMin: number; fno?: { enabled: boolean; maxLots: number; priceBandPct: number } };
  /** always true: no broker's order code has been run against a live account by its author */
  unverified: true;
}

export interface TradeCheckItem {
  name: string;
  ok: boolean;
  note: string;
}

export interface TradeCheckResult {
  /** nothing was sent */
  sent: false;
  ok: boolean;
  checks: TradeCheckItem[];
  /** exactly what would go to the broker, secrets removed */
  request?: { method: string; url: string; headers: string[]; body: Record<string, unknown> };
  lastPrice?: number;
}

export interface TradePlaced {
  orderId: string;
  broker: BrokerId;
  /** the IP the broker saw, when known */
  fromIp?: string;
}
