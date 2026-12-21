import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeProxy, type FakeProxy } from '../mock/fakeProxy';
import { formatLogLine } from '../util/log';
import { isPrivateAddress, parseEcho, parseProxy, resolveProxy, TradeNet } from './net';

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1', '127.9.9.9', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.1.2.3', '64:ff9b::7f00:1',
  ])('%s is private', (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(['8.8.8.8', '203.0.114.9', '172.15.0.1', '172.32.0.1', '100.63.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('%s is public', (ip) => expect(isPrivateAddress(ip)).toBe(false));
  it('treats a non-address as private (fail closed)', () => expect(isPrivateAddress('example.com')).toBe(true));
});

describe('parseProxy', () => {
  it('reads a full url with a login', () => {
    expect(parseProxy('http://alice:s3cret@proxy.example.com:8080')).toEqual({ scheme: 'http', host: 'proxy.example.com', port: 8080, user: 'alice', pass: 's3cret' });
  });
  it('reads host:port, user:pass@host:port and host:port:user:pass', () => {
    expect(parseProxy('1.2.3.4:3128')).toEqual({ scheme: 'http', host: '1.2.3.4', port: 3128 });
    expect(parseProxy('bob:pw@1.2.3.4:3128')).toMatchObject({ user: 'bob', pass: 'pw', port: 3128 });
    expect(parseProxy('1.2.3.4:3128:bob:p:w')).toMatchObject({ host: '1.2.3.4', port: 3128, user: 'bob', pass: 'p:w' });
  });
  it('decodes percent-escapes in the login and defaults the port', () => {
    expect(parseProxy('https://a%40b:p%23w@h.example.com')).toMatchObject({ scheme: 'https', port: 443, user: 'a@b', pass: 'p#w' });
  });
  it.each(['', '   ', 'ftp://h:1', 'socks5://h:1', 'http://h:99999', 'http://h:0', 'http://h/path', 'http://h?x=1', 'http://', 'a b:1', 'x'.repeat(400)])('rejects %j', (v) =>
    expect(() => parseProxy(v)).toThrow(),
  );
  it('rejects non-strings', () => expect(() => parseProxy(42)).toThrow());
  it('normalises odd IPv4 spellings so they cannot dodge the private check', async () => {
    expect(parseProxy('http://2130706433:80').host).toBe('127.0.0.1');
    await expect(resolveProxy('http://0x7f.1:80', { allowPrivate: false })).rejects.toMatchObject({ code: 'proxy_private' });
  });
});

describe('resolveProxy', () => {
  it('refuses private literals and names that resolve to private addresses', async () => {
    await expect(resolveProxy('http://127.0.0.1:8080', { allowPrivate: false })).rejects.toMatchObject({ code: 'proxy_private' });
    await expect(resolveProxy('http://[::1]:8080', { allowPrivate: false })).rejects.toMatchObject({ code: 'proxy_private' });
    await expect(resolveProxy('http://169.254.169.254:80', { allowPrivate: false })).rejects.toMatchObject({ code: 'proxy_private' });
    await expect(resolveProxy('http://localhost:8080', { allowPrivate: false })).rejects.toMatchObject({ code: 'proxy_private' });
    await expect(resolveProxy('http://p.example.com:8080', { allowPrivate: false, lookup: async () => ['93.184.216.34', '10.0.0.7'] })).rejects.toMatchObject({ code: 'proxy_private' });
  });
  it('reports an unknown host', async () => {
    await expect(resolveProxy('http://nope.example:8080', { allowPrivate: false, lookup: async () => { throw new Error('ENOTFOUND'); } })).rejects.toMatchObject({ code: 'proxy_dns' });
    await expect(resolveProxy('http://nope.example:8080', { allowPrivate: false, lookup: async () => [] })).rejects.toMatchObject({ code: 'proxy_dns' });
  });
  it('accepts a public host and pins the first address; never exposes the login', async () => {
    const r = await resolveProxy('http://alice:s3cret@p.example.com:8080', { allowPrivate: false, lookup: async () => ['93.184.216.34'] });
    expect(r.address).toBe('93.184.216.34');
    expect(r.info).toEqual({ host: 'p.example.com:8080', scheme: 'http', login: true });
    expect(JSON.stringify(r.info)).not.toContain('s3cret');
    expect(JSON.stringify(r.info)).not.toContain('alice');
  });
  it('allows private addresses only when told to', async () => {
    await expect(resolveProxy('http://127.0.0.1:8080', { allowPrivate: true })).resolves.toMatchObject({ address: '127.0.0.1' });
  });
});

describe('parseEcho', () => {
  it.each([
    ['{"ip":"203.0.113.9"}', '203.0.113.9'],
    ['{"origin":"203.0.113.9, 10.0.0.1"}', '203.0.113.9'],
    ['{"query":"2606:4700::1111"}', '2606:4700::1111'],
    ['203.0.113.9\n', '203.0.113.9'],
  ])('%j → %s', (body, ip) => expect(parseEcho(body)).toBe(ip));
  it.each(['', '<html>', '{"ip":"not-an-ip"}', '{bad json', '999.1.1.1'])('%j → undefined', (b) => expect(parseEcho(b)).toBeUndefined());
});

// ---- a real fake proxy and a real echo server, so the undici proxy path itself is exercised

const DIRECT_IP = '198.51.100.7';
let closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.map((c) => c()));
  closers = [];
});

