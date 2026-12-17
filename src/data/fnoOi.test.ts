import { describe, expect, it } from 'vitest';
import { HubHttpError } from './connect';
import { HubClient } from './india';

const make = (answer: (url: string) => Response) => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    return answer(url);
  }) as unknown as typeof fetch;
  return { urls, client: new HubClient({ fetchImpl, location: { protocol: 'http:', host: 'x.test' } }) };
};
const ok = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('HubClient.fnoOi', () => {
  it('asks for one expiry\'s open interest around a price, with the strikes wanted', async () => {
    const { urls, client } = make(() => ok({ underlying: 'NIFTY', rows: [], hasPrev: false }));
    await client.fnoOi('NIFTY', '2026-12-31', 24510.349, 30);
    const u = new URL(urls[0], 'http://x.test');
    expect(u.pathname).toBe('/api/in/fno/oi');
    expect(u.searchParams.get('u')).toBe('NIFTY');
    expect(u.searchParams.get('expiry')).toBe('2026-12-31');
    expect(u.searchParams.get('centre')).toBe('24510.35');
    expect(u.searchParams.get('strikes')).toBe('30');
  });

  it('leaves the price out when there is none or it is not usable, and defaults to 40 strikes', async () => {
    const { urls, client } = make(() => ok({}));
    for (const c of [undefined, Number.NaN, -3, 0, 1e12]) await client.fnoOi('BANK NIFTY', '2026-12-31', c);
    for (const url of urls) {
      const u = new URL(url, 'http://x.test');
      expect(u.searchParams.has('centre')).toBe(false);
      expect(u.searchParams.get('strikes')).toBe('40');
      expect(u.searchParams.get('u')).toBe('BANK NIFTY'); // encoded properly
    }
  });

  it('carries the hub\'s own words and code when it says no', async () => {
    const { client } = make(() => new Response(JSON.stringify({ error: 'oi_unavailable', message: 'Kotak Neo does not offer open interest.' }), { status: 404 }));
    const e = await client.fnoOi('NIFTY', '2026-12-31').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HubHttpError);
    expect((e as HubHttpError).code).toBe('oi_unavailable');
    expect((e as HubHttpError).message).toMatch(/Kotak/);
  });
});
