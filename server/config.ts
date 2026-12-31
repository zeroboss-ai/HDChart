// Hub configuration. Everything comes from environment variables (no secrets in the repo); `loadConfig(env)` validates
// them and returns one immutable-ish object. Tests pass `overrides` to shrink timers.
//
// ENVIRONMENT VARIABLES (see also server/ENV.md)
//   PORT                       listen port                                            default 8787
//   HOST                       bind address                                           default 0.0.0.0
//   -- mode "owner": the hub holds one Angel One session shared with visitors (all four required) --
//   ANGEL_API_KEY              SmartAPI key
//   ANGEL_CLIENT_CODE          Angel One client code
//   ANGEL_PIN                  Angel One login PIN/password
//   ANGEL_TOTP_SECRET          base32 TOTP seed (the key shown when enabling authenticator-app TOTP)
//   SHARED_FEED_CODE           optional: visitors must POST /api/in/unlock {code} first
//   COOKIE_SECRET              optional: HMAC key for the unlock cookie (default: derived from the owner credentials)
//   -- mode "user": each visitor logs in with their own Angel One account (Publisher Login) --
//   ANGEL_PUBLISHER_API_KEY    Publisher Login API key
//   PUBLIC_BASE_URL            public https URL of the hub, e.g. https://hub.example.com (used for the redirect + Secure cookies)
//   ANGEL_PUBLISHER_LOGIN_URL  optional override of the Publisher Login page
//   -- endpoints (the mock broker overrides these) --
//   ANGEL_BASE_URL             default https://apiconnect.angelone.in
//   ANGEL_WS_URL               default wss://smartapisocket.angelone.in/smart-stream
//   ANGEL_MOCK                 "1" marks SessionInfo.mock = true (set by the mock launcher only)
//   -- personal broker logins ("bring your own broker": Upstox, Kotak Neo, Groww, Angel One) --
//   PERSONAL_LOGIN             "0" turns visitor broker logins off (default on)
//   UPSTOX_API_BASE / UPSTOX_ASSETS_BASE      default https://api.upstox.com / https://assets.upstox.com
//   KOTAK_SESSION_BASE / KOTAK_CONFIG_URL / KOTAK_FEED_URL   defaults from Kotak's official SDK
//   GROWW_API_BASE / GROWW_INSTRUMENTS_URL    default https://api.groww.in / https://growwapi-assets.groww.in/instruments/instrument.csv
//   -- free delayed public feed (Yahoo Finance's unofficial web API; no login; NSE/BSE ~15 min behind, forex) --
//   DELAYED_FEED               "0" turns the public delayed feed off (default on)
//   YAHOO_BASE_URL             default https://query1.finance.yahoo.com
//   DELAYED_POLL_MS            how often each watched symbol is asked for (default 15000, 5000–600000; slower when many symbols are watched)
//   DELAYED_MAX_SYMBOLS        most symbols watched at once across all visitors (default 60, 1–200)
//   -- placing orders (OFF unless you switch it on; see server/ENV.md "Trading") --
//   TRADING_ENABLED            "1" lets visitors send real orders through their own broker login (default off)
//   TRADE_ALLOW_DIRECT         "1" lets orders leave from THIS server's own IP (only if this server has the static IP your broker knows)
//   TRADE_ALLOW_PRIVATE_PROXY  "1" lets a visitor's proxy address be a private / loopback one (tests and local setups only)
//   IP_ECHO_URL                what answers "which IP do you see me as" (default https://api.ipify.org?format=json)
//   TRADE_MAX_QTY / TRADE_MAX_VALUE   largest order: shares (default 500) and rupees (default 100000)
//   TRADE_PRICE_BAND_PCT       a limit price further than this % from the last price is refused (default 10)
//   TRADE_ALLOW_FNO            "0" turns option orders off (default on); TRADE_MAX_LOTS most lots per option order (default 10);
//                              TRADE_FNO_PRICE_BAND_PCT the price band for options (default 30)
//   TRADE_ORDERS_PER_MIN       orders per visitor per minute (default 10)
//   TRADE_ARM_MINUTES          how long "live trading" stays armed after the visitor arms it (default 60)
//   -- web / security --
//   ALLOWED_ORIGINS            comma list of extra allowed browser origins (CORS + WS Origin check); default: same origin only
//   TRUST_PROXY                number of reverse proxies in front of the hub (default 0); "true" = 1
//   COOKIE_SAMESITE            lax (default) | strict | none (none needs https and is for a cross-site client)
//   DIST_DIR                   built client to serve                                  default ./dist
//   -- instrument master --
//   INSTRUMENT_MASTER_URL      default https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json
//   INSTRUMENT_MASTER_FILE     read the master from a local file instead of downloading
//   DATA_DIR                   cache directory (instrument-master.json)               default ./data
//   -- limits --
//   ANGEL_MAX_DAYS_JSON        override of the per-interval getCandleData day limits, e.g. {"1m":15}
//   ANGEL_RPS                  REST requests per second to Angel (default 2)
//   ANGEL_BURST                REST burst size (default 3)
//   ANGEL_SUB_LIMIT            max upstream (token, mode) subscriptions per broker session (default 900)
//   ANGEL_CLIENT_LOCAL_IP / ANGEL_CLIENT_PUBLIC_IP / ANGEL_MAC   placeholder X-ClientLocalIP / X-ClientPublicIP / X-MACAddress
//   ANGEL_WS_AUTH_BEARER       "1" sends "Authorization: Bearer <jwt>" on the WS upgrade (default: raw jwt)  UNVERIFIED which one Angel wants

