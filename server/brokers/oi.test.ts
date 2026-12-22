// Each broker's open-interest reader, against fake REST answers written in the layouts the adapters document (UNVERIFIED against the live
// services — these tests check the logic: batching, matching a row to its contract, reading previous-close OI, and failing safely).
import { describe, expect, it } from 'vitest';
import type { TokenSource } from '../angel/candles';
import type { InstrumentRecord } from '../angel/instruments';
import type { AngelRest, AngelTokens } from '../angel/rest';
import { AngelRest as RealAngelRest } from '../angel/rest';
import { loadConfig } from '../config';
import { angelOiSource } from './angel';
import { BrokerError } from './errors';
import { growwOiSource } from './groww';
import { kotakOiSource } from './kotak';
import { chunk, firstNumber, legOf, numberish } from './oi';
import type { OiRequest } from './types';
import { upstoxOiSource } from './upstox';

const fo = (n: number, token = String(n), extra: Partial<InstrumentRecord> = {}): InstrumentRecord => ({ id: `NFO:C${n}`, ticker: `C${n}`, exchange: 'NFO', exchangeType: 2, token, tradingSymbol: `NIFTY26DEC${n}CE`, ...extra }) as unknown as InstrumentRecord;
const req = (recs: InstrumentRecord[], over: Partial<OiRequest> = {}): OiRequest => ({ underlying: 'NIFTY', expiry: '2026-12-31', recs, ...over });
const free = async (): Promise<void> => {};

describe('shared helpers', () => {
  it('numberish accepts numbers and plain numeric strings only', () => {
    expect(numberish(5)).toBe(5);
    expect(numberish('12.5')).toBe(12.5);
    expect(numberish(' 7 ')).toBe(7);
    for (const x of ['', ' ', 'abc', '1,000', Number.NaN, Infinity, null, undefined, {}, []]) expect(numberish(x)).toBeUndefined();
  });
  it('firstNumber takes the first key that holds a number', () => {
    expect(firstNumber({ a: 'x', b: '3', c: 4 }, ['a', 'b', 'c'])).toBe(3);
    expect(firstNumber(undefined, ['a'])).toBeUndefined();
  });
  it('legOf needs a non-negative open interest, rounds it, and keeps other fields only when sane', () => {
    expect(legOf({ oi: 1000.4, prev: 900, ltp: 12.5, pc: 11, vol: 33 })).toEqual({ oi: 1000, prev: 900, ltp: 12.5, pc: 11, vol: 33 });
    expect(legOf({ oi: 0 })).toEqual({ oi: 0 });
    expect(legOf({ oi: -1 })).toBeUndefined();
    expect(legOf({ oi: undefined })).toBeUndefined();
    expect(legOf({ oi: Number.NaN })).toBeUndefined();
    expect(legOf({ oi: 5, prev: -3, ltp: 0, pc: -1, vol: -1 })).toEqual({ oi: 5 });
  });
  it('chunk splits in order', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });
});

