# HD Chart feed hub — environment variables

The hub is **optional**. Crypto (Binance) works from the static site alone. You only need the hub for **Indian market data**, **Forex** and **US / world markets**:
browsers cannot call brokers' streams or Yahoo's web service (missing request headers, CORS), and secrets must never be in the browser.

**Never put these values in the frontend, in a commit, or in a chat message.** Set them in your host's environment settings
(Render/Fly/Railway "Environment" tab) or in a local `.env` file that is git-ignored.

Run locally with a file: `npx tsx --env-file=.env server/index.ts` (or `npm start` after you add `--env-file` yourself).

## Pick one mode

| Mode | When | Variables |
|---|---|---|
| **owner** | You (and students you trust) share **your** Angel One session. One login, one stream, many viewers. | `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, `ANGEL_PIN`, `ANGEL_TOTP_SECRET` (all four) |
| **user** | Every visitor connects **their own** Angel One account (Publisher Login). Nothing of yours is shared. | `ANGEL_PUBLISHER_API_KEY`, `PUBLIC_BASE_URL` |
| **none** | No Indian data. Crypto and the SIMULATED demo still work. | nothing |

**Visitors can also bring their own broker in any mode** (see "Visitors bringing their own broker" below). With *none* mode and no
credentials at all, that is the simplest setup for students: you run an empty hub, everybody connects their own account.

Setting variables of both modes is a startup error. Setting only some owner variables is a startup error that names the missing ones.

### Owner mode extras
- `SHARED_FEED_CODE` — a passphrase visitors must enter once (stored as an HttpOnly cookie for 30 days). **Strongly recommended**: without it, anyone who finds the URL can use your Angel One session's data stream. Use 16+ random characters.
- `COOKIE_SECRET` — optional HMAC key for the unlock cookie. If unset it is derived from your owner credentials.
- `ANGEL_TOTP_SECRET` is the base32 text shown when you enable authenticator-app TOTP in your Angel One profile (not the 6-digit code).

### User mode extras
- `PUBLIC_BASE_URL` — the public `https://…` address of the hub. It is used for the broker redirect and to mark cookies `Secure`.
- Register `<PUBLIC_BASE_URL>/api/in/callback` as the redirect URL of your Publisher Login app in the Angel One developer portal.
- `ANGEL_PUBLISHER_LOGIN_URL` — optional override of the login page address (UNVERIFIED default).

