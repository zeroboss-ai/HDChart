// Angel One as a "bring your own broker" login: the visitor's own SmartAPI key + client code + PIN + authenticator code.
// Reuses the existing Angel REST client, candle limits and stream; only the login source differs from owner / publisher mode.
// UNVERIFIED against the live service, like everything under server/angel (see server/ENV.md).

import type { BrokerInfo, OiLeg } from '../../shared/protocol';
import { AngelCandleBackend } from '../angel/candles';
import type { TokenSource } from '../angel/candles';
import { AngelRest, type AngelTokens } from '../angel/rest';
import { UpstreamWs } from '../angel/ws';
import { TokenBucket } from '../util/bucket';
import { registerSecret } from '../util/log';
import { istDay, nextIst0030 } from '../util/time';
import { BrokerError } from './errors';
import { angelTrade } from './angelTrade';
import { chunk, firstNumber, legOf } from './oi';
import type { BrokerDef, BrokerLink, OiSource, UpstreamEvents, UpstreamLike } from './types';

/** Angel's market-quote call takes 50 tokens at most and about one request a second */
const ANGEL_QUOTE_BATCH = 50;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Open interest from Angel One's FULL market quote (`opnInterest`), enriched asynchronously with each contract's
 * real previous-day closing OI from `getOIData` (`ONE_DAY`, cached once per IST day per contract in the background).
 * Never blocks the initial OI chart paint.
 */
