# Where free market data can come from

Survey of the [public-apis](https://github.com/public-apis/public-apis) list (its *Finance*, *Currency Exchange* and *Cryptocurrency*
sections) for sources HD Chart could use, plus what is actually built. The **Auth / HTTPS / CORS** columns below are copied from that
list; "free-plan limits" and "carries NSE/BSE?" were **not** checked unless it says so. Plans and limits change — read each provider's own page.

## What is built

| Data | Source | Cost | Status |
|---|---|---|---|
| Crypto | Binance public REST + WebSocket, from the browser | free, no key | adapters unit-tested; **never run against live Binance** |
| NSE/BSE, live | your own broker: Upstox, Kotak Neo, Groww, Angel One (through the hub) | broker's terms (Groww is paid) | tested against fakes only |
| NSE/BSE, ~15 min delayed, no login | Yahoo Finance's **unofficial** chart web service (through the hub) | free, no key | tested against a fake only — see below |
| Forex, delayed, no login | the same Yahoo service (`EURUSD=X` style symbols) | free, no key | same |

**Note on the name "Yahoo Finance" in public-apis:** that list's entry is *yahoofinanceapi.com*, a separate keyed third-party service. HD Chart's
free feed does **not** use it; it uses Yahoo's own public chart endpoint, which is unofficial and has no key, contract or SLA.

**What is *not* used, on purpose:** scraping nseindia.com or bseindia.com. Their terms forbid automated copying and exchange data for display
is licensed — the licensed route is a broker feed.

## Candidates from public-apis, if you want a second (official, keyed) free source

All of these need you to register for a key and keep it in a **server environment variable** — never in the frontend or in chat.

| Provider | Covers (per its listing) | Auth · HTTPS · CORS | Notes |
|---|---|---|---|
| [Twelve Data](https://twelvedata.com/) | stocks, forex, crypto — real-time and historical | apiKey · yes · unknown | Free plan looked like 8 requests/min and 800/day on its pricing page when checked during this build — **confirm**. Best-documented option for forex. Whether NSE/BSE is on the free plan: **not checked** |
| [Finnhub](https://finnhub.io/docs/api) | real-time REST **and WebSocket** for stocks, currencies, crypto | apiKey · yes · unknown | Free-plan limits and forex/India coverage: not checked |
| [Alpha Vantage](https://www.alphavantage.co/) | realtime and historical stock data | apiKey · yes · unknown | Free-plan limits not checked |
| [EOD Historical Data](https://eodhd.com/) | real-time and historical, "150+ exchanges" | apiKey · yes · yes | NSE/BSE coverage and delay on the free plan: not checked |
| [Marketstack](https://marketstack.com/) | worldwide real-time, intraday, historical | apiKey · yes · unknown | not checked |
| [TickerLayer](https://tickerlayer.com) · [Finage](https://finage.co.uk) | stocks, forex, crypto, indices | apiKey · yes · unknown | not checked |
| [Polygon](https://polygon.io/) | historical stock data | apiKey · yes · unknown | US-centric; not checked |
| [FreeForexAPI](https://freeforexapi.com/Home/Api) | real-time rates, major pairs | none · yes · **no CORS** | No key, but rates only (no candles) and hub-side only |
| [Exchangerate.dev](https://exchangerate.dev/docs) | live and historical FX, 168 pairs back to 1999 | none · yes · unknown | Rates/time series, no intraday candles known |
| [Frankfurter](https://frankfurter.dev) · [Currency-api](https://github.com/fawazahmed0/currency-api#readme) | daily exchange-rate series | none · yes · yes | **Daily only** — fine for a daily chart, not for intraday |
| [Goldprice.dev](https://goldprice.dev/docs) · [Metal Sentinel](https://metal-sentinel.com/endpoints) | gold/silver/metals spot | none / apiKey · yes · unknown | Metals only |

**Honest reading of this list:** public-apis is a directory of APIs, not a vetted data-quality list, and it says nothing about whether a free
plan carries Indian exchanges or intraday candles. Realistically, for forex a keyed provider like Twelve Data would be an *official* upgrade over
the unofficial Yahoo route; for Indian equities, a broker feed remains the licensed way to get real-time prices. Adding a provider means one
new adapter in `server/brokers/` against the existing `CandleBackend` / `UpstreamLike` contract — it was not built because it needs your key and
a real test against the provider.

## ZeroProp

Where ZeroProp's own forex numbers come from could **not** be determined from here (its site would not be fetched by the tooling available),
so no claim is made. To find out: open ZeroProp in a browser → DevTools → **Network** tab → watch the requests/WebSocket frames while a forex
price updates; the host name is the source. Or look at ZeroProp's server code/environment-variable *names* (not the values).
