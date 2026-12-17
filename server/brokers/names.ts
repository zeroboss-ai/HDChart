// Small naming helpers every broker file shares (kept apart from symbols.ts so derivatives.ts can use them without an import cycle).

import type { HubSymbol } from '../../shared/protocol';
import type { InstrumentRecord } from '../angel/instruments';

// Different brokers spell the main indices differently; HD Chart ids always use the short market names.
const INDEX_ALIASES: Record<string, string> = {
  'NIFTY 50': 'NIFTY',
  NIFTY: 'NIFTY',
  NIFTY50: 'NIFTY',
  'NIFTY BANK': 'BANKNIFTY',
  'BANK NIFTY': 'BANKNIFTY',
  BANKNIFTY: 'BANKNIFTY',
  NIFTYBANK: 'BANKNIFTY',
  'NIFTY FIN SERVICE': 'FINNIFTY',
  'NIFTY FINANCIAL SERVICES': 'FINNIFTY',
  FINNIFTY: 'FINNIFTY',
  'NIFTY MID SELECT': 'MIDCPNIFTY',
  'NIFTY MIDCAP SELECT': 'MIDCPNIFTY',
  MIDCPNIFTY: 'MIDCPNIFTY',
  'NIFTY NEXT 50': 'NIFTYNXT50',
  NIFTYNXT50: 'NIFTYNXT50',
  'INDIA VIX': 'INDIA_VIX',
  INDIAVIX: 'INDIA_VIX',
  INDIA_VIX: 'INDIA_VIX',
  SENSEX: 'SENSEX',
  'S&P BSE SENSEX': 'SENSEX',
  'BSE SENSEX': 'SENSEX',
  BANKEX: 'BANKEX',
  'S&P BSE BANKEX': 'BANKEX',
};

/** "Nifty Bank" -> "BANKNIFTY"; unknown names become UPPER_CASE_WITH_UNDERSCORES. */
export function canonicalIndexTicker(name: string): string {
  const key = name.trim().replace(/\s+/g, ' ').toUpperCase();
  const alias = INDEX_ALIASES[key];
  if (alias) return alias;
  return key.replace(/[^A-Z0-9&_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

/** Strip a record to the public HubSymbol shape (what `/api/in/search` returns). */
export function toHubSymbol(r: InstrumentRecord): HubSymbol {
  const out: HubSymbol = { id: r.id, ticker: r.ticker, name: r.name, exchange: r.exchange, kind: r.kind, token: r.token, tickSize: r.tickSize };
  if (r.lotSize !== undefined) out.lotSize = r.lotSize;
  if (r.deriv) out.deriv = r.deriv;
  return out;
}

