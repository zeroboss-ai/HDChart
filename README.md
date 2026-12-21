# HD Chart

A premium, fast, multi-market charting terminal you can host for free — TradingView-style charts for **crypto** (Binance, real data),
**Indian markets** (NSE/BSE: free ~15-minute-delayed prices with no login, or live through your own broker account — Upstox, Kotak Neo, Groww or Angel One),
**US and world markets** (S&P 500, Nasdaq, FTSE, DAX, Nikkei, Hang Seng … plus stocks and ETFs of 19 exchanges, free and delayed)
and **Forex** (free, delayed), with drawing tools, replay, alerts, multi-chart layouts, order flow
(footprint, volume profile, depth heatmap), Smart-Money indicators and an **AI indicator studio** that writes indicators for you.

Built for one creator and his students. Desktop-first, works on phones. English UI.

> **Educational tool, not investment advice.** Every chart shows its feed state (LIVE / DELAYED / STALE / CLOSED / OFFLINE / SIMULATED).
> If it is not LIVE, do not trade off it. Demo data is always labelled **SIMULATED — NOT REAL PRICES**.

---

## What you get

| Area | What it does |
|---|---|
| **Charts** | Candles, hollow candles, Heikin-Ashi, bars, line, area, baseline, **footprint**; log/percent scales; 1m–1W; up to 6 charts in a grid with synced crosshair/time/symbol/interval; dark/light theme; time-zone switch. **Move the price scale by hand:** drag **up / down inside the chart** (a finger on a phone, the mouse on a computer) to move the price range; drag the **price axis** to stretch it; the **Auto** button in the bottom-right corner (or a double tap / double click on the price axis, *Fit all data*, or choosing another symbol) fits it to the bars again |
| **Data** | **Crypto:** Binance exact klines + live WebSocket, straight from the browser (no server needed). **India:** with no login, free **DELAYED** (~15 min) NSE/BSE prices; or live from your own broker (Upstox, Kotak Neo, Groww, Angel One) through the optional feed hub — pick a broker, fill in what it asks for once, and this device remembers it (live prices → candles, history from the broker). **Forex:** EUR/USD, USD/INR, gold and more, free and **DELAYED**, via the hub. **US & World:** ~35 world indices and ~490 stocks/ETFs of the US, Canada, Brazil, UK, Germany, France, Netherlands, Switzerland, Spain, Italy, Sweden, Japan, Hong Kong, China, Korea, Taiwan, Singapore and Australia — free and **DELAYED**, via the hub, each in its own exchange's hours and time zone; any other ticker can be typed in (`US:AMD`, `LSE:SHEL`, `TSE:7203`, `VOD.L`). **Demo:** simulated feed so the app always works |
| **Watchlists** | Several named lists, add/remove, **reorder** (drag the grip, or Alt+↑/↓, or the row menu), colour **flags**, collapsible **sections**, sort (name / change % / flag), import & export as text (TradingView-style: comma-separated, `###Section` headers), live prices that follow your candle colours. **Rows look like a phone broker app:** a round badge with the ticker's letters, symbol over name, the price over the **change in points and in %** (e.g. `−243.90 −0.94%`, with a real minus sign and the symbol's own decimals); bigger text on a phone. **Prices never blank out:** the last price of every symbol is kept on this device, so the list shows prices at once on every visit and when you come back from a chart or another tab, and a fresh price replaces it **in place** (a saved price is dimmed — hover for its time — until then). Saved in this browser |
| **Chart settings** | Candle colour presets (default, classic green/red, colour-blind-safe blue/orange, light & dark) or your own two colours; grid lines both / horizontal / vertical / none; **right-click menu** on the chart (price under the pointer, add alert at that price, copy price, fit, jump to latest, screenshot, compare, colours); **compare symbol** — a second symbol as a line on the same chart, on a shared % scale |
| **Drawing tools** | Trend line, ray, **arrow**, horizontal/vertical line, parallel channel, **pitchfork**, rectangle, **ellipse**, **brush** (freehand), Fib retracement, **Fib extension**, long/short position, measure, **price range**, **date range**, text note, with magnet, undo/redo, per-symbol persistence. The newer tools are in the "More drawing tools" flyout |
| **Trading** | A **Trade** tab with **Paper** (pretend ₹10,00,000, kept in your browser — always where a visit starts) and **Live** (real orders to your own Angel One / Upstox / Kotak Neo / Groww account, **limit orders only**, shares only, through your own **static IP** (pick the **Default IP** the internet sees for the server, or fill in a **static IP you bought** — IP/host, port, username, password — on the Connect screen or in the Live setup), behind an on-screen review, safety limits and an arm switch that is off by default); Paper also has Market / SL / SL-M; **right-click the chart to fill the ticket**, and open orders show as lines with a cancel chip. **Options can be bought and sold** — from the **Buy / Sell buttons under the symbol name on every chart**, or from the **option chain** (tap a price, then Buy or Sell → an order sheet with the same Paper / Live ticket); options are ordered in **lots**, Paper blocks a rough short margin, Live is limit-only. **Futures** can be charted and watched but not traded. **Live-order code has never been run against a real broker account** — see [`docs/TRADING.md`](docs/TRADING.md) |
| **Trader Mode** | One page for options traders — the default **Trade desk** is **Chart + Straddle price · Option chain with its trade ticket · Payoff at expiry · Positions cockpit**, with Quick trade, Key levels and an OI chart to add. **You build the screen:** drag the lines between panels (or use the arrow keys) to make the chart or any panel bigger or smaller; ✕ takes a panel off; ⋯ swaps it for another or adds one beside it; *Add panel*, ready-made *Layouts*, *Undo*, *Reset*; maximize any panel. Saved on this device. Trading: pick prices in the chain, set the **lots once**, press **Sell** or **Buy** (Single · Straddle · Strangle, optional **Hedge wings**, always reviewed first); the **Positions cockpit** has per-leg **Exit ½ · Exit · +1 lot · Roll**, an **Exit** menu (calls, puts, losing, winning, sold, bought — warns before leaving a sold leg without cover), a two-tap **Exit all**, **Undo** and simple **target / stop-loss rules** (Paper); Quick trade still builds straddle / strangle / iron fly. The strip shows the underlying, price, expiry, straddle price, PCR, open P&L and the **Paper \| Live** switch — see *Trader Mode* below |
| **On a phone** | Opens on the **watchlist**; **Watch** is the first tab of the bottom bar (Watch · Chart · **Trader** · **OI** · Trade · More — Trader and **Open Interest** are bar pages; Alerts is the bell at the top, and Draw is the **pen button** in the chart's header). Tap a symbol → its chart. **Smart Back:** the phone's Back button goes *chart → watchlist* instead of closing the app, and only Back from the watchlist leaves; a dialog or the drawing sheet closes first |
| **Replay** | Pick a bar, replay candle by candle at 0.5×–30× |
| **Alerts** | Price, trend-line and indicator-level alerts (checked when a bar closes) with sound + toast; built-in indicators only. **Run only while the tab is open** |
| **Indicators** | 35 built-in (MAs, RSI, MACD, Bollinger, Supertrend, ADX, VWAP, …) plus **Smart Money** (market structure, order blocks, fair-value gaps). All our own code, no Pine Script |
| **Order flow** | Footprint (bid×ask per price, delta, imbalances), volume profile, depth heatmap (Binance real depth, NSE cash stocks via the hub) |
| **AI indicator studio** | Describe an indicator in words → an AI model writes it → it is tested in a locked sandbox → the AI repairs its own mistakes → one click puts it on the chart. Or write your own JavaScript |

## Logo and name

The product is called **HD Chart**. The mark is the two letters **HD** in bold geometric shapes, and the word **Chart** (Inter Medium) sits after it on the same
baseline, so the lockup reads "HD Chart". The recommended design (style **cut**) has a rising price line slicing through the letters and ending in a blue dot; two
alternatives are kept ready: **ligature** (H and D share one stem, a blue full stop) and **candles** (the H is two candlesticks, one white and one blue).
`brand/hdchart-options.png` shows all three on dark, blue and white tiles, as lockups and at icon sizes.

| Where | What |
|---|---|
| `brand/` | `hdchart-mark-dark/light.svg/.png` (the bare mark), `hdchart-tile-dark/blue/white.svg/.png` (app-icon tiles), `hdchart-lockup-dark/light.svg/.png` (mark + "Chart", letters converted to outlines so no font is needed), `hdchart-options.png` (the three styles side by side) |
| `brand/options/<style>/` | the same vector files for the two styles that are not in use |
| `brand/archive-pbchart/` | the previous logo (a white P with a round hole and a blue dot) and its files, kept in case you want it back |
| `public/` | browser-tab icon (`favicon.svg`, `icon-32.png`), phone home-screen icon (`apple-touch-icon.png`, `icon-192/512.png`), `manifest.webmanifest` |
| `src/brand.ts` | the name (`HD Chart`), the mark's text (`HD`), the word (`Chart`) and the tagline |
| `src/app/Logo.tsx` | the logo in the top bar: the letters take the text colour (white on dark, black on light), the accent is always `#2962ff` |
| `scripts/hdchart-logo.mjs` | the logo's geometry and colours — plain path data, no masks or fonts, so the files open in Figma, Canva or a video editor |
| `scripts/make-wordmark.py` | outlines the word "Chart" from Inter (`brand/hdchart-wordmark.json`) |

**Change the logo:** edit `scripts/hdchart-logo.mjs` (or pick another style: `node scripts/make-icons.mjs ligature`), run `node scripts/make-icons.mjs`, then `npm run build`.
It rewrites every file above and `src/app/logoMarks.ts`. To rename the product, change `name` / `mark` / `word` in `src/brand.ts`, the title in `index.html` and `public/manifest.webmanifest`
(a unit test fails if they disagree). Saved data keys (`zt.workspace.v1`, `zt.draw.v1.*`, `pb.paper.v1`, `pb.proxy.v1`) and the `zt_ps` cookie keep their old prefixes on purpose, so renaming the
product does not erase anyone's watchlists, drawings, saved broker details or paper account.

## Quick start

Requirements: **Node 22+**.

```bash
npm install
npm run dev            # http://localhost:5173  (crypto + demo work immediately)
```

Production build and tests:

```bash
npm run build          # type-check + build to dist/
npm test               # 1,000+ unit/integration tests
npm run typecheck
```

Indian live data needs the optional **feed hub** (a small Node server) and your own broker credentials in **environment variables** —
see [`server/ENV.md`](server/ENV.md). You can try the whole Indian path **without** a broker account:

```bash
npm run build && npm run hub:mock   # mock Angel One on http://localhost:8787, prices are synthetic and labelled SIMULATED
```

**Never put API keys or passwords in frontend code, in a commit, or in a chat message.** Keys that belong to the *server's owner* go in
server environment variables. Keys that belong to a *visitor* are typed into the **Connect broker** screen (next section).

## Free delayed prices and Forex — no login

With the feed hub running, a visitor who has connected nothing still sees **NSE/BSE prices about 15 minutes behind** and **Forex**, with a
**DELAYED** badge whose tooltip shows the measured age of the newest price ("Yahoo Finance (unofficial) · prices about 15 min behind — not live").
It is never labelled LIVE. Press **Ctrl+K** and open the **Forex** tab to find EUR/USD, USD/INR, gold and others.

* **Source:** Yahoo Finance's **unofficial** public chart web service, fetched by the hub (browsers can't call it). One shared poll per symbol,
  however many people watch (default every 15 s, slower when many symbols are watched; at most 60 symbols at once — see `server/ENV.md`).