describe('Angel One', () => {
  const tokens = {} as AngelTokens;
  const src = (log: string[] = []): TokenSource =>
    ({
      bucket: { take: async () => void log.push('take') },
      get: async () => tokens,
      invalidate: (r: string) => void log.push(`invalid:${r}`),
    }) as unknown as TokenSource;
  const fake = (answer: (exchange: string, toks: string[], n: number) => Record<string, unknown>[]): AngelRest & { calls: { exchange: string; toks: string[] }[] } => {
    const calls: { exchange: string; toks: string[] }[] = [];
    return {
      calls,
      async quoteFull(_t: AngelTokens, exchange: string, toks: string[]) {
        calls.push({ exchange, toks });
        return answer(exchange, toks, calls.length);
      },
    } as unknown as AngelRest & { calls: { exchange: string; toks: string[] }[] };
  };

  it('asks in batches of 50 and matches rows by token, reading opnInterest, price, previous close and volume', async () => {
    const recs = Array.from({ length: 120 }, (_, i) => fo(i + 1));
    const rest = fake((_e, toks) => toks.map((t) => ({ symbolToken: t, opnInterest: Number(t) * 100, ltp: '10.5', close: 9, tradeVolume: 7 })));
    const out = await angelOiSource(rest, src(), 0).read(req(recs));
    expect(rest.calls.map((c) => c.toks.length)).toEqual([50, 50, 20]);
    expect(rest.calls.every((c) => c.exchange === 'NFO')).toBe(true);
    expect(out.size).toBe(120);
    expect(out.get('NFO:C7')).toEqual({ oi: 700, ltp: 10.5, pc: 9, vol: 7 });
    expect(out.get('NFO:C7')?.prev).toBeUndefined(); // Angel's quote has no previous-close OI
  });

  it('ignores rows for tokens it did not ask for and rows without a usable OI; accepts other spellings', async () => {
    const rest = fake(() => [{ symbolToken: '1', opnInterest: 5 }, { symbolToken: '2' }, { symbolToken: '3', opnInterest: -4 }, { symbolToken: '999', opnInterest: 9 }, { symbolToken: '4', openInterest: '8' }]);
    const out = await angelOiSource(rest, src(), 0).read(req([fo(1), fo(2), fo(3), fo(4)]));
    expect([...out.keys()].sort()).toEqual(['NFO:C1', 'NFO:C4']);
    expect(out.get('NFO:C4')?.oi).toBe(8);
  });

  it('keeps the earlier batches when a later one fails; fails when the first one does', async () => {
    const recs = Array.from({ length: 60 }, (_, i) => fo(i + 1));
    const later = fake((_e, toks, n) => {
      if (n === 2) throw new BrokerError('rate', 'rate');
      return toks.map((t) => ({ symbolToken: t, opnInterest: 1 }));
    });
    expect((await angelOiSource(later, src(), 0).read(req(recs))).size).toBe(50);
    const first = fake(() => {
      throw new BrokerError('down', 'server');
    });
    await expect(angelOiSource(first, src(), 0).read(req(recs))).rejects.toThrow('down');
  });

  it('a dead login is reported to the session and always fails, even with data in hand', async () => {
    const log: string[] = [];
    const recs = Array.from({ length: 60 }, (_, i) => fo(i + 1));
    const rest = fake((_e, toks, n) => {
      if (n === 2) throw new BrokerError('expired', 'auth');
      return toks.map((t) => ({ symbolToken: t, opnInterest: 1 }));
    });
    await expect(angelOiSource(rest, src(log), 0).read(req(recs))).rejects.toThrow('expired');
    expect(log.some((l) => l.startsWith('invalid:'))).toBe(true);
  });

  it('every batch waits for the request pacer', async () => {
    const log: string[] = [];
    const rest = fake((_e, toks) => toks.map((t) => ({ symbolToken: t, opnInterest: 1 })));
    await angelOiSource(rest, src(log), 0).read(req(Array.from({ length: 101 }, (_, i) => fo(i + 1))));
    expect(log.filter((l) => l === 'take')).toHaveLength(3);
  });

  it('the REST call posts FULL mode with the exchange and tokens, and reads data.fetched', async () => {
    const seen: { url: string; body: unknown; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ status: true, data: { fetched: [{ symbolToken: '1', opnInterest: 5 }, 'junk', null, [1]], unfetched: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const rest = new RealAngelRest(loadConfig({} as NodeJS.ProcessEnv, {} as never), fetchImpl);
    const rows = await rest.quoteFull({ jwt: 'J', refresh: '', feed: '', apiKey: 'K', clientCode: 'C', at: 0 }, 'NFO', ['1', '2']);
    expect(rows).toEqual([{ symbolToken: '1', opnInterest: 5 }]);
    expect(seen[0].url).toMatch(/\/rest\/secure\/angelbroking\/market\/v1\/quote\/$/);
    expect(seen[0].body).toEqual({ mode: 'FULL', exchangeTokens: { NFO: ['1', '2'] } });
    expect(seen[0].headers.Authorization).toBe('Bearer J');
  });
});

describe('Upstox', () => {
  const key = (n: number): string => `NSE_FO|${n}`;
  const rec = (n: number): InstrumentRecord => fo(n, key(n));
  const spot = { id: 'NSE:NIFTY', token: 'NSE_INDEX|Nifty 50', exchange: 'NSE', exchangeType: 1 } as unknown as InstrumentRecord;
  const chainRow = (strike: number, c: number, p: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    strike_price: strike,
    call_options: { instrument_key: key(c), market_data: { ltp: 100, close_price: 90, volume: 5, oi: 2000, prev_oi: 1500, ...over } },
    put_options: { instrument_key: key(p), market_data: { ltp: 80, close_price: 85, volume: 6, oi: 3000, prev_oi: 3500 } },
  });

  it('reads the whole chain in one call, with the previous close’s OI, and only for the contracts asked', async () => {
    const paths: string[] = [];
    const rest = async (path: string): Promise<unknown> => {
      paths.push(path);
      return { status: 'success', data: [chainRow(24000, 1, 2), chainRow(24050, 3, 4), chainRow(24100, 5, 6)] };
    };
    const out = await upstoxOiSource(rest, free).read(req([rec(1), rec(2), rec(3)], { spot }));
    expect(paths).toEqual([`/v2/option/chain?instrument_key=${encodeURIComponent('NSE_INDEX|Nifty 50')}&expiry_date=2026-12-31`]);
    expect([...out.keys()].sort()).toEqual(['NFO:C1', 'NFO:C2', 'NFO:C3']);
    expect(out.get('NFO:C1')).toEqual({ oi: 2000, prev: 1500, ltp: 100, pc: 90, vol: 5 });
    expect(out.get('NFO:C2')).toMatchObject({ oi: 3000, prev: 3500 });
  });

  it('asks market quotes for what the chain did not have (the future), matching on instrument_token', async () => {
    const paths: string[] = [];
    const rest = async (path: string): Promise<unknown> => {
      paths.push(path);
      if (path.startsWith('/v2/option/chain')) return { data: [chainRow(24000, 1, 2)] };
      return { data: { 'NSE_FO:NIFTY26DECFUT': { instrument_token: key(99), last_price: 24010.5, volume: 11, oi: 777000, ohlc: { close: 23990 } } } };
    };
    const out = await upstoxOiSource(rest, free).read(req([rec(99), rec(1), rec(2)], { spot }));
    expect(paths[1]).toBe(`/v2/market-quote/quotes?instrument_key=${encodeURIComponent(key(99))}`);
    expect(out.get('NFO:C99')).toEqual({ oi: 777000, ltp: 24010.5, pc: 23990, vol: 11 });
    expect(out.get('NFO:C1')?.prev).toBe(1500);
  });

  it('falls back to market quotes for everything when the chain call fails, or when there is no underlying', async () => {
    const rest = async (path: string): Promise<unknown> => {
      if (path.startsWith('/v2/option/chain')) throw new BrokerError('no', 'server');
      return { data: { a: { instrument_token: key(1), oi: 10 }, b: { instrument_token: key(2), oi: 20 } } };
    };
    expect((await upstoxOiSource(rest, free).read(req([rec(1), rec(2)], { spot }))).size).toBe(2);
    const paths: string[] = [];
    const noSpot = async (path: string): Promise<unknown> => (paths.push(path), { data: { a: { instrument_token: key(1), oi: 10 } } });
    await upstoxOiSource(noSpot, free).read(req([rec(1)]));
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/market-quote\/quotes/);
  });

  it('a dead login stops everything; a bad answer from the chain call is survived', async () => {
    const dead = async (): Promise<unknown> => {
      throw new BrokerError('expired', 'auth');
    };
    await expect(upstoxOiSource(dead, free).read(req([rec(1)], { spot }))).rejects.toThrow('expired');
    const odd = async (path: string): Promise<unknown> => (path.startsWith('/v2/option/chain') ? { data: 'nope' } : { data: { a: { instrument_token: key(1), oi: 4 } } });
    expect((await upstoxOiSource(odd, free).read(req([rec(1)], { spot }))).get('NFO:C1')?.oi).toBe(4);
  });

  it('batches market quotes by 100 keys', async () => {
    const sizes: number[] = [];
    const rest = async (path: string): Promise<unknown> => {
      sizes.push(path.split('=')[1].split(',').length);
      return { data: {} };
    };
    await expect(upstoxOiSource(rest, free).read(req(Array.from({ length: 230 }, (_, i) => rec(i + 1))))).resolves.toBeDefined();
    expect(sizes).toEqual([100, 100, 30]);
  });

  it('ignores a malformed expiry rather than sending it to Upstox', async () => {
    const paths: string[] = [];
    const rest = async (path: string): Promise<unknown> => (paths.push(path), { data: {} });
    await upstoxOiSource(rest, free).read(req([rec(1)], { spot, expiry: 'soon' }));
    expect(paths.every((p) => !p.startsWith('/v2/option/chain'))).toBe(true);
  });
});