import type { HubMode } from '../shared/protocol';
import { parseMaxDays } from './angel/limits';
import { base32Decode } from './totp';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export const DEFAULT_INSTRUMENT_MASTER_URL = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
// UNVERIFIED: recalled Publisher Login URL
export const DEFAULT_PUBLISHER_LOGIN_URL = 'https://smartapi.angelbroking.com/publisher-login/';

export interface HubTiming {
  unsubDebounceMs: number;
  upstreamPingMs: number;
  upstreamDeadMs: number;
  reconnectMinMs: number;
  reconnectMaxMs: number;
  reconnectHealthyMs: number;
  loginMinGapMs: number;
  loginBackoffMaxMs: number;
  reloginEveryMs: number;
  restTimeoutMs: number;
  candleRetries: number;
  candleRetryBaseMs: number;
  candleLiveTtlMs: number;
  candleHistTtlMs: number;
  /** how many chunks of one chart's history are fetched at the same time (the broker's own pacing still sets the real rate) */
  candleConcurrency: number;
  quoteTtlMs: number;
  /** how long one open-interest snapshot of a chain is reused (open interest moves slowly; the broker's pace is the limit) */
  oiTtlMs: number;
  maxCandleChunks: number;
  candleBudgetMs: number;
  userSessionTtlMs: number;
  userUpstreamGraceMs: number;
  unlockTtlMs: number;
  oauthTtlMs: number;
  slowHighBytes: number;
  slowLowBytes: number;
  clientPingMs: number;
  marketCheckMs: number;
  instrumentRefreshMs: number;
  instrumentTimeoutMs: number;
  /** how long a visitor's own broker session may live at most */
  personalSessionTtlMs: number;
  /** a polled broker (Groww) asks for prices this often */
  pollMs: number;
  /** how long public instrument lists are reused before downloading again */
  masterMaxAgeMs: number;
}

export interface HubLimits {
  socketsPerIp: number;
  httpPerMin: number;
  staticPerMin: number;
  unlockPerMin: number;
  unlockGlobalFailPerMin: number;
  maxSockets: number;
  maxSubsPerSocket: number;
  maxMsgBytes: number;
  maxBodyBytes: number;
  /** client messages per second per socket (token bucket; burst = 2x) */
  msgPerSec: number;
  maxUserSessions: number;
  maxPersonalSessions: number;
  /** connect attempts per IP per minute */
  connectPerMin: number;
  /** connect attempts per broker account (hashed) per 10 minutes — protects the account from being locked out by guessing */
  connectPerAccount10Min: number;
}

export interface TradeConfig {
  enabled: boolean;
  allowDirect: boolean;
  allowPrivateProxy: boolean;
  ipEchoUrl: string;
  maxQty: number;
  maxValue: number;
  priceBandPct: number;
  /** option orders (index and share options): on unless the operator turns them off */
  allowFno: boolean;
  /** most lots in one option order */
  maxLots: number;
  /** options move fast, so their price band is wider than a share's */
  fnoPriceBandPct: number;
  ordersPerMin: number;
  armMinutes: number;
  /** one order call (place / cancel / list) */
  timeoutMs: number;
}

