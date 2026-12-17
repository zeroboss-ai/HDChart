// Routes symbol ids to providers and merges symbol search across them.

import { MARKET_EXCHANGES } from '../../shared/markets';
import type { MarketProvider, ProviderId, SymbolInfo } from '../types';
import { BinanceProvider } from './binance';
import { DataHub } from './hub';
import { BrokerVault } from './brokerStore';
import { IndiaProvider, type IndiaProviderOptions } from './india';
import { PersonalLogin } from './personal';
import { SimProvider } from './sim';

const PREFIX_TO_PROVIDER: Record<string, ProviderId> = {
  BINANCE: 'binance',
  NSE: 'india',
  BSE: 'india',
  NFO: 'india',
  MCX: 'india',
  FX: 'fx',
  SIM: 'sim',
};
// US ("US:AAPL") and every other exchange of shared/markets.ts ("LSE:SHEL", "TSE:7203", …)
for (const code of Object.keys(MARKET_EXCHANGES)) PREFIX_TO_PROVIDER[code] = code === 'US' ? 'us' : 'world';

export function providerIdOf(symbolId: string): ProviderId | null {
  const prefix = symbolId.split(':')[0]?.toUpperCase() ?? '';
  return PREFIX_TO_PROVIDER[prefix] ?? null;
}

export class ProviderRegistry {
  constructor(readonly providers: Record<ProviderId, MarketProvider>) {}

  provider(id: ProviderId): MarketProvider {
    return this.providers[id];
  }

  providerForSymbol = (sym: SymbolInfo): MarketProvider => this.providers[sym.provider];

  async resolve(id: string): Promise<SymbolInfo | null> {
    const pid = providerIdOf(id);
    if (!pid) return null;
    try {
      return await this.providers[pid].resolve(id);
    } catch {
      return null;
    }
  }

  /** Searches the selected providers in parallel; results are interleaved so one market can't drown the others. */
  async search(query: string, opts: { providers?: ProviderId[]; limit?: number } = {}): Promise<SymbolInfo[]> {
    const ids = opts.providers ?? (Object.keys(this.providers) as ProviderId[]);
    const limit = opts.limit ?? 30;
    const per = await Promise.all(ids.map((id) => this.providers[id].search(query, limit).catch(() => [] as SymbolInfo[])));
    const out: SymbolInfo[] = [];
    for (let i = 0; out.length < limit && per.some((p) => i < p.length); i++) {
      for (const p of per) if (i < p.length && out.length < limit) out.push(p[i]);
    }
    return out;
  }
}

export interface AppData {
  registry: ProviderRegistry;
  hub: DataHub;
  india: IndiaProvider;
  /** forex: the same hub connection, its own status and symbols (always the free delayed feed) */
  fx: IndiaProvider;
  /** US stocks, ETFs and indices — same connection, own status, the free delayed feed */
  us: IndiaProvider;
  /** stocks and indices of the other big exchanges (London, Frankfurt, Tokyo, Hong Kong, …) — same connection, own status */
  world: IndiaProvider;
  /** your own broker login: the Connect screen's logic + automatic sign-in from details saved on this device */
  personal: PersonalLogin;
  binance: BinanceProvider;
  sim: SimProvider;
}

export function createAppData(opts: { india?: IndiaProviderOptions } = {}): AppData {
  const binance = new BinanceProvider();
  const india = new IndiaProvider(opts.india);
  const fx = new IndiaProvider({ client: india.client, variant: 'fx' });
  const us = new IndiaProvider({ client: india.client, variant: 'us' });
  const world = new IndiaProvider({ client: india.client, variant: 'world' });
  const sim = new SimProvider();
  const registry = new ProviderRegistry({ binance, india, fx, us, world, sim });
  const hub = new DataHub(registry.providerForSymbol);
  const personal = new PersonalLogin(india.client, new BrokerVault());
  return { registry, hub, india, fx, us, world, personal, binance, sim };
}

/** Where to start when the user has no saved workspace. */
export const DEFAULT_SYMBOL_ID = 'BINANCE:BTCUSDT';