* **When you connect a broker**, your Indian prices switch to that broker's live feed. **Forex stays on the free feed** (none of the four brokers carries it).
  *Disconnect* returns you to DELAYED.
* **It is not licensed exchange data and has no guarantee.** Yahoo's terms limit it to personal use and it can change or stop without notice.
  NSE and BSE are deliberately **not** scraped — their sites forbid it. Operators who don't want this set `DELAYED_FEED=0`.
* **Unverified against the real service** (the build sandbox could not reach Yahoo): see *Honest limitations* below.
* Other free sources were surveyed from the [public-apis](https://github.com/public-apis/public-apis) list: [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md).

## Indian live data — each person connects their own broker

Open **Connect broker** (the locked-chart button, the feed badge, or *More → Connect broker*), pick a broker and fill in what it asks
for. The form is built from the hub's own list, so every field says what it is, where to find it, and **whether it stays in your
browser or is sent to the server**.

| Broker | You fill in | Prices | Cost (as far as we know — confirm with the broker) | Login |
|---|---|---|---|---|
| **Upstox** | Analytics Token | live ticks + depth | free with an Upstox account | ~1 year |
| **Kotak Neo** | Consumer key, mobile, UCC, authenticator code or secret, MPIN | live ticks | included with a Neo account | 1 trading day |
| **Groww** | API key + authenticator code/secret *or* API secret | **near-live** (polled about every 1.5 s, no depth) | **paid Trade API plan** (about ₹499/month when written) | until ~6 AM IST |
| **Angel One** | API key, client code, PIN, authenticator code or secret | live ticks + depth | free for clients | to ~00:30 IST |

**Remember on this device.** Ticked by default. Your details are saved in this browser's own storage (`localStorage`) and **never
uploaded for storage**; next visit the app signs in by itself. Optionally **lock them with a passphrase** (PBKDF2-SHA-256, 600,000
rounds → AES-256-GCM); the passphrase is never stored, so a forgotten one cannot be recovered — use *Forget saved details* and enter
them again. **Forget** removes them from the device; **Disconnect** ends the session on the server but keeps the saved details.
Tick *Remember* only on your own phone or computer: anyone using that browser profile can read details that are not passphrase-locked.

**Authenticator codes.** You can type today's 6-digit code, or paste the *secret* shown when you set up the authenticator. The secret is turned
into a code **inside your browser** and only the code is sent. A one-time code is never saved, so automatic sign-in on later visits works
only when you saved the secret (or the broker needs no code, like an Upstox token). Kotak/Angel/Groww-by-code sign in again by themselves
only with a saved secret.

**Protecting your broker account.** A login the broker *refuses* is never retried automatically (that could lock a Kotak account); automatic
tries are spaced out and capped (3 per 10 minutes), stop for the visit after any refusal or "slow down" reply, and stop after you press
*Disconnect*. The server also limits sign-ins (6 per minute per IP, 5 per 10 minutes per account).

**Trust, plainly.** Browsers cannot talk to brokers' live feeds directly, so the *hub* signs in for you. The values marked "sent to the
server" travel over HTTPS to the hub, which uses them to sign in and keeps them **in memory only** while you are connected (never on
disk, never in logs, redacted if they would ever be logged). The person running the hub could change its code, so **connect only through
a hub you run yourself or trust fully.** Running your own is free (see `docs/DEPLOY.md`).

