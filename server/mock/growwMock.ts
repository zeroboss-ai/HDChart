// A fake Groww for tests and the offline demo: serves the few endpoints the hub uses, from memory, with SYNTHETIC prices.
// It is injected as the hub's `fetchImpl`, so nothing touches the network. Never point a real deployment at this.

import { totp } from '../totp';

export const GROWW_MOCK = {
  apiKey: 'GROWWAPIKEY-0123456789ABCDEF',
  apiSecret: 'APISECRET-ZYXWVUTSRQ',
  token: 'ACCESSTOKEN-0123456789-SECRET',
  totpSecret: 'JBSWY3DPEHPK3PXP',
};

/** the fake index level the chain's at-the-money strike is found from (the fake NIFTY) */
export const MOCK_NIFTY = 24510;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface MockContract {
  growwSymbol: string;
  tradingSymbol: string;
  underlying: string;
  expiry: string;
  type: 'FUT' | 'CE' | 'PE';
  strike: number;
  lot: number;
  price: number;
}

/** SYNTHETIC futures and options: NIFTY (3 weekly Thursdays, strikes every 100) and RELIANCE (the last of those, strikes every 50) */
export function growwMockContracts(nowMs: number = Date.now()): MockContract[] {
  const out: MockContract[] = [];
  const day = 86_400_000;
  const ist = (t: number): Date => new Date(t + 5.5 * 3_600_000);
  // the next three Thursdays after today (IST)
  const thursdays: Date[] = [];
  for (let i = 1; thursdays.length < 3; i++) {
    const d = ist(nowMs + i * day);
    if (d.getUTCDay() === 4) thursdays.push(d);
  }
  const iso = (d: Date): string => d.toISOString().slice(0, 10);
  const code = (d: Date): string => `${String(d.getUTCDate()).padStart(2, '0')}${MON[d.getUTCMonth()]}${String(d.getUTCFullYear()).slice(2)}`;
  const add = (underlying: string, spot: number, step: number, lot: number, d: Date, withFut: boolean, span: number): void => {
    const atm = Math.round(spot / step) * step;
    const e = iso(d);
    if (withFut) out.push({ growwSymbol: `NSE-${underlying}-${code(d)}-FUT`, tradingSymbol: `${underlying}${code(d).toUpperCase()}FUT`, underlying, expiry: e, type: 'FUT', strike: 0, lot, price: spot + 30 });
    for (let k = -span; k <= span; k++) {
      const strike = atm + k * step;
      for (const type of ['CE', 'PE'] as const) {
        const intrinsic = type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
        out.push({ growwSymbol: `NSE-${underlying}-${code(d)}-${strike}-${type}`, tradingSymbol: `${underlying}${code(d).toUpperCase()}${strike}${type}`, underlying, expiry: e, type, strike, lot, price: Math.round((intrinsic + 40 + Math.abs(k) * 3) * 20) / 20 });
      }
    }
  };
  thursdays.forEach((d, i) => add('NIFTY', MOCK_NIFTY, 100, 75, d, i > 0, 15));
  add('RELIANCE', 2901.5, 50, 250, thursdays[2], true, 10);
  return out;
}

/**
 * SYNTHETIC open interest for a fake contract, in shares: calls pile up above the money and puts below it (walls three strikes out),
 * with the previous close's figure a deterministic step away so some strikes build up and some unwind. The future has its own.
 */
export function mockOi(c: MockContract): { oi: number; prev: number } {
  if (c.type === 'FUT') return { oi: c.lot * 150_000, prev: c.lot * 140_000 };
  const step = c.underlying === 'NIFTY' ? 100 : 50;
  const atm = Math.round((c.underlying === 'NIFTY' ? MOCK_NIFTY : 2901.5) / step) * step;
  const wall = atm + (c.type === 'CE' ? 3 : -3) * step;
  const lots = Math.round(2_000 + 60_000 * Math.exp(-(((c.strike - wall) / (2 * step)) ** 2)));
  const k = Math.round(c.strike / step);
  const delta = Math.round(lots * (((k * 7 + (c.type === 'CE' ? 1 : 3)) % 9) - 3) * 0.04); // −12 % … +24 % of today's OI
  return { oi: lots * c.lot, prev: Math.max(0, lots - delta) * c.lot };
}

export function growwMockCsv(nowMs: number = Date.now()): string {
  const head = 'exchange,exchange_token,trading_symbol,groww_symbol,name,instrument_type,segment,series,tick_size,underlying_symbol,expiry_date,strike_price,lot_size';
  const cash = [
    'NSE,2885,RELIANCE,NSE-RELIANCE,Reliance Industries Ltd,EQ,CASH,EQ,5,,,,1',
    'NSE,11536,TCS,NSE-TCS,Tata Consultancy Services Ltd,EQ,CASH,EQ,5,,,,1',
    'NSE,26000,NIFTY,NSE-NIFTY,Nifty 50,IDX,CASH,,0,,,,1',
  ];
  const fno = growwMockContracts(nowMs).map((c, i) => `NSE,${60000 + i},${c.tradingSymbol},${c.growwSymbol},${c.underlying} contract,${c.type},FNO,,5,${c.underlying},${c.expiry},${c.strike},${c.lot}`);
  return [head, ...cash, ...fno].join('\n');
}