async function echo(ip: string): Promise<number> {
  const s = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ip })));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => s.close(() => r())));
  return (s.address() as AddressInfo).port;
}

async function rig(o: { proxyUser?: string; proxyPass?: string; egressIp?: string; allowDirect?: boolean }): Promise<{ net: TradeNet; proxy: FakeProxy; echoUrl: string }> {
  const echoPort = await echo(o.egressIp ?? '203.0.113.9');
  const proxy = await startFakeProxy({ user: o.proxyUser, pass: o.proxyPass, route: (h, p) => (h === 'echo.test' ? { host: '127.0.0.1', port: echoPort } : { host: h, port: p }) });
  closers.push(() => proxy.close());
  const directFetch = (async () => new Response(JSON.stringify({ ip: DIRECT_IP }), { status: 200 })) as unknown as typeof fetch;
  const echoUrl = 'http://echo.test/ip';
  const net = new TradeNet(directFetch, { allowPrivate: true, allowDirect: o.allowDirect ?? false, ipEchoUrl: echoUrl, timeoutMs: 4000, now: () => 1_000 });
  closers.push(async () => net.close());
  return { net, proxy, echoUrl };
}

describe('TradeNet through a real (fake) proxy', () => {
  it('routes the echo call through the proxy, learns the new IP and becomes ready', async () => {
    const { net, proxy } = await rig({ proxyUser: 'alice', proxyPass: 's3cret' });
    expect(net.notReady()).toMatchObject({ code: 'no_proxy' });
    await net.setProxy(`http://alice:s3cret@127.0.0.1:${proxy.port}`);
    expect(net.notReady()).toMatchObject({ code: 'proxy_unchecked' });
    const r = await net.checkEgress();
    expect(r).toMatchObject({ ok: true, direct: DIRECT_IP, viaProxy: '203.0.113.9', same: false });
    expect(proxy.seen.length).toBeGreaterThan(0);
    expect(proxy.seen.join('|')).toContain('echo.test');
    expect(net.notReady()).toBeNull();
    expect(net.publicIp).toBe('203.0.113.9');
    // the order fetch is the proxied one
    const before = proxy.seen.length;
    const res = await net.fetch('http://echo.test/ip');
    expect(await res.json()).toEqual({ ip: '203.0.113.9' });
    expect(proxy.seen.length).toBeGreaterThan(before);
  });

  it('says so when the proxy rejects the login', async () => {
    const { net, proxy } = await rig({ proxyUser: 'alice', proxyPass: 's3cret' });
    await net.setProxy(`http://alice:WRONG@127.0.0.1:${proxy.port}`);
    const r = await net.checkEgress();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/username or password/);
    expect(proxy.rejected).toBeGreaterThan(0);
    expect(net.notReady()).toMatchObject({ code: 'proxy_unchecked' });
  });

  it('blocks orders when the proxy does not change the IP', async () => {
    const { net, proxy } = await rig({ egressIp: DIRECT_IP });
    await net.setProxy(`http://127.0.0.1:${proxy.port}`);
    const r = await net.checkEgress();
    expect(r).toMatchObject({ ok: false, same: true });
    expect(net.notReady()).toMatchObject({ code: 'proxy_unchecked' });
  });

  it('a dead proxy is reported, not thrown', async () => {
    const { net, proxy } = await rig({});
    await net.setProxy(`http://127.0.0.1:${proxy.port}`);
    await proxy.close();
    const r = await net.checkEgress();
    expect(r.ok).toBe(false);
    expect(r.viaProxy).toBeUndefined();
    expect(r.message).toMatch(/Could not connect to the proxy/);
  });

  it('a changed proxy must be checked again; clearing returns to the direct route', async () => {
    const { net, proxy } = await rig({});
    await net.setProxy(`http://127.0.0.1:${proxy.port}`);
    await net.checkEgress();
    expect(net.notReady()).toBeNull();
    await net.setProxy(`http://127.0.0.1:${proxy.port}`);
    expect(net.notReady()).toMatchObject({ code: 'proxy_unchecked' });
    net.clearProxy();
    expect(net.info).toBeUndefined();
    expect(net.notReady()).toMatchObject({ code: 'no_proxy' });
  });

  it('with no proxy, allowDirect lets orders use this server’s own IP and reports it', async () => {
    const { net } = await rig({ allowDirect: true });
    expect(net.notReady()).toBeNull();
    const r = await net.checkEgress();
    expect(r).toMatchObject({ ok: true, direct: DIRECT_IP });
    expect(net.publicIp).toBe(DIRECT_IP);
  });

  it('keeps the password out of anything printed to the log', async () => {
    const { net, proxy } = await rig({ proxyUser: 'alice', proxyPass: 'Zx9-very-secret' });
    await net.setProxy(`http://alice:Zx9-very-secret@127.0.0.1:${proxy.port}`);
    const line = formatLogLine(`could not use http://alice:Zx9-very-secret@127.0.0.1:${proxy.port}`, { pw: 'Zx9-very-secret' });
    expect(line).not.toContain('Zx9-very-secret');
  });
});


