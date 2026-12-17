import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../ai/store';
import type { TradeStatus } from '../../shared/protocol';
import { PROXY_KEY, ProxyStore, TradeApi, liveBlocker, maskProxy } from './tradeApi';

describe('TradeApi', () => {
  it('calls the hub routes with the right method and body', async () => {
    const seen: Array<{ path: string; init?: RequestInit }> = [];
    const api = new TradeApi({ json: async <T,>(path: string, init?: RequestInit) => (seen.push({ path, init }), (path.endsWith('/orders') ? { orders: [{ id: '1' }] } : path.endsWith('/positions') ? { positions: [] } : {}) as T) });
    await api.status();
    await api.setProxy('http://u:p@h:1');
    await api.arm(true, true);
    await api.check({ sym: 'NSE:X', side: 'BUY', qty: 1, price: 2, product: 'DELIVERY' });
    await api.place({ sym: 'NSE:X', side: 'BUY', qty: 1, price: 2, product: 'DELIVERY' });
    await api.cancel('A1');
    expect(await api.orders()).toEqual([{ id: '1' }]);
    expect(await api.positions()).toEqual([]);
    expect(seen.map((s) => `${s.init?.method ?? 'GET'} ${s.path}`)).toEqual([
      'GET /api/in/trade/status', 'POST /api/in/trade/proxy', 'POST /api/in/trade/arm', 'POST /api/in/trade/check', 'POST /api/in/trade/order', 'POST /api/in/trade/cancel', 'GET /api/in/trade/orders', 'GET /api/in/trade/positions',
    ]);
    expect(JSON.parse(String(seen[1].init!.body))).toEqual({ url: 'http://u:p@h:1' });
    expect(JSON.parse(String(seen[2].init!.body))).toEqual({ armed: true, confirm: true });
    expect(JSON.parse(String(seen[4].init!.body))).toEqual({ order: { sym: 'NSE:X', side: 'BUY', qty: 1, price: 2, product: 'DELIVERY' } });
    expect(JSON.parse(String(seen[5].init!.body))).toEqual({ orderId: 'A1' });
  });
});

describe('ProxyStore', () => {
  it('saves, loads and forgets', () => {
    const st = new MemoryStorage();
    const p = new ProxyStore(st);
    expect(p.load()).toBeNull();
    p.save('http://u:p@h.example:8080');
    expect(p.load()).toBe('http://u:p@h.example:8080');
    p.forget();
    expect(p.load()).toBeNull();
  });
  it('ignores damaged or oversized contents', () => {
    const st = new MemoryStorage();
    st.setItem(PROXY_KEY, '{bad');
    expect(new ProxyStore(st).load()).toBeNull();
    st.setItem(PROXY_KEY, JSON.stringify({ url: 'x'.repeat(400) }));
    expect(new ProxyStore(st).load()).toBeNull();
    st.setItem(PROXY_KEY, JSON.stringify({ url: 5 }));
    expect(new ProxyStore(st).load()).toBeNull();
  });
  it('a storage that throws is not fatal', () => {
    const boom = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };
    const p = new ProxyStore(boom);
    expect(p.load()).toBeNull();
    expect(p.save('http://h:1')).toBe(false);
    expect(() => p.forget()).not.toThrow();
  });
});

describe('maskProxy', () => {
  it.each([
    ['http://alice:s3cret@proxy.example.com:8080', 'proxy.example.com:8080'],
    ['alice:s3cret@1.2.3.4:3128', '1.2.3.4:3128'],
    ['1.2.3.4:3128:alice:s3cret', '1.2.3.4:3128'],
    ['https://proxy.example.com:443', 'proxy.example.com:443'],
    ['1.2.3.4:3128', '1.2.3.4:3128'],
    ['http://a:b@c@host:80', 'host:80'],
  ])('%s → %s', (i, o) => expect(maskProxy(i)).toBe(o));
  it('never leaks the login', () => {
    for (const s of ['http://alice:s3cret@h:1', 'h:1:alice:s3cret', 'alice:s3cret@h:1']) expect(maskProxy(s)).not.toMatch(/alice|s3cret/);
  });
});

describe('liveBlocker (the first thing a visitor still has to do before Live can send)', () => {
  const base: TradeStatus = {
    enabled: true, supported: true, broker: 'groww', allowDirect: false, networkReady: true, armed: true,
    limits: { maxQty: 100, maxValue: 100000, priceBandPct: 10, ordersPerMin: 5 }, unverified: true,
  };
  it('asks to connect first when there is no broker session, and says so plainly when the status could not be read', () => {
    expect(liveBlocker(null, 'not_connected')).toBe('Connect your broker first.');
    expect(liveBlocker(null, 'error')).toMatch(/Could not read/);
  });
  it('reports the steps in order: server switch, broker support, network, arming', () => {
    expect(liveBlocker({ ...base, enabled: false }, 'none')).toMatch(/switched off/);
    expect(liveBlocker({ ...base, supported: false }, 'none')).toMatch(/not available for this broker/);
    expect(liveBlocker({ ...base, networkReady: false }, 'none')).toMatch(/static-IP proxy/);
    expect(liveBlocker({ ...base, networkReady: false, networkMessage: 'Press Check IP.' }, 'none')).toBe('Press Check IP.');
    expect(liveBlocker({ ...base, armed: false }, 'none')).toMatch(/Arm live trading/);
  });
  it('earlier steps win over later ones, and a fully ready status has no blocker', () => {
    expect(liveBlocker({ ...base, enabled: false, networkReady: false, armed: false }, 'none')).toMatch(/switched off/);
    expect(liveBlocker({ ...base, networkReady: false, armed: false }, 'none')).toMatch(/static-IP proxy/);
    expect(liveBlocker(base, 'none')).toBeNull();
  });
});