## Trading — paper first, live through your own broker and static IP → [`docs/TRADING.md`](docs/TRADING.md)

*Trade → Paper* needs nothing. *Trade → Live* needs four things: the hub's operator has set `TRADING_ENABLED=1` (off by default), you are connected to your broker,
you chose where your orders leave from — **My static IP** (fill in the IP/host, port, username and password of the HTTP/HTTPS proxy you bought, for example from
staticip.in, on the **Connect screen** or in the Live setup; it can be filled in before you connect and is applied and checked right after sign-in) or the **Default IP**
(the IP the internet sees for the server, shown with a copy button; it carries orders only if the server's operator set `TRADE_ALLOW_DIRECT=1`) — and the **IP check**
passed (the IP is then shown so you can register it in your broker's API settings), and you **armed** live trading (it expires by itself). Every order is reviewed on screen first and checked again by the server
(quantity / value caps, price within ±10 % of the last price, tick size, one at a time, per-minute limit, no duplicates). **No broker's order code has been
tested on a live account by its author** — read the first-test routine in the doc before sending anything.

### Trading from the chart, and futures & options

* **Right-click a price on a share's chart** → *Buy limit at ₹…*, *Buy stop at ₹…*, *Sell limit at ₹…* or *Sell stop at ₹…*. It only **fills in the Trade ticket** — nothing is sent until you press the button
  (Live still goes through Check → Review & send). Open orders are drawn as dashed lines with a small chip you can click to cancel; positions are drawn as a solid line at their average price.
* **Paper** has four order types — Limit, Market, SL (stop-limit) and SL-M (stop-market). **Live stays limit-only, valid for the day**; the other three are not offered there.
* **Futures and options** can be **charted and watched** with any of the four brokers: *Option chain* (top bar, the chart's More menu, or the search box) lists the broker's underlyings, expiries
  and strikes, marks the strike nearest the price, streams live prices around it, and opens any contract as a chart or adds it to the watchlist. Contracts are ordinary symbols
  (`NFO:NIFTY30DEC2524000CE`). **Options can be ordered** (Paper in lots with a rough 12 %-of-strike short margin; Live limit-only, whole lots, ≤ `TRADE_MAX_LOTS`, inside a price band, switchable off with `TRADE_ALLOW_FNO=0`); **futures orders are refused** (the ticket says so, the paper book refuses, and the server's order gate refuses). Live option orders have only been run against stand-in servers — see *Honest limitations* below.
  It needs a connected broker: the free delayed feed does not carry them.
* **On a phone the option chain is a full-screen sheet** (like a broker's own chain), not a small card: the table takes about two thirds of a 390 px-tall-800 screen (13 strikes at once in the test),
  the long notes sit behind the **(i)** button, and the OI chart is drawn to fit the width (with many strikes it scrolls sideways at normal size). A landscape phone gets the same sheet, but with so little height
  the table is short there — rotate to portrait for the chain.
* **Open interest (like Sensibull's OI view)** — in the option chain, each strike gets **OI** and **change in OI** columns with bars (the strike with the most call OI is marked **R**, the most put OI **S**), a
  summary strip (**PCR**, **max pain**, **resistance / support**, total call and put OI, and the future's OI with a long-buildup / short-buildup / long-unwinding / short-covering reading), a **Qty / Lots**
  switch and an **OI chart** tab (calls and puts side by side per strike, with the price and max pain marked, and a *Change in OI* view). It comes from the broker's own quote call
  as a snapshot that refreshes about every 45 seconds — **not a stream**, and **only with a connected broker** (the free delayed feed has no open interest; nothing is scraped from NSE/BSE).
  Upstox sends the whole chain with the previous close's figure; Kotak Neo and Groww send it when their quote carries it; **Angel One's quote has no previous-close figure, so there is no
  "change" view with Angel One**. Broker request limits decide how many strikes are read (Groww answers one contract per request, so it reads only about 15 strikes nearest the money).

## Trader Mode — chart, option chain, positions and straddle on one page

Open it from **Trader** next to *Chart* at the top (a computer) or from the bottom bar (a phone). It needs a connected broker — the free delayed feed has no option prices. It follows the active chart's
underlying (or pick one from the strip), and choosing an underlying also puts its chart in the Chart panel.

* **The screen is yours.** It starts as the *Trade desk* layout (chart over straddle price, the chain with its ticket beside them, payoff and positions along the bottom); **Layouts** also has *Chart first*, *Cockpit*, *Chart + chain* and *OI desk*. A layout you saved earlier is left as it was.
  Drag the thin line between two panels to change their sizes (or focus it and use ← → ↑ ↓; Shift = bigger steps; double click = 50 / 50; a panel can never be squeezed out of sight, the smallest is 8 %).
  **✕** takes a panel off the screen and gives its room to the neighbour; **⋯ → Show here instead** swaps it for any panel that is not on the screen (Open interest chart, Key levels, Payoff…),
  **Add to the right / Add below** puts one beside it, **Add panel** puts one wherever there is the most room; **Undo** goes back up to 12 changes; **Reset** brings the default back. Saved in this browser only
  (not synced between your computer and your phone).
* **Panels:** *Chart* (with your **breakevens**, **short strikes** and **hedge strikes** drawn on it — switch each off with its chip), *Option chain* (price, OI and change in OI by strike, your held strikes marked, and under it the
  **trade ticket**), *Positions* (the cockpit, below), *Straddle price* (the at-the-money call + put through today's session, with day change, high / low and the **expected move**), *Quick trade*,
  *Payoff at expiry*, *Key levels* (support, resistance, max pain, PCR) and the *Open interest chart*.
* **The chain ticket.** There are no per-row Buy / Sell buttons any more. Choose **Single** (tap a call or put price), **Straddle** (tap either price in a strike's row) or **Strangle** (tap a call price, then a put price); the ticket shows the
  prices added up and the money for your lots, then **Sell** or **Buy** opens the review. **Hedge wings** (selling a straddle or strangle) also buys a call and a put three strikes further out so the loss has a limit; the review shows the exact
  strikes. **Limit / SL…** on a single contract opens the full order sheet. One **lots** box serves the ticket and Quick trade.
* **The Positions cockpit** (Paper): sold legs first, then bought. Per leg: **Exit ½** (half the lots), **Exit**, **+1 lot**, **Roll** (close the leg and open the same lots at a nearer or farther strike, with the cash difference shown;
  both orders go together or not at all). **Exit ▾** takes out a group (all calls, all puts, losing, winning, sold, bought) and warns first when that would leave a sold leg without its hedge. **Exit all** needs a second tap. Every exit shows a toast
  with **Undo**, which puts the paper book back exactly — only while nothing else has changed it. The summary shows open P&L, how much of the credit you have captured, paper margin, max profit / loss and break-evens (these need a tall enough panel).
  **Risk rules** tab: a target and/or stop-loss in ₹ for the position; when open P&L crosses it, everything is exited at the market price (Paper).
* **Quick trade** builds a **straddle, strangle (±2 strikes) or iron fly** in lots, shows every leg, the money in or out, the margin estimate and the payoff picture, and only places anything after **Review → Place**.
  All legs go in together or not at all (if one is refused nothing is placed). Every exit is an opposite market order in Paper.
* **On a phone:** the chart sits on top (**Small / Medium / Large**, or hidden), the other panels are tabs under it (⋯ chooses which), and a bar at the bottom always shows the open P&L, the **Paper \| Live** switch and
  **Exit all** (two taps). The Positions tab shows each leg as a card with four big buttons. The drawing tools moved from the bottom bar to a **pen button** in the chart's header.

**What it is not (read this):** the straddle line is the five-minute *closes* of the ATM call and put added together — a line, not a candlestick chart, today only. The payoff picture is the value **at expiry only**
(no time value, no Greeks, no implied volatility), and counts only your **Paper** positions in this underlying and expiry. The **expected move** is simply the straddle price — a rough guide, not a promise.
**Several orders at once are Paper only**: in Live the review explains this and offers to switch to Paper; in Live you place one contract at a time from the chain, through the same order sheet and the same server
gates as the Trade tab (**live F&O orders have never been run against a real account**). Live broker positions are listed read-only — **the cockpit's exits, +1 lot and Roll are Paper only** (broker position names cannot be matched to the chain's contracts, so nothing is sent from there). The paper margin
is 12 % of the sold strikes with no benefit for the bought wings (an iron fly, or a straddle with wings, looks more expensive than a broker would charge; the cockpit labels it *Margin (paper)*).
**Risk rules run only while the Trader page is open in this browser** (they are checked in the page, not on a server), only on Paper positions, and watch the open P&L of this underlying; close the tab and nothing is watching.
**Undo** covers the paper book only, one step, and refuses when anything changed since. The cockpit's cover warning is a rough guide (a hedge that covers two sold strikes is counted for each). There is no India VIX (no data source), and panels cannot be dragged to a new place — swap, split or remove them instead.

## Reading comfort — text size, number font, contrast

The first version had small type (about a third of the characters were 11 px or smaller), pale grey secondary text, and monospace numbers. That tires the
eyes over a long session. What changed, and what you can set (**Settings tab → Display**, saved on this device only):

* **Text size** — Small / Default / Large / Extra large. One scale (`--ts`) multiplies every font size in the app, the sidebar and dialogs grow with it, and
  the chart's own axis and label text follows (12 → 14 → 16 px). Try **Large** if the default still tires your eyes.
* **Numbers** — *Clean* (default: the same font as the labels, with equal-width digits so columns stay aligned) or *Monospace* (the old look).
* **Text contrast** — Normal (every text colour meets WCAG AA, 4.5 : 1, in both themes) or High (brighter text, stronger borders).

Measured with `node scripts/text-audit.mjs` on the same simulated chart screen (the *before* figures are from the previous build, measured the same way):

| | before | now |
|---|---|---|
| characters at 11 px or smaller | about 33 % | 2 % (a drop-down arrow and one brand word) |
| characters below AA contrast, dark / light theme | 39 % / 59 % | 0 % / 0 % |
| characters in the monospace font | about 33 % | 0 % |

`node scripts/display-e2e.mjs` checks the buttons, that the text and the chart axis really grow, saving across a reload, damaged saved data, and that nothing
overflows sideways at Extra large on desktop (1440 and 1280) and a phone (390). These are measurements of the screen, **not of anyone's eyes** — comfort is
personal, so use the three settings to find yours.

## Speed and refresh rates

**What "refresh rate" means here — two different things:**

1. **How often the screen redraws.** The chart redraws only when something changed (a tick, a drag, a zoom), at your screen's own rate — 60 Hz on most
   screens, up to 120 Hz on newer ones. A chart that is sitting still costs almost nothing.
2. **How often a new price arrives.** That is set by the feed, not by the chart. HD Chart draws every price it receives — nothing is thinned or
   averaged — so a price shows on the next screen redraw (about 16 ms on a 60 Hz screen).

| Feed | How a price reaches you | How often |
|---|---|---|
| Angel One, Upstox, Kotak Neo (your own login) | the broker's live socket, passed straight through by the hub | every tick the broker sends (the broker decides the rate; not measured here) |
| Groww (your own login) | the hub asks Groww's last-price call | every **1.5 s** (measured end to end: gaps 1.48–1.52 s). Groww has no tick stream |
| Free delayed feed (Yahoo, NSE/BSE about 15 min behind, no login) | the hub asks Yahoo | every **15 s** per symbol (measured: 15.0–16.1 s), slower with many symbols (never faster than one request per 0.7 s in total; 20 symbols → 14 s, 60 → 42 s). The first price shows within about half a second of opening a symbol |
| Crypto (Binance) | Binance's public socket from the browser | Binance's own rate for candle updates (not measured here), every trade for footprint / volume profile, and the order-book depth stream asked for at 100 ms |
| Option chain open interest | the broker's quote call | a snapshot every ~45 s (not a stream) |

So: **live brokers are as fast as the broker's own stream; Groww is 1.5 s; the free feed is 15 s and 15 minutes late.** The Groww and free-feed
rates above were measured against stand-ins that answer instantly (`scripts/perf-feed-cadence.mjs`); a real Yahoo or Groww adds its network time,
and a polled price that did not move produces no change on screen. The streaming brokers' and Binance's own rates were not measured here.

**How smooth is it?** Measured in real Chrome on the build machine (`scripts/perf-terminal.mjs`) — **2 CPUs and no graphics card**, so every
picture is drawn in software: a *pessimistic* machine, normal laptops and phones draw with a GPU. Frame time 16.7 ms = a perfect 60 fps.

| Case | frames/s | 95th-percentile frame | main thread busy |
|---|---|---|---|
| 1 chart, live ticks | 60 | 16.8 ms | 6 % |
| 1 chart + 4 indicators (EMA, Bollinger, RSI, MACD), live ticks | 60 | 16.8 ms | 19 % |
| …same, ticks 10× faster than the simulator's | 60 | 16.7 ms | 54 % |
| …same, dragging and zooming | 60 | 16.8 ms | 42 % |
| Footprint chart · volume profile + depth heatmap | 60 | 16.7 ms | 8 % · 21 % |
| Retina screen (2× pixels), 1 chart + 4 indicators, live / dragging | 59 / 60 | 16.8 ms | 20 % / 43 % |
| 4 charts (2 × 2), 4 indicators each, live / dragging one | 55 / 57 | 33 ms | 43 % / 71 % |
| 6 charts (3 × 2), 4 indicators each, live | 44 | 50 ms | 62 % |
| 6 charts, ticks 10× faster | 28 | 67 ms | 99 % |
| Phone-like (this CPU slowed 4×), 1 chart + 4 indicators | 44 | 50 ms | 64 % |
| Option chain scrolling with live prices and OI · OI chart | 48 · 47 | 33 ms | – |

Reading it: **one chart is smooth in every case tried.** With four charts it stays near 60 fps. Six charts with four indicators each is the limit of this
test machine — each extra chart, pane (RSI, MACD …) and indicator line is more to draw on every update, so on a slow computer keep heavy layouts to
four charts or fewer. The phone figure is an *estimate* (a slower CPU on a desktop, not a phone). Memory stays flat: a 3-minute run of four busy charts held
62.5 → 63.6 MB after garbage collection. Not tested: a real GPU machine, a real phone, a long session on the real feeds.

## Hosting for free → [`docs/DEPLOY.md`](docs/DEPLOY.md)

* **Crypto + demo only:** any static host (Cloudflare Pages, Netlify, GitHub Pages) — upload `dist/`.
* **Indian live data:** run the hub on a free Node host (e.g. Render) — it serves the client too.

## The AI indicator studio

Open it with the ✨ button in the top bar (or **Indicators → Build one with AI**).

1. Add **your own** AI key once (Anthropic, Google Gemini or OpenAI). The key stays in your browser and is sent only to that company,
   directly from your browser — it never goes to the HD Chart server. Untick *Remember on this device* on shared computers.
2. Describe the indicator. The script is tested in the sandbox on test data; if it fails, the exact error is sent back to the AI, which
   fixes it (up to 2 repairs). You can edit the code by hand at any time.
3. **Add to chart.** Saved scripts live in your browser (`localStorage`) and appear under *Indicators → Custom*.

**Why running AI-written code is safe here** — the code runs in a Web Worker inside an `<iframe sandbox="allow-scripts">` with its own
Content-Security-Policy (`connect-src 'none'`). Measured in a real browser (`scripts/test-sandbox.mjs`, 24 checks):

* the **CSP is the load-bearing wall**: with *nothing* else in place it blocks every network call a hostile script tries (fetch, XHR,
  WebSocket, EventSource, dynamic `import()`, nested workers, `sendBeacon`…); a control run without it proves the test can see a leak;
* the same holds on a plain static host that sends **no** headers (the policy also ships as a `<meta>` tag);
* hiding dangerous globals (`fetch`, `localStorage`, …) is only *defence in depth* — on its own it was **not** enough (dynamic
  `import()` cannot be hidden), which is why the CSP matters;
* an infinite loop is killed after the time limit (the whole iframe is replaced), results are re-validated on the main thread, and
  scripts cannot read cookies, storage or the page.

Scripts use a small documented API (`indicator({ name, overlay, inputs, compute })`, `candles`, `inputs`, `ta.*`) — see
[`docs/specs/ai.md`](docs/specs/ai.md).

## Project layout

```
src/            client (Preact + TypeScript)
  data/         providers: Binance, India (via hub), simulated; candle store; session/time logic; broker sign-in (connect, personal, brokerStore = saved details, totp); paper trading (paper) and the hub's trade routes (tradeApi)
  chart/        Lightweight-Charts controller, overlays, drawings, order-flow renderers
  indicators/   built-in indicators and the `ta` library
  analytics/    footprint, volume profile, depth heatmap, Smart-Money engine
  ai/           AI studio: LLM client, prompts, sandbox host/worker, script store, custom-indicator engine
  app/          UI components    state/ workspace, watchlists, chart appearance, alerts, persistence;  app/trader/ = the Trader Mode page (dock, panels, phone version)
  trader/       Trader Mode's pure logic, unit-tested: layout tree and presets, payoff maths, straddle / strangle / iron-fly planning, straddle price series, cockpit (exit scopes, roll, summary), chain ticket, risk rules
server/         optional feed hub (Express + ws): per-broker adapters in server/brokers (Upstox, Kotak Neo, Groww, Angel One, plus yahoo.ts = the free delayed feed; *Trade.ts = their order code; derivatives.ts = futures & options contracts), sessions, rate limits, security headers; server/trade = proxy network, order safety gates, trade service
shared/         code shared by client and hub (wire protocol, CSP)
scripts/        real-browser tests (puppeteer + Chrome): smoke, interact, orderflow, india-e2e, connect-e2e, delayed-e2e, watchlist-e2e, watchlist-refresh-e2e, chart-settings-e2e, drawing-tools-e2e, mobile-nav-e2e, trade-e2e, fno-e2e, oi-tab-e2e, trader-e2e, display-e2e, text-audit, perf-terminal, perf-feed-cadence, perf-india, test-sandbox, ai-e2e; also make-icons.mjs + hdchart-logo.mjs (regenerate the logo files)
docs/specs/     the design specs the code was written against
```

## Tests

`npm test` runs the unit/integration suite (indicators vs. reference values, candle store, session maths, order book, footprint,
hub security, sandbox sanitiser, AI studio logic …). Browser tests need Chrome (`/usr/bin/google-chrome`) and a build:

```bash
npm run build
node scripts/smoke.mjs && node scripts/interact.mjs && node scripts/orderflow.mjs
node scripts/india-e2e.mjs        # real UI ↔ real hub ↔ MOCK broker
node scripts/connect-e2e.mjs      # Connect screen ↔ real hub ↔ FAKE Groww: sign-in, saved details, auto re-login, passphrase lock, Forget, phone width
node scripts/delayed-e2e.mjs      # free DELAYED feed + Forex ↔ real hub ↔ FAKE Yahoo (clock shifted to a weekday): badges, ages, broker takes over, Disconnect, header layout at 4 widths
node scripts/markets-e2e.mjs      # US + world markets ↔ real hub ↔ FAKE Yahoo (clock shifted to Wed 10:30 New York): search tabs, typed-in tickers, per-exchange CLOSED/DELAYED badge, unknown ticker, watchlist, phone tabs
node scripts/watchlist-e2e.mjs     # watchlists: migration, reorder (menu / keyboard / drag / touch), flags, sections, sort, import/export, limits, phone width
node scripts/watchlist-refresh-e2e.mjs  # watchlist prices and row layout ↔ real hub ↔ FAKE Yahoo (250 ms per answer): row layout on desktop and phone, points and % agreeing, hover buttons not covering the price; prices recorded frame by frame — no price blanks when you leave and return (desktop tabs, phone chart → Back), saved prices on screen at once after a reload and dimmed until replaced in place, no feed at all → saved prices stay marked
node scripts/chart-settings-e2e.mjs  # candle colours + grid, right-click menu, compare symbol (add / % base / rebase on scroll / interval / chart type / footprint / remove / reload), phone
node scripts/chart-pan-e2e.mjs        # moving the price range: vertical drag with a finger and a mouse, the price axis, the Auto button, double tap reset, sideways drags leave price alone
node scripts/static-ip-e2e.mjs       # Static IP card on three hubs (own IP not allowed / allowed / orders off): in the Connect screen before and after sign-in, default IP + copy, the boxes → proxy address, saved before sign-in and applied after, switching choices, phone width, secrets never shown
node scripts/drawing-tools-e2e.mjs   # the seven newer drawing tools drawn with a real mouse (and a touch screen), edited, saved, restored
node scripts/trade-e2e.mjs          # Trade tab ↔ real hub ↔ FAKE Groww + FAKE static-IP proxy: paper fills and reload, Live locked, proxy IP check, arm, check (no send), review → send → list → cancel (from the tab and from the chart's chip), safety refusals, secrets never shown, phone width, Disconnect
node scripts/fno-e2e.mjs            # futures & options + chart trading ↔ real hub ↔ FAKE Groww: paper order types, right-click ticket, chart Buy/Sell buttons, order chips + cancel, option chain, expiry chips, live prices around the money, open interest, option order sheet (Paper / Live), option tickets in lots, futures refused, phone width
node scripts/oi-tab-e2e.mjs         # the Open Interest tab (side panel on desktop, bottom-bar page on a phone): underlying follows the chart, expiries, summary, OI chart, Qty/Lots, Chain button, five side tabs unclipped, bell still opens Alerts
node scripts/trader-e2e.mjs         # Trader Mode ↔ real hub ↔ FAKE Groww: the five panels, strip, resizing by keys / mouse / double click, saved layout, remove / swap / add panels, Undo, maximize, layouts, chain ticket (Single / Straddle / Strangle, wings, review), cockpit (Exit ½ / Exit / +1 lot / Roll / Exit menu / Undo / Exit all, risk-rule input), Quick trade → review → place → positions / payoff / close, Paper ↔ Live, another underlying, phone (chart sizes, tabs, pen button, P&L bar, Back)
node scripts/display-e2e.mjs        # Settings → Display: text size / number font / contrast change the page and the chart axis, saved, damaged saved data, no sideways overflow at Extra large (desktop + phone)
node scripts/text-audit.mjs         # how big and how readable the text is: sizes, WCAG contrast, monospace share (dark and light)
node scripts/mobile-nav-e2e.mjs     # emulated iPhone: Watch first + landing page, symbol → chart, Back peels chart → watchlist → leaves the app, dialogs/draw sheet first, reload, wide screen untouched
node scripts/perf-terminal.mjs     # smoothness: frame times, main-thread busy share and memory in 1–6 charts, indicators, 10× tick bursts, footprint, Retina, a 4×-slower CPU (see "Speed and refresh rates")
node scripts/perf-feed-cadence.mjs  # how often a price really reaches the page (free delayed feed, polled broker) + frame times in the option chain and OI chart
node scripts/test-sandbox.mjs     # sandbox security + correctness
node scripts/ai-e2e.mjs           # saved scripts, hostile script, mocked AI provider, under the hub's real CSP
```

## Honest limitations — read before relying on it

**Not verified against the real services (the build environment could not reach them):**

* **Upstox, Kotak Neo and Groww (and the Connect screen's save/auto-login against them)** — written from each broker's published docs and
  official SDKs and tested against fakes only; **never run against a live account.** Specifically unverified: Kotak's history/quote/instrument
  CSV shapes and index names; Upstox 1-hour bar alignment and daily-bar labelling; Groww's candle windows, time format and index prices.
  Because of that the hub refuses candle sets whose times look shifted, and blocks a stream whose first price disagrees (±25 %) with the
  broker's own quote — a wrong chart is better replaced by an error. **Check each broker's chart against its own app on the first live day.**
* **Angel One** — login, instrument master, candle and WebSocket handling were written from documentation knowledge and tested
  against a **mock** broker only. Binary frame layouts, **price divisors (paise vs rupees)**, per-interval **maximum days per candle
  request**, error codes and the Publisher-Login URL are *unverified*; wrong values are corrected by env settings
  (`ANGEL_MAX_DAYS_JSON`, `ANGEL_WS_AUTH_BEARER`, …) — see `server/ENV.md`. **Check an Indian chart against your broker app on the first
  live day.**
* **The free delayed feed (Yahoo Finance)** — response shapes, the symbol mapping (`RELIANCE.NS`, `500325.BO`, `^NSEI`, `EURUSD=X` …), how much
  1m/5m/1h history it returns, the real delay per exchange (assumed ~15 min; the badge shows what it *measures*), forex delay, rate limits and whether
  Yahoo answers your host's IP were all written from memory and tested only against a **fake** with synthetic prices. It is unofficial and can break
  at any time; the chart then says STALE/OFFLINE with the reason. **Forex has no volume** (Yahoo gives none) and is delayed, not tick-by-tick.
  Compare one stock and one pair with Yahoo's own page on the first day.
* **US and world markets** — the same Yahoo caveats as above, plus: the built-in symbol list (35 indices and about 490 stocks/ETFs) and the Yahoo symbol
  suffixes (`.L`, `.T`, `.HK`, `.SS`, `.KS` …) were **written from memory**; a wrong or delisted ticker answers "no data" (never a made-up price) and you can type
  any ticker as `EXCHANGE:TICKER` or in Yahoo style. Session hours are recalled too (B3, Korea, Taiwan …). **Not modelled:** exchange holidays, lunch breaks
  (Tokyo, Hong Kong, Shanghai, Shenzhen — so hourly/4h bars there may not line up with the exchange's own), early closes, pre-market and after-hours.
  The feed badge for the *World* group reports the newest price across every exchange you have open, so a closed market's chart can read DELAYED while another one trades.
  Everything was tested against the **fake** feed only. Compare a US stock, a London stock and one index with Yahoo's own page on the first day.
* **Binance** adapters (REST klines, trade/depth streams, local order book) are unit-tested with fixtures but were not run against the
  live service. Binance is unavailable in some countries; the app then says so instead of showing stale prices.
* **MCX hours** are unverified; **NSE/BSE holidays are not modelled** (market-closed follows weekday hours only).
* Default model names for Google and OpenAI in the AI studio are unverified — type the current name in the settings.
* **Watchlists, chart colours, the right-click menu, compare symbol and the newer drawing tools** were tested in **headless desktop Chrome and an
  *emulated* iPhone** (touch events are simulated, not a real finger on a real phone), on the simulated feed. Try them on your own phone once.
* **Phone navigation / Smart Back** was tested only in an *emulated* iPhone in headless Chrome, driving the browser's history (`back` / `forward`); it was
  **not tried on a real phone**. Not tried: Android's hardware Back button and gesture-back, iOS swipe-back, and an installed home-screen app. Smart Back works
  by giving each screen layer one browser-history entry; Chrome on Android may skip history entries that were added without a tap — every entry here is added
  inside a tap, but that is not verified on a device. Check it once on your own phone: open the app, tap a symbol, press Back (→ watchlist), press Back again (→ leaves).
  Menus use `position: fixed` and were corrected during testing (an earlier build placed them wrongly); every browser script was re-run after that fix.

* **Placing orders (Trade → Live)** — the order code for **Angel One, Upstox, Kotak Neo and Groww** was written from each broker's published documentation and tested
  **only against local stand-in servers and a fake static-IP proxy; it has never been run against a real broker account or a real static-IP provider.** Request fields,
  error texts and each broker's current static-IP rules may differ from what was assumed (Kotak Neo is the least certain). The server refuses anything outside its
  limits and defaults to **off**, but a limit order that passes them is a real order. Do the first-test routine in [`docs/TRADING.md`](docs/TRADING.md).
* **Open interest** — the four brokers' open-interest calls (Angel One's FULL market quote, Upstox's option-chain and market-quote calls, Kotak Neo's quote, Groww's quote) were written from documentation and
  tested against stand-ins only; **none has been run against a real account**, and the field names in Kotak Neo's and Groww's answers are the least certain (several spellings are accepted, and a contract
  whose answer has no open interest is left out, never guessed). **Compare a few strikes' OI with your broker's app or the exchange's own figures before relying on it.** OI is shown in shares (lots × lot size)
  unless you switch to Lots; PCR, max pain and the totals cover only the strikes the broker was asked for. Not built: OI over time (intraday OI graph), OI on a contract's price chart, per-strike buildup labels.
* **Trader Mode** — the layout, payoff, strategy, straddle, cockpit (exit scopes, roll, summary), ticket and risk-rule logic is unit-tested and the page runs in a real browser against a fake broker (`npm run e2e:trader`), but with **made-up prices**: how the straddle line, the payoff picture and the quick-trade amounts look on a real expiry day has not been seen. It sits on the same unverified live-order code as the Trade tab (see above); multi-leg orders are Paper only by design.
* **Futures & options (all four brokers)** — the contract-list parsing, expiry/strike handling, option chain and live prices were written from each broker's documentation and tested against
  stand-ins only (a fake Groww in a real browser; the other three at unit/link level). **Never run against a real account.** Instrument-master column names, lot sizes, tick sizes and the
  exact symbol each broker streams can differ from what was assumed; the parser refuses a row it does not understand rather than guessing. **Compare a contract's lot size, expiry and
  price with your broker's app before relying on it.** Not included: BSE F&O / SENSEX options, MCX commodities, currency derivatives. One connection holds about 60 live prices
  (shared by the chart, watchlist and chain), so the chain streams only the strikes around the money (±4, ±6 or ±10 — your choice); other strikes show "·" until picked.
* **Option orders (Paper and Live)** — Paper trades options in whole lots with a rough short margin (12 % of strike × units, **not** SPAN) and does **not settle expiry** (close a paper option before it expires), futures are not tradable at all.
  **Live option orders were written from each broker's documentation and run only against stand-in servers, never a real account** — the product names (carry-forward / NRML / MIS / `D` / `I`), the F&O exchange segment and the symbol each
  broker expects are the likeliest things to be wrong; start with one lot and compare with the broker's own order list. **Selling an option live opens a short with potentially unlimited loss** (the review screen says so). `TRADE_ALLOW_FNO=0` switches
  option orders off server-side. The chart's **Buy / Sell buttons** only open the ticket (or, on an index / future, the option chain) — nothing is sent until you confirm.
* **Chart trading** (right-click, order lines, cancel chips) is verified in a real browser against the fake broker, including live-order chips matched by the broker's trading symbol;
  how a real broker names the symbol in its order list is the part that is not verified — if it differs, the chip simply does not appear (the Trade tab's list is unaffected).
* **Saved watchlist prices** (`hdc.quotes.v1`, this device only: last price, its time, previous close, day range, decimals — nothing secret; two weeks, 300 symbols, never for demo symbols) only fill the
  watchlist rows. A saved price is **always shown dimmed ("not refreshed") until a real tick of this visit replaces it** — it is never passed off as live — and alerts, orders, paper fills and charts never read it.
  A symbol's price feed also keeps running for **60 s after you leave the watchlist**, so a quick trip to a chart finds the prices still moving. The very first visit ever (nothing saved yet) still waits
  for the free delayed feed, which asks Yahoo at most ~3 times a second: about 3 s for 8 symbols here, more for a long list or a slow answer. That pacing was left alone on purpose (I could not test a faster
  one against the real Yahoo). With a broker connected, prices come from the broker's own stream or polling instead, which is paced differently.
* **Paper trading** fills from the prices the chart shows (free ones are ~15 min late) and ignores queues, partial fills, charges and slippage — a rehearsal, not a result you can expect.

**Not built (so you are not surprised):**

* **Trading beyond what is described above:** live orders are limit-only (market, SL and SL-M exist in Paper only); no bracket or cover orders; no modify, and no dragging an order line on the chart
  (cancel and re-send — a mis-drop on a real order costs too much); **no orders on futures, options, currency or commodities** (paper or live); no auto-trading or
  strategy automation, and no cross-device paper account. The Static IP card (Default IP / My static IP) is on the Connect screen and in the Trade tab's Live setup; HD Chart does not sell static IPs and its real-provider behaviour is untested.
* **Text size (Settings → Display) does not resize text drawn inside the chart picture itself:** the footprint's numbers (they size to the cell), the volume-profile and
  session/level labels (about 10 px), and the text of drawings (each has its own size in its settings). The page, the sidebar, dialogs, the legend, the option chain,
  the OI chart and the chart's axis text all follow it. Comfort was measured as sizes and contrast ratios, **not on real eyes, a real phone or a high-resolution
  monitor** — see *Reading comfort* above.
* **Chart templates, cloud-saved layouts and syncing across devices.** Layouts, watchlists, colours and drawings live in *this browser*; to move a
  watchlist use Export/Import. Clearing site data erases them.
* **Phone Back is a simple two-level stack:** watchlist at the bottom, one screen above it (chart, Alerts or More), then the drawing sheet / a dialog. So Back from *More* or *Alerts*
  opened from the chart goes to the watchlist, not back to the chart. Reloading while on the chart comes back to the chart (other pages come back as the watchlist). On a
  phone turned sideways (wider than 820 px) the desktop layout is used and Back is left to the browser.
* **Compare symbol:** one comparison per chart; bars of the two symbols are matched by nearest time within half a bar (an NSE hourly bar that starts at :15 matches a
  crypto bar at :00; bars with no partner are left out, never guessed); the shared scale is always **Percentage** while comparing (a plain price scale cannot hold
  two price levels), measured from the first bar on screen; hidden on footprint charts; indicators are not applied to the compared symbol.
* **More drawing tools:** no Gann fan/box, Elliott wave, harmonic patterns, anchored VWAP, callouts/icons/images or editable Fib level lists. A brush stroke is
  thinned and capped at 500 points. Drawings are saved per symbol in this browser.

**By design:**

* **Alerts only run while the browser tab is open.** There is no server-side alerting.
* **Footprint / heatmap start empty** and fill only from live data received while the chart is open (no history to scroll back to).
* **Footprint on Indian markets is an estimate** (tick rule on quote updates), not real trades; the chart says so. Indian depth exists
  only for NSE cash stocks through the hub. Crypto footprint uses real trades.
* **Volume profile** is computed from candles (each candle's volume spread over its range) — an approximation.
* **Shared-feed terms risk:** in "owner" mode one Angel One login feeds many viewers. Check your broker's terms before sharing it with
  students; "user" mode (each person logs in with their own account) avoids that.
* **Free hosting sleeps:** the hub on a free plan spins down after idle time and takes about a minute to wake. A restart forgets every
  broker session; the app signs in again by itself from details saved on the device (needs a saved authenticator secret where the broker uses one).
* **Delayed means delayed.** The free feed is ~15 minutes behind for NSE/BSE and refreshes every ~15 s (Yahoo itself only updates it about once a minute): fine for study and swing charts, **not** for
  entries or exits. Footprint, depth and tick-level tools need a broker's live feed and are not available on it.
* **Groww is near-live, not tick-by-tick** (its own tick stream is not implemented), has no market depth, and needs Groww's paid plan.
* **Details saved in the browser are only as private as the device.** Without a passphrase they are readable by anyone with access to that
  browser profile; the page ships a strict Content-Security-Policy (no third-party scripts), but no browser storage is safe on a shared computer.
* **AI scripts** are only as good as the AI's understanding of the indicator; they run on closed + live candles with the same
  no-look-ahead rules as built-ins, but verify them. The AI key is stored in your browser if you tick *Remember*.
* Demo data is **simulated** and always labelled so.

## Licence & credits

Charts: **TradingView Lightweight Charts™** (Apache-2.0), Copyright © 2025 TradingView, Inc. https://www.tradingview.com/ — HD Chart's own mark
takes the corner of every chart. The library's licence lets you switch its corner logo off **only if** the TradingView notice and a link to
tradingview.com stay on a page your users can open: that is **About → Credits** and `public/THIRD-PARTY-NOTICES.txt`. **Do not remove those two** —
removing the notice would break the licence (the chart option is `attributionLogo` in `src/chart/controller.ts`). UI: Preact, Lucide icons, Inter and JetBrains Mono. Server: Express, ws, helmet. The reference repository
study (`morluto/rea`) informed behaviour and architecture only; no proprietary code, assets, branding or paid indicators were copied.
All indicators are original implementations.