describe('TradeNet.defaultIp (the IP the internet sees without a proxy)', () => {
  const make = (answer: () => Response | Promise<Response>) => {
    let t = 1_000;
    const calls = { n: 0 };
    const direct = (async () => {
      calls.n++;
      return answer();
    }) as unknown as typeof fetch;
    const net = new TradeNet(direct, { allowPrivate: true, allowDirect: false, ipEchoUrl: 'http://echo.test/ip', timeoutMs: 1000, now: () => t });
    return { net, calls, advance: (ms: number) => (t += ms) };
  };

  it('reads the IP the echo service sees and remembers it for a minute', async () => {
    const { net, calls, advance } = make(() => new Response(JSON.stringify({ ip: '198.51.100.7' }), { status: 200 }));
    expect(await net.defaultIp()).toBe('198.51.100.7');
    expect(await net.defaultIp()).toBe('198.51.100.7');
    expect(calls.n).toBe(1); // the second look came from memory
    advance(61_000);
    expect(await net.defaultIp()).toBe('198.51.100.7');
    expect(calls.n).toBe(2); // asked again after a minute
  });

  it('does not change anything about whether orders may be sent (a proxy is still needed when direct is not allowed)', async () => {
    const { net } = make(() => new Response(JSON.stringify({ ip: '198.51.100.7' }), { status: 200 }));
    await net.defaultIp();
    expect(net.notReady()).toMatchObject({ code: 'no_proxy' });
    expect(net.publicIp).toBeUndefined();
  });

  it('answers undefined when the service never answers, and the last known IP when it stops answering', async () => {
    let up = false;
    const { net, advance } = make(() => (up ? new Response('198.51.100.8', { status: 200 }) : Promise.reject(new Error('offline'))));
    expect(await net.defaultIp()).toBeUndefined();
    up = true;
    expect(await net.defaultIp()).toBe('198.51.100.8');
    up = false;
    advance(120_000);
    expect(await net.defaultIp()).toBe('198.51.100.8'); // stale but better than nothing
  });

  it('ignores an answer that is not an IP address', async () => {
    const { net } = make(() => new Response('<html>blocked</html>', { status: 200 }));
    expect(await net.defaultIp()).toBeUndefined();
  });
});