export const GROWW_MOCK_CSV = growwMockCsv();

export interface GrowwMockOrder {
  groww_order_id: string;
  trading_symbol: string;
  transaction_type: string;
  quantity: number;
  price: number;
  filled_quantity: number;
  order_status: string;
  remark: string;
  order_reference_id: string;
  /** true when the order call arrived through the fake proxy (see growwOrderServer) */
  viaProxy: boolean;
}

export interface GrowwMockState {
  calls: Array<{ url: string; body: unknown }>;
  ltpCalls: number;
  /** what the fake quote call does: answer with open interest, answer without it, or fail */
  quoteMode: 'ok' | 'no-oi' | 'fail';
  price: number;
  tokenRequests: Array<{ key_type: string; totp?: string }>;
  /** the fake order book (orders sent with a bad shape are refused, like the real one would) */
  orders: GrowwMockOrder[];
  /** the IP the fake "what is my IP" service reports for a direct call, and for a call that came through the fake proxy */
  directIp: string;
  proxyIp: string;
}

export function fakeGroww(): { fetchImpl: typeof fetch; st: GrowwMockState } {
  const st: GrowwMockState = { calls: [], ltpCalls: 0, quoteMode: 'ok', price: 2901.5, tokenRequests: [], orders: [], directIp: '198.51.100.7', proxyIp: '203.0.113.9' };
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const u = new URL(url);
    const h = Object.fromEntries([...new Headers(init?.headers).entries()]);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    st.calls.push({ url, body });
    if (u.pathname.endsWith('/instrument.csv')) return new Response(growwMockCsv());
    const viaProxy = h['x-via-proxy'] === '1';
    if (u.pathname === '/ip') return json(200, { ip: viaProxy ? st.proxyIp : st.directIp }); // the fake "what is my IP" service
    if (u.pathname === '/v1/token/api/access') {
      if (h.authorization !== `Bearer ${GROWW_MOCK.apiKey}`) return json(401, { error: { message: 'Invalid API key' } });
      const b = body as { key_type: string; totp?: string };
      st.tokenRequests.push(b);
      if (b.key_type === 'totp') {
        // this moment's code (± one step for a boundary)
        const now = Date.now() / 1000;
        if (![-30, 0, 30].some((d) => totp(GROWW_MOCK.totpSecret, now + d) === b.totp)) return json(400, { error: { message: 'bad', displayMessage: 'Invalid TOTP code' } });
      } else return json(400, { error: { displayMessage: 'This test server only knows the code login' } });
      return json(200, { token: GROWW_MOCK.token, expiry: null });
    }
    if (h.authorization !== `Bearer ${GROWW_MOCK.token}`) return json(401, { error: { message: 'Invalid token' } });
    if (u.pathname === '/v1/order/create' && init?.method === 'POST') {
      const b = (body ?? {}) as Record<string, unknown>;
      const bad = (m: string): Response => json(400, { status: 'FAILURE', error: { code: 'GA001', message: m, displayMessage: m } });
      if (b.segment !== 'CASH' || b.order_type !== 'LIMIT' || b.validity !== 'DAY') return bad('segment, order_type or validity is wrong');
      if (typeof b.quantity !== 'number' || typeof b.price !== 'number' || b.quantity < 1 || b.price <= 0) return bad('quantity or price is wrong');
      if (typeof b.order_reference_id !== 'string' || !/^[A-Za-z0-9_-]{8,20}$/.test(b.order_reference_id)) return bad('order_reference_id is wrong');
      if (st.orders.some((o) => o.order_reference_id === b.order_reference_id)) return bad('duplicate order_reference_id');
      const o: GrowwMockOrder = {
        groww_order_id: `GMK${String(st.orders.length + 1).padStart(6, '0')}`, trading_symbol: String(b.trading_symbol), transaction_type: String(b.transaction_type),
        quantity: b.quantity, price: b.price, filled_quantity: 0, order_status: 'OPEN', remark: '', order_reference_id: b.order_reference_id, viaProxy,
      };
      st.orders.push(o);
      return json(200, { status: 'SUCCESS', payload: { groww_order_id: o.groww_order_id, order_status: 'ACKED', order_reference_id: o.order_reference_id, remark: 'Order placed' } });
    }
    if (u.pathname === '/v1/order/cancel' && init?.method === 'POST') {
      const o = st.orders.find((x) => x.groww_order_id === (body as { groww_order_id?: string } | undefined)?.groww_order_id);
      if (!o || o.order_status !== 'OPEN') return json(400, { status: 'FAILURE', error: { message: 'cannot cancel', displayMessage: 'Order cannot be cancelled' } });
      o.order_status = 'CANCELLED';
      return json(200, { status: 'SUCCESS', payload: { groww_order_id: o.groww_order_id, order_status: 'CANCELLATION_REQUESTED' } });
    }
    if (u.pathname === '/v1/order/list') return json(200, { status: 'SUCCESS', payload: { order_list: st.orders.map(({ order_reference_id: _r, viaProxy: _v, ...o }) => o) } });
    if (u.pathname === '/v1/positions/user') return json(200, { status: 'SUCCESS', payload: { positions: [] } });
    if (u.pathname === '/v1/live-data/ltp') {
      st.ltpCalls++;
      const keys = (u.searchParams.get('exchange_symbols') ?? '').split(',');
      // contracts have their own synthetic prices (segment FNO); the fake NIFTY index sits at MOCK_NIFTY; everything else at st.price
      const fnoPrice = u.searchParams.get('segment') === 'FNO' ? new Map(growwMockContracts().map((c) => [`NSE_${c.tradingSymbol}`, c.price])) : undefined;
      return json(200, { status: 'SUCCESS', payload: Object.fromEntries(keys.map((k) => [k, fnoPrice ? (fnoPrice.get(k) ?? st.price) : k === 'NSE_NIFTY' ? MOCK_NIFTY : st.price])) });
    }
    if (u.pathname === '/v1/live-data/quote') {
      const sym = u.searchParams.get('trading_symbol') ?? '';
      const c = growwMockContracts().find((x) => x.tradingSymbol === sym);
      if (u.searchParams.get('segment') !== 'FNO' || !c) return json(400, { status: 'FAILURE', error: { message: 'no such contract', displayMessage: 'no such contract' } });
      if (st.quoteMode === 'fail') return json(500, { status: 'FAILURE', error: { message: 'internal error' } });
      if (st.quoteMode === 'no-oi') return json(200, { status: 'SUCCESS', payload: { last_price: c.price } });
      const o = mockOi(c);
      return json(200, { status: 'SUCCESS', payload: { last_price: c.price, volume: c.lot * 1234, open_interest: o.oi, previous_open_interest: o.prev, oi_day_change: o.oi - o.prev, ohlc: { open: c.price, high: c.price, low: c.price, close: Math.max(0.05, c.price - 1.5) } } });
    }
    if (u.pathname === '/v1/historical/candles') {
      // honour the requested window (IST wall-clock "YYYY-MM-DD HH:MM:SS") with a 5-minute grid, so the hub's own time checks pass at any hour
      const istSec = (v: string | null): number | null => {
        const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(v ?? '');
        return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000 - 19800 : null;
      };
      const start = istSec(u.searchParams.get('start_time'));
      const end = istSec(u.searchParams.get('end_time'));
      if (start === null || end === null) return json(400, { error: { displayMessage: 'bad window' } });
      // only NSE session bars (Mon–Fri 09:15–15:30 IST), newest first, at most 60
      const inSession = (t: number): boolean => {
        const ist = new Date((t + 19800) * 1000);
        const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
        const dow = ist.getUTCDay();
        return dow >= 1 && dow <= 5 && mins >= 9 * 60 + 15 && mins < 15 * 60 + 30;
      };
      const last = Math.floor(Math.min(end, Date.now() / 1000) / 300) * 300 - 300;
      const candles: number[][] = [];
      for (let t = last; t >= start && candles.length < 60; t -= 300) if (inSession(t)) candles.unshift([t, 100 + candles.length, 102 + candles.length, 99 + candles.length, 101 + candles.length, 1000]);
      return json(200, { payload: { candles } });
    }
    return json(404, { message: 'nope' });
  }) as typeof fetch;
  return { fetchImpl, st };
}

/**
 * The fake Groww as a real HTTP server — what the fake PROXY forwards to. Calls that arrive here came through the proxy, so they are
 * marked that way and the fake "what is my IP" answers with the proxy's IP.
 */
export async function growwOrderServer(fake: { fetchImpl: typeof fetch }): Promise<{ port: number; close(): Promise<void> }> {
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const headers: Record<string, string> = { 'x-via-proxy': '1' };
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && k !== 'host' && k !== 'content-length') headers[k] = v;
      const body = Buffer.concat(chunks).toString('utf8');
      void fake.fetchImpl(`http://broker.test${req.url ?? '/'}`, { method: req.method, headers, ...(body ? { body } : {}) }).then(
        async (r) => res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text()),
        () => res.writeHead(502).end(),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  return {
    port: (server.address() as import('node:net').AddressInfo).port,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}