describe('Kotak Neo', () => {
  const rec = (n: number): InstrumentRecord => fo(n, String(10000 + n));
  it('asks several segment|token pairs in one call and matches rows by exchange_token', async () => {
    const paths: string[] = [];
    const get = async (path: string): Promise<unknown> => {
      paths.push(path);
      return [{ exchange_token: '10001', ltp: '120.5', oi: '4500', ohlc: { close: '118' }, last_volume: '30' }, { exchange_token: '10002', open_int: 600, prev_open_int: 500 }, { exchange_token: '55555', oi: 1 }];
    };
    const out = await kotakOiSource(get, free).read(req([rec(1), rec(2), rec(3)]));
    expect(paths).toEqual(['/script-details/1.0/quotes/neosymbol/nse_fo|10001,nse_fo|10002,nse_fo|10003/all']);
    expect(out.get('NFO:C1')).toEqual({ oi: 4500, ltp: 120.5, pc: 118, vol: 30 });
    expect(out.get('NFO:C2')).toEqual({ oi: 600, prev: 500 });
    expect(out.has('NFO:C3')).toBe(false);
  });

  it('accepts the other spellings of the field names and answers wrapped in data', async () => {
    const get = async (): Promise<unknown> => ({ data: [{ exchange_token: '10001', OpenInterest: '77', PrevOI: '70' }, { exchangeToken: '10002', Open_Interest: 5, previous_open_interest: 9 }] });
    const out = await kotakOiSource(get, free).read(req([rec(1), rec(2)]));
    expect(out.get('NFO:C1')).toEqual({ oi: 77, prev: 70 });
    expect(out.get('NFO:C2')).toEqual({ oi: 5, prev: 9 });
  });

  it('a contract whose answer has no open interest is left out, never guessed', async () => {
    const get = async (): Promise<unknown> => [{ exchange_token: '10001', ltp: '5' }];
    expect((await kotakOiSource(get, free).read(req([rec(1)]))).size).toBe(0);
  });

  it('batches by 40, keeps earlier batches when a later one fails, fails when the first does, never reads a segment it does not know', async () => {
    const sizes: number[] = [];
    const get = async (path: string): Promise<unknown> => {
      const keys = path.split('/neosymbol/')[1].split('/all')[0].split(',');
      sizes.push(keys.length);
      if (sizes.length === 2) throw new BrokerError('slow down', 'rate');
      return keys.map((k) => ({ exchange_token: k.split('|')[1], oi: 1 }));
    };
    const recs = Array.from({ length: 90 }, (_, i) => rec(i + 1));
    expect((await kotakOiSource(get, free).read(req(recs))).size).toBe(40);
    expect(sizes).toEqual([40, 40]);
    const bad = async (): Promise<unknown> => {
      throw new BrokerError('down', 'server');
    };
    await expect(kotakOiSource(bad, free).read(req([rec(1)]))).rejects.toThrow('down');
    const calls: string[] = [];
    await kotakOiSource(async (p) => (calls.push(p), []), free).read(req([fo(1, '1', { exchangeType: 9 })]));
    expect(calls).toEqual([]);
  });

  it('uses watchlist/option-chain when enabled for real full-day prev OI and falls back to quotes on 404', async () => {
    const ocPaths: string[] = [];
    const ocGet = async (path: string): Promise<unknown> => {
      ocPaths.push(path);
      return {
        data: {
          call: [{ inst: { neoSymbol: 'nse_fo|10001' }, quote: { ltp: '120.5', pc: '110', vol: '500' }, oi: { cur: '2540000', prev: '2400000', chg: '140000' } }],
          put: [{ inst: { neoSymbol: 'nse_fo|10002' }, quote: { ltp: '95.1', pc: '105' }, oi: { cur: '4120000', chg: '170000' } }],
        },
      };
    };
    const out = await kotakOiSource(ocGet, free, true).read(req([rec(1), rec(2)]));
    expect(ocPaths).toHaveLength(1);
    expect(ocPaths[0]).toContain('/market-data/1.0/watchlist/option-chain?');
    expect(out.get('NFO:C1')).toEqual({ oi: 2540000, prev: 2400000, ltp: 120.5, pc: 110, vol: 500 });
    expect(out.get('NFO:C2')).toEqual({ oi: 4120000, prev: 3950000, ltp: 95.1, pc: 105 });

    const fbPaths: string[] = [];
    const fbGet = async (path: string): Promise<unknown> => {
      fbPaths.push(path);
      if (path.includes('option-chain')) throw new BrokerError('not found', 'bad_request', 404);
      return [{ exchange_token: '10001', oi: '777' }];
    };
    const fb = await kotakOiSource(fbGet, free, true).read(req([rec(1)]));
    expect(fbPaths[0]).toContain('option-chain');
    expect(fbPaths[1]).toContain('/quotes/neosymbol/nse_fo|10001/all');
    expect(fb.get('NFO:C1')).toEqual({ oi: 777 });
  });
});