export function angelOiSource(rest: AngelRest, src: TokenSource, gapMs = 1_100): OiSource {
  let cacheDay = -1;
  const prevCache = new Map<string, number>(); // key = exchange|token → real prev close OI (never poisoned with null)
  const retryAfter = new Map<string, number>(); // key → epoch ms before retrying an empty/failed contract
  const attempts = new Map<string, number>();
  const queued = new Set<string>();
  const queue: { exchange: string; token: string; key: string }[] = [];
  // Dedicated gentle rate limiter for background getOIData calls so they NEVER starve chart candles or quoteFull
  const prevBucket = new TokenBucket(2.5, 2);
  let pumping = false;
  let disabledUntil = 0;

  const ensureDay = (nowMs: number): void => {
    const d = istDay(Math.floor(nowMs / 1000));
    if (d !== cacheDay) {
      cacheDay = d;
      prevCache.clear();
      retryAfter.clear();
      attempts.clear();
      queued.clear();
      queue.length = 0;
      disabledUntil = 0;
    }
  };

  const scheduleBackoff = (key: string): void => {
    const tries = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, tries);
    const delayMs = Math.min(120_000, 15_000 * 2 ** Math.min(tries - 1, 3));
    retryAfter.set(key, Date.now() + delayMs);
  };

  const pump = async (): Promise<void> => {
    if (pumping) return;
    pumping = true;
    try {
      if (gapMs > 0) await sleep(80);
      while (queue.length > 0 && Date.now() >= disabledUntil) {
        const item = queue.shift()!;
        queued.delete(item.key);
        if (prevCache.has(item.key)) continue;
        if (Date.now() < (retryAfter.get(item.key) ?? 0)) continue;
        try {
          if (gapMs > 0) await prevBucket.take();
          const tok = await src.get();
          const v = await rest.prevCloseOi(tok, item.exchange, item.token, Date.now());
          if (v !== undefined) {
            prevCache.set(item.key, v);
            attempts.delete(item.key);
            retryAfter.delete(item.key);
          } else {
            // Do not permanently poison empty answers — retry later with gentle backoff
            scheduleBackoff(item.key);
          }
        } catch (e) {
          if (e instanceof BrokerError && e.kind === 'auth') {
            // Do not kill the whole broker session from a background prev-OI enrichment error; just pause prev-OI fetches briefly.
            disabledUntil = Date.now() + 60_000;
            break;
          }
          if (e instanceof BrokerError && e.kind === 'rate') {
            // Put back at front and pause briefly so normal chart/quote calls keep working smoothly
            queue.unshift(item);
            queued.add(item.key);
            await sleep(1_500);
            continue;
          }
          // Transient error (network / 5xx): back off and retry later instead of leaving permanent holes
          scheduleBackoff(item.key);
        }
      }
    } finally {
      pumping = false;
    }
  };

  const enqueue = (items: { exchange: string; token: string; key: string }[]): void => {
    const now = Date.now();
    if (now < disabledUntil) return;
    // Prioritize newest visible ATM-ordered contracts at the front of the queue
    let added = false;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (prevCache.has(it.key) || queued.has(it.key)) continue;
      if (now < (retryAfter.get(it.key) ?? 0)) continue;
      queued.add(it.key);
      queue.unshift(it);
      added = true;
    }
    if (added) void pump();
  };

  return {
    maxContracts: 150,
    async read(req) {
      ensureDay(Date.now());
      const out = new Map<string, OiLeg>();
      const byKey = new Map<string, { exchange: string; token: string; id: string }>();
      const needPrev: { exchange: string; token: string; key: string }[] = [];
      for (const r of req.recs) {
        const key = `${r.exchange}|${r.token}`;
        byKey.set(key, { exchange: r.exchange, token: r.token, id: r.id });
        if (!prevCache.has(key)) needPrev.push({ exchange: r.exchange, token: r.token, key });
      }
      const byExchange = new Map<string, string[]>();
      for (const [k, v] of byKey) (byExchange.get(v.exchange) ?? byExchange.set(v.exchange, []).get(v.exchange)!).push(k.slice(v.exchange.length + 1));
      let first = true;
      for (const [exchange, tokens] of byExchange) {
        for (const part of chunk(tokens, ANGEL_QUOTE_BATCH)) {
          if (!first && gapMs > 0) await sleep(gapMs);
          first = false;
          await src.bucket.take();
          let rows: Record<string, unknown>[];
          try {
            rows = await rest.quoteFull(await src.get(), exchange, part);
          } catch (e) {
            if (e instanceof BrokerError && e.kind === 'auth') src.invalidate('open interest auth failure');
            if (out.size > 0 && !(e instanceof BrokerError && e.kind === 'auth')) return out; // keep what arrived before the hiccup
            throw e;
          }
          for (const q of rows) {
            const token = String(q.symbolToken ?? '');
            const key = `${exchange}|${token}`;
            const hit = byKey.get(key);
            if (!hit) continue;
            const prev = prevCache.get(key);
            const leg = legOf({
              oi: firstNumber(q, ['opnInterest', 'openInterest', 'oi']),
              prev: prev !== undefined && prev !== null ? prev : undefined,
              ltp: firstNumber(q, ['ltp']),
              pc: firstNumber(q, ['close']),
              vol: firstNumber(q, ['tradeVolume']),
            });
            if (leg) out.set(hit.id, leg);
          }
        }
      }
      if (needPrev.length > 0 && out.size > 0) enqueue(needPrev);
      return out;
    },
  };
}