## Visitors bringing their own broker (Upstox, Kotak Neo, Groww, Angel One)
On by default in every mode. Visitors sign in from the **Connect broker** screen; their credentials are held **in the hub's memory only**
(never on disk or in logs) for the length of their session (max 12 h, or the broker's own expiry if shorter), and a visitor's own login always
takes priority over any shared feed. Nothing here is a *server secret* — there is nothing to set unless you want to change something:

| Variable | Default | Notes |
|---|---|---|
| `PERSONAL_LOGIN` | `1` | `0` switches visitor broker logins off (the Connect screen then only offers what the mode allows). |
| `UPSTOX_API_BASE` / `UPSTOX_ASSETS_BASE` | `https://api.upstox.com` / `https://assets.upstox.com` | Overrides for tests only. |
| `KOTAK_SESSION_BASE` / `KOTAK_CONFIG_URL` / `KOTAK_FEED_URL` | Kotak's official SDK values | Overrides if Kotak moves its hosts. Only Kotak hosts are trusted for the per-user base address the login returns. |
| `GROWW_API_BASE` / `GROWW_INSTRUMENTS_URL` | `https://api.groww.in` / Groww's public instruments CSV | Overrides for tests only. |

Fixed limits (not configurable): 6 sign-ins per minute per IP; 5 per 10 minutes per broker account (successful ones count too — protects a
visitor's account from loops); at most 60 concurrent visitor sessions; broker-requests are paced per session; at most 150 symbols are polled
for a Groww visitor. A hub restart forgets all visitor sessions — their browsers sign in again by themselves when they saved the details.

**Trust model:** the visitor's key/MPIN/PIN pass through this server once to sign in. Tell visitors who runs the hub; recommend that people
who do not know the operator run their own. Authenticator *secrets* are turned into one-time codes in the visitor's browser and never reach the hub.

**Groww costs money** on the visitor's side (a paid Trade API plan); the Connect screen says so before they type anything.

## Placing orders for visitors (off by default) — see [`docs/TRADING.md`](../docs/TRADING.md)
A visitor who is signed in to their own broker can send **limit orders** from the Trade tab. Brokers accept API orders only from a registered **static IP**, so the
visitor pastes an HTTP/HTTPS proxy that has their own static IP; only order requests go through it, and the hub refuses to send an order until it has seen the
proxy give a *different* IP from the server's. **Nothing here is on unless you set `TRADING_ENABLED=1`.**

| Variable | Default | Notes |
|---|---|---|
| `TRADING_ENABLED` | off | `1` lets visitors send real orders through their own broker login. |
| `TRADE_ALLOW_DIRECT` | off | `1` lets orders leave from this server's own IP — only if this server really has the static IP the broker knows (you run it yourself on a fixed IP). |
| `TRADE_ALLOW_PRIVATE_PROXY` | off | `1` allows a proxy address that is private / loopback. Tests and local setups only. |
| `IP_ECHO_URL` | `https://api.ipify.org?format=json` | What answers "which IP do you see me as" for the proxy check. |
| `TRADE_MAX_QTY` / `TRADE_MAX_VALUE` | `500` / `100000` | Largest order: shares / rupees. |
| `TRADE_PRICE_BAND_PCT` | `10` | A limit price further than this % from the freshly read last price is refused. |
| `TRADE_ALLOW_FNO` | on | `0` refuses every option order (shares still work). |
| `TRADE_MAX_LOTS` / `TRADE_FNO_PRICE_BAND_PCT` | `10` / `30` | Option orders: most lots in one order, and the price band (options move fast, so wider than a share's). |
| `TRADE_ORDERS_PER_MIN` | `10` | Orders per visitor per minute (one at a time, no identical order within 10 s regardless). |
| `TRADE_ARM_MINUTES` | `60` | How long live trading stays armed once the visitor arms it. |

Tokens and the proxy login are held **in memory only** (never on disk or in logs, redacted if they would ever be logged); the proxy login is never sent back to the browser.
The operator can read them in memory by changing the code — use your own hub for live trading. **The order code of all four brokers is unverified against real accounts**
(see below). Try the whole flow with fakes: `MOCK_TRADE=1 MOCK_DELAYED=1 npm run hub:mock:personal`.

## Free delayed prices, Forex, US and world markets (no login) — Yahoo Finance, unofficial
**On by default.** Without any broker, the hub serves NSE/BSE prices about 15 minutes behind, Forex (EUR/USD, USD/INR, gold …), and
US / world indices and stocks (`US:AAPL`, `US:SPX`, `LSE:SHEL`, `XETRA:DAX`, `TSE:7203`, `HKEX:0700` …),
from Yahoo Finance's public chart web service. Every such chart is labelled **DELAYED** (never LIVE) with the measured age of the
latest price in its tooltip — e.g. "Yahoo Finance (unofficial) · prices about 15 min behind — not live".

| Variable | Default | Notes |
|---|---|---|
| `DELAYED_FEED` | `1` | `0` / `false` / `off` switches it off. Indian symbols are then locked until a broker is connected, and there is no Forex, US or world data. |
| `YAHOO_BASE_URL` | `https://query1.finance.yahoo.com` | Override if Yahoo moves the host, or to point tests at a fake. |
| `DELAYED_POLL_MS` | `15000` | How often each *watched* symbol is asked for (5000–600000). **Stretched automatically when many symbols are watched** so that all together stay under about one price request per 0.7 s (20 symbols → each every ~14 s, 60 → every ~42 s). Closed markets are polled every 5 minutes regardless. If Yahoo starts refusing the hub's requests (HTTP 429), set `30000` or more. |
| `DELAYED_MAX_SYMBOLS` | `60` | Most symbols watched at once across **all** visitors (1–200). This is the cap on how hard you hit Yahoo. |

How it behaves:
* **One shared link for everybody** — it needs no account, so the hub fetches each symbol once and fans the result out to all viewers.
* **A connected broker always wins for Indian prices.** The visitor's own session (their live feed) replaces the delayed feed for NSE/BSE;
  **Forex stays on the free feed** even then, because none of the four brokers carries it. *Disconnect* falls back to DELAYED.
* A symbol Yahoo cannot serve (futures, options, some indices) says so; it is not guessed. **Futures and options come from a connected broker, not from this feed** (see below).
* If Yahoo refuses (rate limit, block, outage) the chart shows STALE/OFFLINE with the reason. It never shows an old price as current.
* **US and world symbols never use a broker** — they are always the free feed's, whoever is signed in. The ids are `EXCHANGE:TICKER` with the
  exchange one of `US TSX B3 LSE XETRA EPA AMS SWX BME MIL STO EU TSE HKEX SSE SZSE KRX TWSE SGX ASX` (`EU` = pan-European indices only). Any plausible
  ticker of those exchanges is passed to Yahoo as typed; if Yahoo has no such symbol the request fails with its message — nothing is invented.
  Each exchange has its own hours and time zone (`shared/markets.ts`, daylight saving included): intraday bars start at that exchange's open,
  daily bars at its local midnight, weekly bars on Monday 00:00 local. Quiet markets are polled every 5 minutes (20 minutes' grace after the bell).
  **Not modelled:** holidays, lunch breaks, pre/post-market. The 60-symbol cap above counts these too — raise `DELAYED_MAX_SYMBOLS` if many viewers watch many markets.
* Forex hours are modelled as Sunday 22:00 UTC → Friday 22:00 UTC; candles are aligned to UTC (so 4h/1D bars match other forex charts).

**Be clear-eyed about what this is:**
* It is Yahoo's **unofficial** web service: no contract, no key, no SLA, and Yahoo's terms limit it to **personal use**. It can change or stop
  at any time. If you run a hub for many students or anything commercial, that is *your* decision to take against Yahoo's terms —
  or set `DELAYED_FEED=0`.
* Free hosts' IP ranges are sometimes rate-limited or blocked by Yahoo. If that happens the badge says so; switch the feed off or host elsewhere.
* **NSE and BSE are not scraped.** Their own websites forbid automated copying, and exchange data for display is licensed. Yahoo's delayed
  copy is the free route; the exchange-licensed route is a broker.
* The response formats, symbol names (`RELIANCE.NS`, `^NSEI`, `EURUSD=X`…), history lengths and the real delay were written from
  recollection and tested against a **fake** — see "What is verified" below.

## Web and security
| Variable | Default | Notes |
|---|---|---|
| `PORT` | `8787` | Most hosts inject this. |
| `HOST` | `0.0.0.0` | |
| `ALLOWED_ORIGINS` | same origin only | Comma-separated extra browser origins (CORS + WebSocket Origin check), e.g. a Cloudflare Pages URL if the client is hosted separately. |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front (Render = 1). Needed so per-IP limits see the real client IP. |
| `COOKIE_SAMESITE` | `lax` | `none` only for a cross-site client; requires https. |
| `DIST_DIR` | `./dist` | Built client served by the hub (skip if you host the client elsewhere). |

**Recommended deployment:** let the hub serve the built client too (same origin). It needs no CORS, and cookies stay first-party.

## Tuning and endpoints
| Variable | Default | Notes |
|---|---|---|
| `ANGEL_RPS` / `ANGEL_BURST` | `2` / `3` | Candle requests per second to Angel (per account). Raise only if Angel allows it. |
| `ANGEL_SUB_LIMIT` | `900` | Max (token, mode) stream subscriptions per broker session. |
| `ANGEL_MAX_DAYS_JSON` | built-in table | Per-interval max days per `getCandleData` call, e.g. `{"1m":30}`. **The built-in table is from memory and unverified**; if Angel rejects a range, lower the value here. |
| `ANGEL_BASE_URL` / `ANGEL_WS_URL` | Angel production | Overridden by the mock launcher. |
| `ANGEL_WS_AUTH_BEARER` | off | Set `1` if the stream wants `Authorization: Bearer <jwt>` instead of the raw token (UNVERIFIED which). |
| `ANGEL_CLIENT_LOCAL_IP`, `ANGEL_CLIENT_PUBLIC_IP`, `ANGEL_MAC` | placeholders | Sent in the `X-Client…` headers Angel asks for. |
| `INSTRUMENT_MASTER_URL` / `INSTRUMENT_MASTER_FILE` | Angel's file | The symbol list (refreshed daily, cached in `DATA_DIR`). A cache written from another URL is never reused. |
| `DATA_DIR` | `./data` | Instrument cache only. No credentials are ever written to disk. |

## Test without a broker account
```bash
npm run build
npm run hub:mock             # mock Angel One + hub on http://localhost:8787
npm run hub:mock:personal    # empty hub + a FAKE Groww: try the Connect screen at http://localhost:8788
MOCK_DELAYED=1 npm run hub:mock:personal   # same, plus a FAKE Yahoo: the DELAYED badge, Forex search and the broker-takes-over flow
MOCK_TRADE=1 MOCK_DELAYED=1 npm run hub:mock:personal   # same, plus order placing ON, a fake order API and a FAKE static-IP proxy on :8798 (docs/TRADING.md)
```
Every Indian price in these modes is synthetic. The first shows **SIMULATED DATA — NOT REAL PRICES**; the second is only for trying the
Connect screen — type Groww API key `GROWWAPIKEY-0123456789ABCDEF` and authenticator secret `JBSWY3DPEHPK3PXP` (fake test values).
Never point a real deployment at it.

## What is verified and what is not
Verified by tests (`npm test`): the hub's own logic — fan-out, reference counting, reconnects, chunking, aggregation, login
flows, rate limits, hostile input — against the mock broker.

**Not verified against the real Upstox, Kotak Neo or Groww services either** — each adapter (`server/brokers/*`) was written from the
broker's published docs/SDK and tested against fakes. Two safety nets exist because of that: candle sets with shifted or out-of-range
times are refused, and a stream's first price must agree (±25 %) with the broker's own quote. Compare one chart per broker with its own app.

**Order placing is not verified against any real broker** — the four order adapters (`server/brokers/*Trade.ts`) were written from published docs and tested against local stand-ins and a fake proxy only;
the Trade tab says so on every visit. Kotak Neo's is the least certain.

**Not verified against the real Yahoo Finance service** (the build sandbox could not reach it): the chart response shapes, symbol mapping
for NSE/BSE stocks and indices and forex pairs, how many days of 1m/5m/1h history it returns, whether it is really ~15 min behind for each
exchange, forex delay (assumed seconds), rate limits, and whether it answers requests from your host's IP. The code treats every shape defensively
(an unexpected reply becomes an error message, not a wrong price), and the browser test `scripts/delayed-e2e.mjs` exercises the full path against a
fake with synthetic prices. **First real run:** open an NSE stock and EUR/USD, compare the last price and the badge's stated delay with
Yahoo's own page or your broker app.

**Not verified against the real Angel One service** (the build sandbox could not reach it): login and profile response shapes,
the stream's upgrade headers, binary frame layouts and price divisors, per-interval candle limits, error codes, the Publisher
Login URL. Each of these is isolated in `server/angel/*` with an `UNVERIFIED` comment. First real run: start the hub, open
`/health`, then compare one chart against Angel One's own app before trusting it.

## Futures & options (no new environment variables)

Each visitor's connected broker (Angel One, Upstox, Kotak Neo or Groww) supplies its own contract list, so there is nothing to configure on the server. The hub serves it to that visitor only:

* `GET /api/in/fno/underlyings?q=&limit=` — the underlyings that have contracts (needs a connected broker; 401 otherwise).
* `GET /api/in/fno/chain?u=NIFTY&expiry=2025-12-30` — expiries, the future, and calls/puts per strike with lot and tick size.
* `GET /api/in/fno/oi?u=NIFTY&expiry=2025-12-30&centre=24500&strikes=40` — open interest (and the previous close's figure, when the broker sends it) for the future and the strikes around `centre`, as many as the broker's
  request limits allow (Upstox about 600 contracts in one call, Kotak Neo 160, Angel One 150 in batches of 50 about a second apart, Groww 30 — one request each). One snapshot is shared by everyone who asks within 15 seconds
  (`timing.oiTtlMs`), so several browsers on one chain cost the broker one call. `404 oi_unavailable` = this broker's adapter has none, `502 oi_empty` = the broker answered with no open interest, `401 login_required` = sign in again.
  Needs a connected broker; the free delayed feed has no open interest.

Contracts are ordinary symbols on the `NFO` exchange, e.g. `NFO:NIFTY30DEC2524000CE`, `NFO:RELIANCE30DEC25FUT`; they chart, stream and join watchlists like any other symbol. The broker code is written from
documentation and tested against stand-ins only (see *Honest limitations* in the README). **Orders on futures and options are refused** by the order gate whatever the mode. Each connection may hold
`limits.maxSubsPerSocket` live prices (60 by default, in `server/config.ts`), shared by the chart, the watchlist and the option chain, so the chain only streams the strikes around the money.

## How fast charts load (no settings, for information)

* **History is fetched in fixed chunks and cached.** A broker or Yahoo only returns a limited number of days per request, so a long chart is several requests. They are now made a few at a time
  (`candleConcurrency`, 3; the broker's own pacing still sets the real rate) and every chunk that lies entirely in the past is kept for hours — a second visit to the same chart only asks for the newest
  chunk. 1-hour and 4-hour charts share their chunks. Before, they were fetched one after another and nothing was reused.
* **The page draws from the newest 400 bars first** and brings the older ones in behind the picture (the view does not move). This applies to the Indian, forex, US and world views.
* **The browser remembers the symbols it has looked up** (name, exchange, tick size — no prices, no logins) for a week, so a reload does not wait for that lookup.
* Free hosts **sleep when idle** (see `docs/DEPLOY.md`): the first visit after a sleep waits for the wake-up whatever the code does.
* `node scripts/perf-india.mjs [latencyMs]` times all of this against the fake Yahoo with a realistic delay.
