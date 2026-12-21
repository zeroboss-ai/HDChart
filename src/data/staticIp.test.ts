import { describe, expect, it } from 'vitest';
import { EMPTY_PROXY_FIELDS, proxyFromFields, type ProxyFields } from './staticIp';

const f = (o: Partial<ProxyFields>): ProxyFields => ({ ...EMPTY_PROXY_FIELDS, ...o });

describe('proxyFromFields', () => {
  it('builds the address from the four boxes', () => {
    expect(proxyFromFields(f({ host: '103.21.44.9', port: '3128', user: 'student42', pass: 'pw123' }))).toEqual({ url: 'http://student42:pw123@103.21.44.9:3128' });
  });

  it('keeps https when asked and works with a host name', () => {
    expect(proxyFromFields(f({ scheme: 'https', host: 'proxy.example.com', port: '443', user: 'a', pass: 'b' }))).toEqual({ url: 'https://a:b@proxy.example.com:443' });
  });

  it('needs no login at all (some plans allow your own IP instead)', () => {
    expect(proxyFromFields(f({ host: '103.21.44.9', port: '8080' }))).toEqual({ url: 'http://103.21.44.9:8080' });
  });

  it('percent-escapes a login that has @ : / # or spaces, so it cannot break the address', () => {
    const r = proxyFromFields(f({ host: '1.2.3.4', port: '80', user: 'a@b', pass: 'p:w/#x y' }));
    expect(r).toEqual({ url: 'http://a%40b:p%3Aw%2F%23x%20y@1.2.3.4:80' });
    // and the hub reads it back to exactly what was typed
    const u = new URL((r as { url: string }).url);
    expect(decodeURIComponent(u.username)).toBe('a@b');
    expect(decodeURIComponent(u.password)).toBe('p:w/#x y');
    expect(u.hostname).toBe('1.2.3.4');
  });

  it('trims spaces around the host, the port and the username', () => {
    expect(proxyFromFields(f({ host: ' 1.2.3.4 ', port: ' 3128 ', user: ' bob ', pass: 'x' }))).toEqual({ url: 'http://bob:x@1.2.3.4:3128' });
  });

  it('accepts a bracketed IPv6 address', () => {
    expect(proxyFromFields(f({ host: '[2001:4860:4860::8888]', port: '3128' }))).toEqual({ url: 'http://[2001:4860:4860::8888]:3128' });
  });

  it('says which box is empty', () => {
    const r = proxyFromFields(f({}));
    expect(r).toMatchObject({ problems: { host: expect.stringMatching(/IP or host/), port: expect.stringMatching(/port/) } });
  });

  it.each([
    ['http://1.2.3.4', /no http/],
    ['1.2.3.4/path', /no http/],
    ['user@1.2.3.4', /no http/],
    ['1.2.3.4:3128', /port goes in the next box/],
    ['bad host', /does not look like/],
    ['-bad.example.com', /does not look like/],
    ['x_y.example.com', /does not look like/],
  ])('rejects the host %j', (host, why) => {
    const r = proxyFromFields(f({ host, port: '80' }));
    expect(r).toHaveProperty('problems.host');
    expect((r as { problems: { host: string } }).problems.host).toMatch(why);
  });

  it.each(['0', '65536', '-1', '80.5', 'abc', '123456', '0x50'])('rejects the port %j', (port) => {
    expect(proxyFromFields(f({ host: '1.2.3.4', port }))).toHaveProperty('problems.port');
  });

  it('refuses a password without a username', () => {
    expect(proxyFromFields(f({ host: '1.2.3.4', port: '80', pass: 'x' }))).toMatchObject({ problems: { user: expect.any(String) } });
  });

  it('refuses an address longer than the hub accepts', () => {
    expect(proxyFromFields(f({ host: 'a.example.com', port: '80', user: 'u', pass: 'p'.repeat(300) }))).toHaveProperty('problems.host');
  });
});