describe('Groww', () => {
  const rec = (n: number): InstrumentRecord => fo(n);
  const body = (o: Record<string, unknown>): unknown => ({ status: 'SUCCESS', payload: o });

  it('asks one quote per contract, by trading symbol, and reads open interest and its previous close', async () => {
    const paths: string[] = [];
    const get = async (path: string): Promise<unknown> => {
      paths.push(path);
      const sym = new URL(`http://x${path}`).searchParams.get('trading_symbol');
      return sym === 'NIFTY26DEC1CE' ? body({ last_price: 55.5, volume: 9, open_interest: 9000, previous_open_interest: 8000, ohlc: { close: 50 } }) : body({ open_interest: 300, oi_day_change: 100 });
    };
    const out = await growwOiSource(get, free).read(req([rec(1), rec(2)]));
    expect(paths.sort()).toEqual(['/v1/live-data/quote?exchange=NSE&segment=FNO&trading_symbol=NIFTY26DEC1CE', '/v1/live-data/quote?exchange=NSE&segment=FNO&trading_symbol=NIFTY26DEC2CE']);
    expect(out.get('NFO:C1')).toEqual({ oi: 9000, prev: 8000, ltp: 55.5, pc: 50, vol: 9 });
    expect(out.get('NFO:C2')).toEqual({ oi: 300, prev: 200 }); // previous = now − the day's change
  });

  it('runs a few at a time through the shared pacer', async () => {
    let open = 0;
    let peak = 0;
    let taken = 0;
    const get = async (): Promise<unknown> => {
      open++;
      peak = Math.max(peak, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return body({ open_interest: 1 });
    };
    const out = await growwOiSource(get, async () => void taken++, 4).read(req(Array.from({ length: 20 }, (_, i) => rec(i + 1))));
    expect(out.size).toBe(20);
    expect(peak).toBe(4);
    expect(taken).toBe(20);
  });

  it('a few failures leave those contracts out; all failing is an error; a dead login stops it', async () => {
    const some = async (path: string): Promise<unknown> => {
      if (path.includes('1CE') && !path.includes('11CE')) throw new BrokerError('boom', 'server');
      return body({ open_interest: 2 });
    };
    expect((await growwOiSource(some, free).read(req([rec(1), rec(2), rec(3)]))).size).toBe(2);
    const all = async (): Promise<unknown> => {
      throw new BrokerError('down', 'server');
    };
    await expect(growwOiSource(all, free).read(req([rec(1), rec(2)]))).rejects.toThrow('down');
    const dead = async (): Promise<unknown> => {
      throw new BrokerError('expired', 'auth');
    };
    await expect(growwOiSource(dead, free).read(req([rec(1)]))).rejects.toThrow('expired');
  });

  it('only reads F&O contracts, and an empty list is an empty answer', async () => {
    const calls: string[] = [];
    const get = async (p: string): Promise<unknown> => (calls.push(p), body({ open_interest: 1 }));
    const out = await growwOiSource(get, free).read(req([fo(1, '1', { exchangeType: 1 }), fo(2, '2', { tradingSymbol: '' })]));
    expect(calls).toEqual([]);
    expect(out.size).toBe(0);
  });
});