export interface HubConfig {
  port: number;
  host: string;
  mode: HubMode;
  owner?: { apiKey: string; clientCode: string; pin: string; totpSecret: string };
  publisher?: { apiKey: string; loginUrl: string };
  publicBaseUrl?: string;
  secureCookies: boolean;
  sameSite: 'Lax' | 'Strict' | 'None';
  cookieSecret?: string;
  sharedFeedCode?: string;
  angel: {
    baseUrl: string;
    wsUrl: string;
    clientLocalIp: string;
    clientPublicIp: string;
    mac: string;
    wsBearer: boolean;
  };
  mock: boolean;
  /** visitors may connect their own broker account */
  personalLogin: boolean;
  brokers: {
    upstox: { apiBase: string; assetsBase: string };
    kotak: { sessionBase: string; configUrl: string; feedUrl: string };
    groww: { apiBase: string; instrumentsUrl: string };
  };
  /** the free delayed public feed (Yahoo Finance's unofficial web API) */
  delayed: { enabled: boolean; baseUrl: string; pollMs: number; maxWatched: number; spreadMs: number };
  /** sending orders to the visitor's broker (off by default) */
  trade: TradeConfig;
  allowedOrigins: string[];
  trustProxy: number;
  distDir: string;
  dataDir: string;
  instrumentMasterUrl: string;
  instrumentMasterFile?: string;
  maxDays: Record<string, number>;
  rps: number;
  burst: number;
  subLimit: number;
  timing: HubTiming;
  limits: HubLimits;
  /** non-fatal configuration problems (names only, never values) */
  warnings: string[];
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type HubConfigOverrides = DeepPartial<HubConfig>;

const MIN = 60_000;
const HOUR = 60 * MIN;

export const DEFAULT_TIMING: HubTiming = {
  unsubDebounceMs: 5_000,
  upstreamPingMs: 10_000,
  upstreamDeadMs: 25_000,
  reconnectMinMs: 1_000,
  reconnectMaxMs: 30_000,
  reconnectHealthyMs: 60_000,
  loginMinGapMs: 30_000,
  loginBackoffMaxMs: 10 * MIN,
  reloginEveryMs: 6 * HOUR,
  restTimeoutMs: 20_000,
  candleRetries: 4,
  candleRetryBaseMs: 800,
  candleLiveTtlMs: 20_000,
  candleHistTtlMs: 6 * HOUR,
  candleConcurrency: 3,
  quoteTtlMs: 5_000,
  oiTtlMs: 15_000,
  maxCandleChunks: 40,
  candleBudgetMs: 90_000,
  userSessionTtlMs: 8 * HOUR,
  userUpstreamGraceMs: 60_000,
  unlockTtlMs: 7 * 24 * HOUR,
  oauthTtlMs: 10 * MIN,
  slowHighBytes: 1024 * 1024,
  slowLowBytes: 256 * 1024,
  clientPingMs: 30_000,
  marketCheckMs: 15_000,
  instrumentRefreshMs: 24 * HOUR,
  instrumentTimeoutMs: 30_000,
  personalSessionTtlMs: 24 * HOUR,
  pollMs: 1_500,
  masterMaxAgeMs: 12 * HOUR,
};

export const DEFAULT_LIMITS: HubLimits = {
  socketsPerIp: 20,
  httpPerMin: 120,
  staticPerMin: 600,
  unlockPerMin: 10,
  unlockGlobalFailPerMin: 60,
  maxSockets: 1000,
  maxSubsPerSocket: 250,
  maxMsgBytes: 4096,
  maxBodyBytes: 4096,
  msgPerSec: 50,
  maxUserSessions: 100,
  maxPersonalSessions: 60,
  connectPerMin: 6,
  connectPerAccount10Min: 5,
};

function str(env: NodeJS.ProcessEnv, k: string): string | undefined {
  const v = env[k];
  if (v === undefined) return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}

function int(env: NodeJS.ProcessEnv, k: string, def: number, min: number, max: number): number {
  const v = str(env, k);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${k} must be an integer between ${min} and ${max}`);
  return n;
}

function num(env: NodeJS.ProcessEnv, k: string, def: number, min: number, max: number): number {
  const v = str(env, k);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ConfigError(`${k} must be a number between ${min} and ${max}`);
  return n;
}

const flag = (env: NodeJS.ProcessEnv, k: string): boolean => /^(1|true|yes|on)$/i.test(str(env, k) ?? '');

function parseUrl(k: string, v: string, protocols: string[]): URL {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`${k} is not a valid URL`);
  }
  if (!protocols.includes(u.protocol)) throw new ConfigError(`${k} must use ${protocols.join(' or ')}`);
  return u;
}

function merge<T extends object>(base: T, over: object | undefined): T {
  if (!over) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    const cur = out[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)) out[k] = merge(cur as object, v as object);
    else out[k] = v;
  }
  return out as T;
}

function maxDaysFromEnv(json: string | undefined): Record<string, number> {
  try {
    return parseMaxDays(json);
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides?: HubConfigOverrides): HubConfig {
  const warnings: string[] = [];

  const ownerVars = ['ANGEL_API_KEY', 'ANGEL_CLIENT_CODE', 'ANGEL_PIN', 'ANGEL_TOTP_SECRET'] as const;
  const ownerPresent = ownerVars.filter((k) => str(env, k) !== undefined);
  const ownerComplete = ownerPresent.length === ownerVars.length;
  if (ownerPresent.length > 0 && !ownerComplete) {
    warnings.push(`owner credentials incomplete (missing: ${ownerVars.filter((k) => !ownerPresent.includes(k)).join(', ')}) — owner mode disabled`);
  }

  const publicBase = str(env, 'PUBLIC_BASE_URL');
  let publicBaseUrl: string | undefined;
  if (publicBase) publicBaseUrl = parseUrl('PUBLIC_BASE_URL', publicBase, ['http:', 'https:']).origin;
  const pubKey = str(env, 'ANGEL_PUBLISHER_API_KEY');
  if (pubKey && !publicBaseUrl) warnings.push('ANGEL_PUBLISHER_API_KEY set but PUBLIC_BASE_URL missing — user mode disabled');
  if (!pubKey && publicBaseUrl && !ownerComplete) warnings.push('PUBLIC_BASE_URL set but ANGEL_PUBLISHER_API_KEY missing');

  let mode: HubMode = 'none';
  if (ownerComplete) mode = 'owner';
  else if (pubKey && publicBaseUrl) mode = 'user';
  if (ownerComplete && pubKey) warnings.push('both owner and publisher settings present — owner mode wins, publisher login ignored');

  let owner: HubConfig['owner'];
  if (mode === 'owner') {
    const totpSecret = str(env, 'ANGEL_TOTP_SECRET')!;
    try {
      base32Decode(totpSecret);
    } catch {
      throw new ConfigError('ANGEL_TOTP_SECRET is not valid base32');
    }
    owner = { apiKey: str(env, 'ANGEL_API_KEY')!, clientCode: str(env, 'ANGEL_CLIENT_CODE')!, pin: str(env, 'ANGEL_PIN')!, totpSecret };
  }
  const publisher = mode === 'user' ? { apiKey: pubKey!, loginUrl: str(env, 'ANGEL_PUBLISHER_LOGIN_URL') ?? DEFAULT_PUBLISHER_LOGIN_URL } : undefined;
  if (publisher) parseUrl('ANGEL_PUBLISHER_LOGIN_URL', publisher.loginUrl, ['https:', 'http:']);

  const sharedFeedCode = str(env, 'SHARED_FEED_CODE');
  if (sharedFeedCode && mode !== 'owner') warnings.push('SHARED_FEED_CODE is only used in owner mode — ignored');
  if (sharedFeedCode && sharedFeedCode.length < 8) warnings.push('SHARED_FEED_CODE is short (< 8 chars) — use a long random code, the unlock endpoint can be brute-forced slowly');

  const baseUrl = parseUrl('ANGEL_BASE_URL', str(env, 'ANGEL_BASE_URL') ?? 'https://apiconnect.angelone.in', ['https:', 'http:']).origin;
  const wsUrl = parseUrl('ANGEL_WS_URL', str(env, 'ANGEL_WS_URL') ?? 'wss://smartapisocket.angelone.in/smart-stream', ['wss:', 'ws:']).toString();
  const mock = flag(env, 'ANGEL_MOCK');
  const isDefaultHost = /(^|\.)(angelone\.in|angelbroking\.com)$/.test(new URL(baseUrl).hostname);
  if (!isDefaultHost && !mock) warnings.push('ANGEL_BASE_URL points to a non-Angel host but ANGEL_MOCK is not set — prices would not be labelled SIMULATED');

  const allowedOrigins: string[] = [];
  for (const o of (str(env, 'ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (o === '*') throw new ConfigError('ALLOWED_ORIGINS must list explicit origins, "*" is not allowed (cookies are used)');
    allowedOrigins.push(parseUrl('ALLOWED_ORIGINS', o, ['http:', 'https:']).origin);
  }

  const tp = str(env, 'TRUST_PROXY');
  let trustProxy = 0;
  if (tp !== undefined && !/^(false|no|off)$/i.test(tp)) trustProxy = /^(true|yes|on)$/i.test(tp) ? 1 : int(env, 'TRUST_PROXY', 0, 0, 10);

  const ss = (str(env, 'COOKIE_SAMESITE') ?? 'lax').toLowerCase();
  if (!['lax', 'strict', 'none'].includes(ss)) throw new ConfigError('COOKIE_SAMESITE must be lax, strict or none');
  const sameSite = ss === 'none' ? 'None' : ss === 'strict' ? 'Strict' : 'Lax';
  const secureCookies = publicBaseUrl ? publicBaseUrl.startsWith('https:') : false;
  if (sameSite === 'None' && !secureCookies) warnings.push('COOKIE_SAMESITE=none requires an https PUBLIC_BASE_URL; browsers will reject the cookies otherwise');

  const cfg: HubConfig = {
    port: int(env, 'PORT', 8787, 0, 65535),
    host: str(env, 'HOST') ?? '0.0.0.0',
    mode,
    owner,
    publisher,
    publicBaseUrl,
    secureCookies,
    sameSite,
    cookieSecret: str(env, 'COOKIE_SECRET'),
    sharedFeedCode: mode === 'owner' ? sharedFeedCode : undefined,
    angel: {
      baseUrl,
      wsUrl,
      clientLocalIp: str(env, 'ANGEL_CLIENT_LOCAL_IP') ?? '127.0.0.1',
      clientPublicIp: str(env, 'ANGEL_CLIENT_PUBLIC_IP') ?? '127.0.0.1',
      mac: str(env, 'ANGEL_MAC') ?? '00:00:00:00:00:00',
      wsBearer: flag(env, 'ANGEL_WS_AUTH_BEARER'),
    },
    mock,
    personalLogin: !/^(0|false|no|off)$/i.test(str(env, 'PERSONAL_LOGIN') ?? '1'),
    brokers: {
      upstox: {
        apiBase: parseUrl('UPSTOX_API_BASE', str(env, 'UPSTOX_API_BASE') ?? 'https://api.upstox.com', ['https:', 'http:']).origin,
        assetsBase: parseUrl('UPSTOX_ASSETS_BASE', str(env, 'UPSTOX_ASSETS_BASE') ?? 'https://assets.upstox.com', ['https:', 'http:']).origin,
      },
      kotak: {
        sessionBase: parseUrl('KOTAK_SESSION_BASE', str(env, 'KOTAK_SESSION_BASE') ?? 'https://mis.kotaksecurities.com', ['https:', 'http:']).origin,
        configUrl: parseUrl('KOTAK_CONFIG_URL', str(env, 'KOTAK_CONFIG_URL') ?? 'https://lapi.kotaksecurities.com/5config/config', ['https:', 'http:']).toString(),
        feedUrl: parseUrl('KOTAK_FEED_URL', str(env, 'KOTAK_FEED_URL') ?? 'wss://sfeed.kotaksecurities.com/apifeed', ['wss:', 'ws:']).toString(),
      },
      groww: {
        apiBase: parseUrl('GROWW_API_BASE', str(env, 'GROWW_API_BASE') ?? 'https://api.groww.in', ['https:', 'http:']).origin,
        instrumentsUrl: parseUrl('GROWW_INSTRUMENTS_URL', str(env, 'GROWW_INSTRUMENTS_URL') ?? 'https://growwapi-assets.groww.in/instruments/instrument.csv', ['https:', 'http:']).toString(),
      },
    },
    delayed: {
      enabled: !/^(0|false|no|off)$/i.test(str(env, 'DELAYED_FEED') ?? '1'),
      baseUrl: parseUrl('YAHOO_BASE_URL', str(env, 'YAHOO_BASE_URL') ?? 'https://query1.finance.yahoo.com', ['https:', 'http:']).origin,
      pollMs: int(env, 'DELAYED_POLL_MS', 15_000, 5_000, 600_000),
      maxWatched: int(env, 'DELAYED_MAX_SYMBOLS', 60, 1, 200),
      // never more than one price request per this many ms IN TOTAL (all symbols together): with many symbols watched each one is asked for less often
      // instead (20 symbols → every 14 s, 60 → every 42 s), so the free service is not hammered and history requests keep their share of the budget
      spreadMs: 700,
    },
    trade: {
      enabled: !/^(0|false|no|off)$/i.test(str(env, 'TRADING_ENABLED') ?? ''),
      allowDirect: !/^(0|false|no|off)$/i.test(str(env, 'TRADE_ALLOW_DIRECT') ?? ''),
      allowPrivateProxy: flag(env, 'TRADE_ALLOW_PRIVATE_PROXY'),
      ipEchoUrl: parseUrl('IP_ECHO_URL', str(env, 'IP_ECHO_URL') ?? 'https://api.ipify.org?format=json', ['https:', 'http:']).toString(),
      maxQty: int(env, 'TRADE_MAX_QTY', 500, 1, 1_000_000),
      maxValue: num(env, 'TRADE_MAX_VALUE', 100_000, 1, 100_000_000),
      priceBandPct: num(env, 'TRADE_PRICE_BAND_PCT', 10, 0.1, 50),
      allowFno: !/^(0|false|no|off)$/i.test(str(env, 'TRADE_ALLOW_FNO') ?? ''),
      maxLots: int(env, 'TRADE_MAX_LOTS', 10, 1, 1000),
      fnoPriceBandPct: num(env, 'TRADE_FNO_PRICE_BAND_PCT', 30, 0.1, 90),
      ordersPerMin: int(env, 'TRADE_ORDERS_PER_MIN', 10, 1, 60),
      armMinutes: int(env, 'TRADE_ARM_MINUTES', 60, 1, 600),
      timeoutMs: 15_000,
    },
    allowedOrigins,
    trustProxy,
    distDir: str(env, 'DIST_DIR') ?? 'dist',
    dataDir: str(env, 'DATA_DIR') ?? 'data',
    instrumentMasterUrl: str(env, 'INSTRUMENT_MASTER_URL') ?? DEFAULT_INSTRUMENT_MASTER_URL,
    instrumentMasterFile: str(env, 'INSTRUMENT_MASTER_FILE'),
    maxDays: maxDaysFromEnv(str(env, 'ANGEL_MAX_DAYS_JSON')),
    rps: num(env, 'ANGEL_RPS', 2, 0.1, 50),
    burst: int(env, 'ANGEL_BURST', 3, 1, 50),
    subLimit: int(env, 'ANGEL_SUB_LIMIT', 900, 1, 5000),
    timing: { ...DEFAULT_TIMING },
    limits: { ...DEFAULT_LIMITS },
    warnings,
  };
  parseUrl('INSTRUMENT_MASTER_URL', cfg.instrumentMasterUrl, ['https:', 'http:']);
  return merge(cfg, overrides as object);
}

/** One-line, secret-free description for the boot log. */
export function describeConfig(c: HubConfig): string {
  const feed = c.mode === 'owner' ? `owner${c.sharedFeedCode ? '+code' : ''}` : c.mode;
  return `mode=${feed}${c.mock ? ' (MOCK broker)' : ''} port=${c.port} base=${new URL(c.angel.baseUrl).host} origins=${c.allowedOrigins.length} proxy=${c.trustProxy}`;
}