export const ANGEL_INFO: BrokerInfo = {
  id: 'angel',
  name: 'Angel One',
  tagline: 'SmartAPI — free for Angel One clients',
  fields: [
    { key: 'apiKey', label: 'SmartAPI key', kind: 'secret', required: true, stays: 'server', pattern: '^[A-Za-z0-9_-]{6,64}$', maxLen: 64, help: 'The "API key" of your app on smartapi.angelone.in (My Apps).' },
    { key: 'clientCode', label: 'Client code', kind: 'text', required: true, stays: 'server', pattern: '^[A-Za-z0-9]{3,20}$', maxLen: 20, placeholder: 'e.g. A123456', help: 'Your Angel One login id.' },
    { key: 'pin', label: 'Login PIN', kind: 'secret', required: true, stays: 'server', pattern: '^[0-9A-Za-z]{4,20}$', maxLen: 20, inputMode: 'numeric', help: 'The PIN you use to log in to Angel One.' },
    {
      key: 'totp',
      label: 'Authenticator code or secret',
      kind: 'totp',
      required: true,
      stays: 'browser',
      pattern: '^([0-9]{6}|[A-Za-z2-7 =-]{16,128})$',
      maxLen: 128,
      inputMode: 'text',
      help: 'Paste the TOTP secret (the long text shown when you enabled the authenticator app) so HD Chart can make the 6-digit code for you — the secret stays in this browser. Or type today\'s 6-digit code each time.',
    },
  ],
  steps: [
    'Create a SmartAPI app at smartapi.angelone.in and copy its API key.',
    'Enable TOTP in your Angel One profile; keep the secret text it shows next to the QR code.',
    'Use your client code and login PIN.',
  ],
  cost: 'Free for Angel One clients.',
  feed: 'stream',
  feedNote: 'Live tick stream (WebSocket).',
  loginLife: 'Until about 00:30 IST the next day — HD Chart logs in again for you if details are saved on this device.',
  docsUrl: 'https://smartapi.angelone.in/docs',
  verified: 'none',
  caveats: ['Written from memory of the SmartAPI docs and not tested against a live account — check one chart against the Angel One app before trusting it.'],
};

/** The visitor's own Angel tokens as a TokenSource: no automatic re-login (the browser does that with the saved details). */
class FixedTokens implements TokenSource {
  readonly bucket: TokenBucket;
  private dead = false;
  constructor(
    private readonly tokens: AngelTokens,
    rps: number,
    burst: number,
    private readonly onDead: (reason: string) => void,
  ) {
    this.bucket = new TokenBucket(rps, burst);
  }
  get(): Promise<AngelTokens> {
    return this.dead ? Promise.reject(new BrokerError('login expired', 'auth')) : Promise.resolve(this.tokens);
  }
  invalidate(reason: string): void {
    if (this.dead) return;
    this.dead = true;
    this.onDead(reason);
  }
}

export const angelBroker: BrokerDef = {
  info: ANGEL_INFO,
  async connect(fields, ctx): Promise<BrokerLink> {
    const rest = new AngelRest(ctx.cfg, ctx.fetchImpl);
    const t = await rest
      .login({ apiKey: fields.apiKey, clientCode: fields.clientCode, pin: fields.pin, totp: fields.totp })
      .catch((e: unknown) => {
        // at login, a refusal in Angel's words (wrong PIN, wrong code, locked …) is a credentials problem: the visitor must change something
        if (e instanceof BrokerError && e.kind === 'bad_request') throw new BrokerError(e.message, 'auth', e.status, e.errorCode);
        throw e;
      });
    registerSecret(t.jwt);
    registerSecret(t.feed);
    let link: BrokerLink; // assigned just below; the callbacks only run later
    const src = new FixedTokens(t, ctx.cfg.rps, ctx.cfg.burst, (why) => link.onInvalid?.(why));
    link = {
      broker: 'angel',
      label: `Angel One · ${fields.clientCode}`,
      master: ctx.angelMaster,
      expiresAt: nextIst0030(Math.floor(ctx.now() / 1000)) * 1000,
      feedNote: ANGEL_INFO.feedNote,
      candles: new AngelCandleBackend(ctx.cfg, rest, src),
      trade: angelTrade({ base: ctx.cfg.angel.baseUrl, jwt: t.jwt, apiKey: fields.apiKey, localIp: ctx.cfg.angel.clientLocalIp, publicIp: ctx.cfg.angel.clientPublicIp, mac: ctx.cfg.angel.mac }),
      ltp: async (rec) => {
        await src.bucket.take();
        return rest.ltp(await src.get(), rec);
      },
      oi: angelOiSource(rest, src),
      makeUpstream: (events: UpstreamEvents): UpstreamLike => new UpstreamWs({ cfg: ctx.cfg, log: ctx.log, tokens: () => src.get(), now: ctx.now, events }),
      close: () => src.bucket.close(),
    };
    return link;
  },
};
