// The browser side of "place orders through my own broker": thin wrappers over the hub's /api/in/trade/* routes, and a small store for
// the static-IP proxy address (kept on this device only, never in the page's code, never in a URL).

import type { BrokerOrder, BrokerPosition, DefaultIpInfo, EgressResult, OrderRequest, TradeCheckResult, TradePlaced, TradeStatus } from '../../shared/protocol';
import { MemoryStorage, defaultStorage, type StorageLike } from '../ai/store';

/** how the wrappers reach the hub (the India client's `json`, which carries the cookie and the hub's base address) */
export interface TradeTransport {
  json<T>(path: string, init?: RequestInit): Promise<T>;
}

const acctHeaders = (accountId?: string): Record<string, string> => (accountId ? { 'X-HDC-Account': accountId } : {});
const get = (accountId?: string): RequestInit | undefined => (accountId ? { headers: acctHeaders(accountId) } : undefined);
const post = (body?: unknown, accountId?: string): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...acctHeaders(accountId) },
  body: JSON.stringify(body ?? {}),
});

export class TradeApi {
  constructor(
    private readonly t: TradeTransport,
    private readonly defaultAccount?: () => string | undefined,
  ) {}
  private acct(accountId?: string): string | undefined {
    return accountId ?? this.defaultAccount?.();
  }
  status = (accountId?: string): Promise<TradeStatus> => this.t.json<TradeStatus>('/api/in/trade/status', get(this.acct(accountId)));
  setProxy = (url: string, accountId?: string): Promise<TradeStatus> => this.t.json<TradeStatus>('/api/in/trade/proxy', post({ url }, this.acct(accountId)));
  clearProxy = (accountId?: string): Promise<TradeStatus> => this.t.json<TradeStatus>('/api/in/trade/proxy/clear', post(undefined, this.acct(accountId)));
  checkIp = (accountId?: string): Promise<EgressResult> => this.t.json<EgressResult>('/api/in/trade/ip-check', post(undefined, this.acct(accountId)));
  /** the IP the internet sees for the hub when no proxy is used (needs a broker sign-in, not trading switched on) */
  defaultIp = (accountId?: string): Promise<DefaultIpInfo> => this.t.json<DefaultIpInfo>('/api/in/trade/default-ip', get(this.acct(accountId)));
  arm = (armed: boolean, confirm: boolean, accountId?: string): Promise<TradeStatus> => this.t.json<TradeStatus>('/api/in/trade/arm', post({ armed, confirm }, this.acct(accountId)));
  check = (order: OrderRequest, accountId?: string): Promise<TradeCheckResult> => this.t.json<TradeCheckResult>('/api/in/trade/check', post({ order }, this.acct(accountId)));
  place = (order: OrderRequest, accountId?: string): Promise<TradePlaced> => this.t.json<TradePlaced>('/api/in/trade/order', post({ order }, this.acct(accountId)));
  async cancel(orderId: string, accountId?: string): Promise<void> {
    await this.t.json<void>('/api/in/trade/cancel', post({ orderId }, this.acct(accountId)));
  }
  orders = async (accountId?: string): Promise<BrokerOrder[]> => (await this.t.json<{ orders: BrokerOrder[] }>('/api/in/trade/orders', get(this.acct(accountId)))).orders;
  positions = async (accountId?: string): Promise<BrokerPosition[]> => (await this.t.json<{ positions: BrokerPosition[] }>('/api/in/trade/positions', get(this.acct(accountId)))).positions;
}

// ------------------------------------------------------------------------------------------------ the saved proxy address

export const PROXY_KEY = 'pb.proxy.v1';

/**
 * The proxy address (it usually contains a username and password) saved in THIS browser so a later visit can put it back on the
 * hub with one click. Stored as typed, like the "plain" option for broker details: anyone who can open this browser profile can read it.
 */
export class ProxyStore {
  readonly persistent: boolean;
  constructor(private readonly storage: StorageLike = defaultStorage()) {
    this.persistent = !(storage instanceof MemoryStorage);
  }

  load(): string | null {
    try {
      const raw = this.storage.getItem(PROXY_KEY);
      if (!raw) return null;
      const j = JSON.parse(raw) as { url?: unknown };
      return typeof j.url === 'string' && j.url.length > 0 && j.url.length <= 300 ? j.url : null;
    } catch {
      return null;
    }
  }

  save(url: string): boolean {
    try {
      this.storage.setItem(PROXY_KEY, JSON.stringify({ url, savedAt: Date.now() }));
      return this.persistent;
    } catch {
      return false;
    }
  }

  forget(): void {
    try {
      this.storage.removeItem(PROXY_KEY);
    } catch {
      /* nothing to forget */
    }
  }
}

/** "proxy.example.com:8080" from whatever was typed, with any login removed — safe to show on screen */
export function maskProxy(input: string): string {
  const s = input.trim();
  const noScheme = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const at = noScheme.lastIndexOf('@');
  if (at >= 0) return noScheme.slice(at + 1).replace(/\/.*$/, '');
  const parts = noScheme.split(':');
  if (parts.length >= 4 && /^\d{1,5}$/.test(parts[1])) return `${parts[0]}:${parts[1]}`; // host:port:user:pass
  return noScheme.replace(/\/.*$/, '');
}

/** why Live cannot send yet — the first thing the visitor still has to do (null = ready) */
export function liveBlocker(st: TradeStatus | null, note: string): string | null {
  if (!st) return note === 'not_connected' ? 'Connect your broker first.' : 'Could not read the trading status from the server.';
  if (!st.enabled) return 'Placing real orders is switched off on this server.';
  if (!st.supported) return 'Real orders are not available for this broker yet.';
  if (!st.networkReady) return st.networkMessage ?? 'Add your static-IP proxy and check it.';
  if (!st.armed) return 'Arm live trading (step 3).';
  return null;
}
