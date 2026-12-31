// Express app for the hub: JSON API under /api/in/*, /health, and (when a build exists) the static client.
// Security: helmet + explicit CSP, strict query validation, per-IP rate limits, Origin check on every state-changing request,
// CORS only for ALLOWED_ORIGINS, HttpOnly cookies, 4 KiB bodies, no secrets in any response or log line.

import { existsSync } from 'node:fs';
import path from 'node:path';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { COOKIE_SID, COOKIE_STATE, COOKIE_UNLOCK, parseCookies, serializeCookie, type CookieOpts } from './auth';
import { HttpError, type Hub } from './hub';
import { COOKIE_PERSONAL, serializePersonalIds, type PersonalSession } from './personal';
import { TradeError } from './trade/types';
import { clientIp, WindowLimiter } from './util/ip';
import { sleep } from './util/bucket';
import { CONNECT_HOSTS, SANDBOX_CSP } from '../shared/csp';

export { SANDBOX_CSP };

const num = (v: unknown): number => (typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : NaN);

export function createApp(hub: Hub): express.Express {
  const cfg = hub.cfg;
  const L = cfg.limits;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);
  app.set('etag', false);

  const httpLimit = new WindowLimiter(L.httpPerMin, 60_000, hub.now);
  const staticLimit = new WindowLimiter(L.staticPerMin, 60_000, hub.now);
  const unlockLimit = new WindowLimiter(L.unlockPerMin, 60_000, hub.now);
  const unlockFails = new WindowLimiter(L.unlockGlobalFailPerMin, 60_000, hub.now);
  const ipOf = (req: Request): string => clientIp(req, cfg.trustProxy);

  const https = (cfg.publicBaseUrl ?? '').startsWith('https:');
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"], // Preact sets inline style attributes
          'img-src': ["'self'", 'data:', 'blob:'],
          'font-src': ["'self'", 'data:'],
          'connect-src': ["'self'", ...CONNECT_HOSTS],
          'worker-src': ["'self'", 'blob:'],
          'frame-src': ["'self'", 'blob:'],
          'object-src': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'self'"],
          ...(https ? { 'upgrade-insecure-requests': [] } : {}),
        },
      },
      crossOriginResourcePolicy: { policy: cfg.allowedOrigins.length ? 'cross-origin' : 'same-origin' },
      crossOriginEmbedderPolicy: false,
      strictTransportSecurity: https ? undefined : false,
    }),
  );
  // The script sandbox page needs its own, different policy (inline bootstrap + eval for the Blob worker, but NO network). Set it
  // after helmet so it replaces the app-wide header for this one document. Keep in sync with the <meta> in public/sandbox.html.
  app.use((req, res, next) => {
    if (req.path === '/sandbox.html') res.setHeader('Content-Security-Policy', SANDBOX_CSP);
    next();
  });
  app.use(compression());

  // CORS: only for the explicit allow-list. Same-origin requests need no headers.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && cfg.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-HDC-Account');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
      res.vary('Origin');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // Rate limit everything by IP (static is more generous than the API)
  app.use((req, res, next) => {
    const ip = ipOf(req);
    const isApi = req.path.startsWith('/api/');
    const ok = isApi ? httpLimit.hit('a|' + ip) : staticLimit.hit('s|' + ip);
    if (!ok) {
      res.setHeader('Retry-After', String(isApi ? httpLimit.retryAfterSec('a|' + ip) : staticLimit.retryAfterSec('s|' + ip)));
      return void res.status(429).json({ error: 'rate_limited', message: 'Too many requests. Slow down.' });
    }
    next();
  });

  // CSRF defence for everything that changes state: a browser request must come from an allowed origin
  app.use((req, _res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && !hub.originAllowed(req.headers.origin, req.headers.host)) {
      return next(new HttpError(403, 'forbidden_origin', 'Origin not allowed.'));
    }
    next();
  });

  const cookieBase = (): Pick<CookieOpts, 'secure' | 'sameSite'> => ({ secure: cfg.secureCookies, sameSite: cfg.sameSite });
  const noStore = (res: Response): void => void res.setHeader('Cache-Control', 'no-store');
  const json = express.json({ limit: L.maxBodyBytes, type: 'application/json' });

  app.get('/health', (_req, res) => {
    noStore(res);
    res.json({ uptime: Math.round(process.uptime()), ...hub.health() });
  });

  const api = express.Router();
  app.use('/api/in', api);

  api.get('/session', (req, res) => {
    noStore(res);
    res.json(hub.sessionInfo(hub.identityFromHeaders(req.headers.cookie)));
  });

  api.post('/unlock', json, async (req, res) => {
    noStore(res);
    if (cfg.mode !== 'owner' || !hub.gate.enabled) return void res.status(204).end(); // nothing to unlock
    const ip = ipOf(req);
    if (!unlockLimit.hit('u|' + ip) || unlockFails.peek('g') >= L.unlockGlobalFailPerMin) {
      res.setHeader('Retry-After', String(unlockLimit.retryAfterSec('u|' + ip)));
      return void res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again in a minute.' });
    }
    const code = (req.body as { code?: unknown } | undefined)?.code;
    if (!hub.gate.checkCode(code)) {
      unlockFails.hit('g');
      await sleep(250); // slows online guessing a little more
      return void res.status(401).json({ error: 'bad_code', message: 'Incorrect access code.' });
    }
    res.setHeader('Set-Cookie', serializeCookie(COOKIE_UNLOCK, hub.gate.issue(), { ...cookieBase(), maxAgeSec: cfg.timing.unlockTtlMs / 1000 }));
    res.status(204).end();
  });

  api.get('/login', (_req, res) => {
    noStore(res);
    const { redirect, state } = hub.beginLogin();
    // the state cookie must survive the cross-site redirect back from the broker: Lax (never Strict) is required for that
    const sameSite = cfg.sameSite === 'Strict' ? 'Lax' : cfg.sameSite;
    res.setHeader('Set-Cookie', serializeCookie(COOKIE_STATE, state, { secure: cfg.secureCookies, sameSite, maxAgeSec: cfg.timing.oauthTtlMs / 1000 }));
    res.redirect(302, redirect);
  });

  api.get('/callback', async (req, res) => {
    noStore(res);
    const cookies = parseCookies(req.headers.cookie);
    const clear = serializeCookie(COOKIE_STATE, '', { ...cookieBase(), maxAgeSec: 0 });
    try {
      const s = await hub.completeLogin(req.query as Record<string, unknown>, cookies[COOKIE_STATE]);
      res.setHeader('Set-Cookie', [serializeCookie(COOKIE_SID, s.id, { ...cookieBase(), maxAgeSec: cfg.timing.userSessionTtlMs / 1000 }), clear]);
      res.redirect(302, '/?india=connected');
    } catch (e) {
      const code = e instanceof HttpError ? e.code : 'login_failed';
      res.setHeader('Set-Cookie', clear);
      res.redirect(302, `/?india_error=${encodeURIComponent(code)}`);
    }
  });

  api.post('/logout', json, (req, res) => {
    noStore(res);
    hub.logout(hub.identityFromHeaders(req.headers.cookie));
    res.setHeader('Set-Cookie', [serializeCookie(COOKIE_SID, '', { ...cookieBase(), maxAgeSec: 0 }), serializeCookie(COOKIE_UNLOCK, '', { ...cookieBase(), maxAgeSec: 0 })]);
    res.status(204).end();
  });

  // ---- bring your own broker: the form is generated from this list, so adding a broker needs no client change
  api.get('/brokers', (_req, res) => {
    noStore(res);
    res.json({ enabled: cfg.personalLogin, brokers: cfg.personalLogin ? hub.brokerList() : [] });
  });

  api.post('/connect', json, async (req, res) => {
    noStore(res);
    const id = hub.identityFromHeaders(req.headers.cookie);
    const { session: s, accounts } = await hub.connectAccount(ipOf(req), req.body, id.personalAccounts ?? (id.personal ? [id.personal] : []));
    const infos = hub.connectedInfos(accounts, accounts[0]?.accountId);
    const mine = infos.find((x) => x.id === s.accountId) ?? infos[0];
    res.setHeader('Set-Cookie', serializeCookie(COOKIE_PERSONAL, serializePersonalIds(accounts.map((x) => x.id)), { ...cookieBase(), maxAgeSec: cfg.timing.personalSessionTtlMs / 1000 }));
    res.json({ connected: mine, accounts: infos });
  });

  api.post('/disconnect', json, (req, res) => {
    noStore(res);
    const id = hub.identityFromHeaders(req.headers.cookie);
    const accountId = typeof bodyOf(req).accountId === 'string' && bodyOf(req).accountId ? String(bodyOf(req).accountId) : undefined;
    const rest = hub.disconnectAccount(id, accountId);
    if (rest.length === 0) res.setHeader('Set-Cookie', serializeCookie(COOKIE_PERSONAL, '', { ...cookieBase(), maxAgeSec: 0 }));
    else res.setHeader('Set-Cookie', serializeCookie(COOKIE_PERSONAL, serializePersonalIds(rest.map((x) => x.id)), { ...cookieBase(), maxAgeSec: cfg.timing.personalSessionTtlMs / 1000 }));
    res.status(204).end();
  });

  api.post('/account/active', json, (req, res) => {
    noStore(res);
    const id = hub.identityFromHeaders(req.headers.cookie);
    const reordered = hub.setActiveAccount(id, bodyOf(req).accountId);
    const infos = hub.connectedInfos(reordered, reordered[0]?.accountId);
    res.setHeader('Set-Cookie', serializeCookie(COOKIE_PERSONAL, serializePersonalIds(reordered.map((x) => x.id)), { ...cookieBase(), maxAgeSec: cfg.timing.personalSessionTtlMs / 1000 }));
    res.json({ connected: infos[0], accounts: infos });
  });

  api.get('/search', (req, res) => {
    noStore(res);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q || q.length > 64) throw new HttpError(400, 'bad_query', 'q must be 1–64 characters');
    const limRaw = req.query.limit;
    const lim = limRaw === undefined ? 20 : num(limRaw);
    if (!Number.isInteger(lim) || lim < 1 || lim > 50) throw new HttpError(400, 'bad_query', 'limit must be 1–50');
    const scope = req.query.scope;
    if (scope !== undefined && scope !== 'in' && scope !== 'fx' && scope !== 'us' && scope !== 'world') {
      throw new HttpError(400, 'bad_query', 'scope must be in, fx, us or world');
    }
    res.json(hub.search(hub.identityFromHeaders(req.headers.cookie), q, lim, scope));
  });

  // ---- futures and options: step 1 the underlyings, step 2 one expiry's strikes (each contract is then an ordinary symbol id)
  api.get('/fno/underlyings', (req, res) => {
    noStore(res);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length > 40) throw new HttpError(400, 'bad_query', 'q must be at most 40 characters');
    const limRaw = req.query.limit;
    const lim = limRaw === undefined ? 300 : num(limRaw);
    if (!Number.isInteger(lim) || lim < 1 || lim > 300) throw new HttpError(400, 'bad_query', 'limit must be 1–300');
    res.json(hub.fnoUnderlyings(hub.identityFromHeaders(req.headers.cookie), q, lim));
  });

  api.get('/fno/chain', (req, res) => {
    noStore(res);
    const u = req.query.u;
    if (typeof u !== 'string' || !/^[A-Za-z0-9 &_-]{1,30}$/.test(u.trim())) throw new HttpError(400, 'bad_query', 'u (the underlying, e.g. NIFTY) is required');
    const e = req.query.expiry;
    if (e !== undefined && (typeof e !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e))) throw new HttpError(400, 'bad_query', 'expiry must look like 2025-12-30');
    res.json(hub.fnoChain(hub.identityFromHeaders(req.headers.cookie), u.trim().toUpperCase(), e as string | undefined));
  });

  // open interest of one chain: GET /fno/oi?u=NIFTY[&expiry=2025-12-30][&centre=24500][&strikes=40]
  api.get('/fno/oi', async (req, res) => {
    noStore(res);
    const u = req.query.u;
    if (typeof u !== 'string' || !/^[A-Za-z0-9 &_-]{1,30}$/.test(u.trim())) throw new HttpError(400, 'bad_query', 'u (the underlying, e.g. NIFTY) is required');
    const e = req.query.expiry;
    if (e !== undefined && (typeof e !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e))) throw new HttpError(400, 'bad_query', 'expiry must look like 2025-12-30');
    const cRaw = req.query.centre;
    if (cRaw !== undefined && !(typeof cRaw === 'string' && /^\d{1,9}(\.\d{1,4})?$/.test(cRaw) && Number(cRaw) > 0)) throw new HttpError(400, 'bad_query', 'centre must be a positive price');
    const centre = cRaw === undefined ? undefined : Number(cRaw);
    const sRaw = req.query.strikes;
    const strikes = sRaw === undefined ? 40 : num(sRaw);
    if (!Number.isInteger(strikes) || strikes < 1 || strikes > 150) throw new HttpError(400, 'bad_query', 'strikes must be 1–150');
    res.json(await hub.fnoOi(hub.identityFromHeaders(req.headers.cookie), u.trim().toUpperCase(), e as string | undefined, centre, strikes));
  });

  api.get('/candles', async (req, res) => {
    noStore(res);
    const { sym, interval, from, to } = req.query;
    if (typeof sym !== 'string' || typeof interval !== 'string') throw new HttpError(400, 'bad_query', 'sym and interval are required');
    const f = num(from);
    const t = num(to);
    if (!Number.isInteger(f) || !Number.isInteger(t)) throw new HttpError(400, 'bad_range', 'from and to must be UNIX seconds');
    res.json(await hub.candles(hub.identityFromHeaders(req.headers.cookie), sym, interval, f, t));
  });

  api.get('/quote', async (req, res) => {
    noStore(res);
    const sym = req.query.sym;
    if (typeof sym !== 'string') throw new HttpError(400, 'bad_query', 'sym is required');
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';
    res.json(await hub.quote(hub.identityFromHeaders(req.headers.cookie), sym, fresh));
  });

  // ---- placing orders through one of the visitor's connected broker accounts. Every route needs that login; the hub's TradeService enforces the rest.
  const personalOf = (req: Request): PersonalSession => {
    const id = hub.identityFromHeaders(req.headers.cookie);
    const hdr = req.headers['x-hdc-account'];
    const qAcct = typeof req.query.account === 'string' ? req.query.account : undefined;
    const bAcct = typeof bodyOf(req).accountId === 'string' ? String(bodyOf(req).accountId) : undefined;
    const want = (typeof hdr === 'string' && hdr.trim() ? hdr.trim() : undefined) ?? (qAcct?.trim() || undefined) ?? (bAcct?.trim() || undefined);
    const p = hub.findAccount(id, want);
    if (!p || p.expired) {
      throw new HttpError(401, want ? 'account_not_found' : 'login_required', want ? 'That broker account is no longer connected. Reconnect it or choose another.' : 'Connect your broker first.');
    }
    return p;
  };
  const bodyOf = (req: Request): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});

  api.get('/trade/status', (req, res) => {
    noStore(res);
    res.json(hub.trade.status(personalOf(req)));
  });
  api.post('/trade/proxy', json, async (req, res) => {
    noStore(res);
    res.json(await hub.trade.setProxy(personalOf(req), bodyOf(req).url));
  });
  api.post('/trade/proxy/clear', json, (req, res) => {
    noStore(res);
    res.json(hub.trade.clearProxy(personalOf(req)));
  });
  api.get('/trade/default-ip', async (req, res) => {
    noStore(res);
    res.json(await hub.trade.defaultIp(personalOf(req)));
  });
  api.post('/trade/ip-check', json, async (req, res) => {
    noStore(res);
    res.json(await hub.trade.checkIp(personalOf(req)));
  });
  api.post('/trade/arm', json, (req, res) => {
    noStore(res);
    const b = bodyOf(req);
    res.json(hub.trade.arm(personalOf(req), b.armed, b.confirm));
  });
  api.post('/trade/check', json, async (req, res) => {
    noStore(res);
    res.json(await hub.trade.check(personalOf(req), bodyOf(req).order));
  });
  api.post('/trade/order', json, async (req, res) => {
    noStore(res);
    res.json(await hub.trade.place(personalOf(req), bodyOf(req).order));
  });
  api.post('/trade/cancel', json, async (req, res) => {
    noStore(res);
    await hub.trade.cancel(personalOf(req), bodyOf(req).orderId);
    res.status(204).end();
  });
  api.get('/trade/orders', async (req, res) => {
    noStore(res);
    res.json({ orders: await hub.trade.orders(personalOf(req)) });
  });
  api.get('/trade/positions', async (req, res) => {
    noStore(res);
    res.json({ positions: await hub.trade.positions(personalOf(req)) });
  });

  api.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'Unknown API route.')));

  // ---- static client (only if a build exists)
  const dist = path.resolve(cfg.distDir);
  const indexHtml = path.join(dist, 'index.html');
  if (existsSync(indexHtml)) {
    app.use(
      express.static(dist, {
        index: false,
        etag: true,
        setHeaders(res, file) {
          if (/[\\/]assets[\\/]/.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          else res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/') || req.path === '/health') return next();
      if (path.extname(req.path)) return next(); // a missing asset is a 404, not index.html
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  // ---- errors
  app.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'Not found.')));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof HttpError || err instanceof TradeError) return void res.status(err.status).json({ error: err.code, message: err.message });
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.too.large') return void res.status(413).json({ error: 'too_large', message: 'Request body too large.' });
    if (e?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'bad_json', message: 'Invalid JSON.' });
    hub.log.error('unhandled request error');
    res.status(500).json({ error: 'internal', message: 'Something went wrong.' });
  });

  return app;
}
