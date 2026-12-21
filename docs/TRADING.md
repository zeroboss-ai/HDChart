# Trading from HD Chart — paper first, live with your own broker and your own static IP

The **Trade** tab (sidebar on a computer, *Trade* in the bottom bar on a phone) has two modes. **A visit always starts in Paper.**

| | Paper | Live |
|---|---|---|
| Money | pretend ₹10,00,000 | **real money** in your own broker account |
| Needs | nothing | a broker login, a static-IP proxy, the server operator's switch, and you arming it |
| Where it is kept | this browser only (`localStorage`, key `pb.paper.v1`) | in your broker account |
| Prices | whatever the chart shows (free feeds are ~15 min late) | whatever the chart shows; the server also reads a fresh price before every order |

> **Read this first.** The live-order code for all four brokers (Angel One, Upstox, Kotak Neo, Groww) was written from each broker's
> published documentation and tested **only against local stand-in servers**. **It has never been run against a real broker account by its
> author.** Field names, error texts or a changed rule at the broker can make an order fail — or behave differently from what you expect.
> The Trade tab says this in red every time you open Live. Do the first-test routine below before trusting it with anything that matters.

## Paper trading

* Four order types, Delivery or Intraday, Buy or Sell:
  * **Limit** — a limit that is already marketable fills **at once at the last price**; one that is not waits and fills **at its limit price** when the price touches it.
  * **Market** — fills at once at the last price (refused if there is no price yet).
  * **SL-M** (stop-loss market) — waits for its trigger (a Buy above the price, a Sell below it), then fills at the price that crossed it. If the price gaps through, it fills at the gap, not at the trigger.
  * **SL** (stop-loss limit) — waits for its trigger, then becomes a limit order (fills at once if the price already satisfies the limit, otherwise waits at the limit).
  Real exchanges have queues, partial fills and price improvement that a simulation cannot know, so a paper fill is a rehearsal, not a promise.
* **Options can be bought and sold** (index and share options). You can start from the **Buy / Sell buttons under the symbol name on a chart**, or from the **option chain**: tap a call or put, then *Buy* or *Sell*; an order sheet opens with the same Paper / Live ticket.
  * An option is ordered in **lots** (the ticket shows the units: 2 lots × 75 = 150). The price is the premium per unit. Product is **NRML** (kept until you close it or it expires) or **MIS** (squared off by the broker before the close).
  * Buying costs the premium; selling credits it. **Selling an option you do not hold opens a short**, which blocks **paper margin: 12 % of strike × units** — a rough stand-in for the exchange's SPAN margin, which depends on volatility and your whole portfolio and is **not** modelled. The blocked amount is shown as *Margin blocked* and cannot be spent while the short is open.
  * **Not modelled:** settlement at expiry (a paper position in an expired contract just keeps its last price — close it before the contract expires), exercise / assignment, brokerage and taxes.
  * **Futures cannot be traded**, even in Paper — you can chart and watch them. The Buy / Sell buttons on a future's chart (or an index chart) open the option chain instead.
* Selling more shares than you hold is refused for Delivery; shorting a share is allowed for Intraday only (a short option is allowed for both NRML and MIS). Cash is reserved for open Buy orders.
* The account survives reloads (this browser only). *Reset* starts again with ₹10,00,000.
* A symbol that has an open order or a position stays subscribed to its price, even when it is not on a chart.

## Live trading — what has to be true

1. **The server operator has switched it on** (`TRADING_ENABLED=1`). It is **off by default**. If it is off, Live says so and Paper still works.
2. **You are signed in to your broker** through the normal *Connect broker* screen (Angel One, Upstox, Kotak Neo or Groww).
3. **Your orders leave from your own static IP.** SEBI's rules (in force from 1 April 2026, as far as we know when this was written — confirm with your
   broker) let brokers accept API order place / modify / cancel **only from an IP you registered**. A hub on free hosting does not have one,
   so HD Chart sends **only your order requests** through a proxy that has your static IP. Everything else (prices, candles) does not use it.
4. **You armed live trading** — a deliberate tick-box and button. It expires by itself (60 minutes by default) and is switched off again if you
   change the proxy. Reloading the page never arms it — but if you *were* armed, the server keeps you armed until the time runs out, so press **Disarm** when you are done.

### Choosing where your orders leave from — the Static IP card

The same card is in **two places**: the **Connect screen** ("Static IP for placing orders") and **Trade → Live → step 2 Static IP**. It has two choices:

* **Default IP** — the IP the internet sees for this server. It is looked up by the server (it asks an IP-echo service) and shown with a copy button.
  It can carry orders **only if the person running the hub set `TRADE_ALLOW_DIRECT=1`** (a free shared host's IP is not yours and can change, so it is off by
  default). When it is off the card says so and points to the other choice. When it is on, **Use default IP** makes your orders leave from it, and the server
  checks the direct IP; register exactly that IP with your broker — and only if this server's IP never changes.
* **My static IP** — a static IP you bought, filled in as four boxes: **IP or host**, **Port**, **Username**, **Password** (plus a tick-box if your provider
  says it is an HTTPS proxy; most are plain HTTP). Each box says what is wrong with it; nothing is sent while a box is wrong. If you would rather paste
  `http://username:password@host:port`, "Paste the full address instead" is there; both ways give the very same address.

How to use it, step by step:

1. Buy a **static IP that works as an HTTP/HTTPS proxy** — for example from [staticip.in](https://staticip.in) or any similar provider (choose IPv4 unless
   your broker says it accepts IPv6). You should receive a host or IP, a port, a username and a password. Details of any provider's product, price and exact
   delivery are theirs; HD Chart has no tie to any provider, and **has never been tried against a real one**. If a provider gives you a *server* (a VPS)
   instead of a proxy, run the HD Chart hub on it, start the hub with `TRADE_ALLOW_DIRECT=1`, and use the **Default IP**.
2. Pick **My static IP**, fill in the four boxes and press **Save & check IP**.
3. HD Chart asks an IP-echo service which IP it sees **once directly and once through your proxy**. Only when the two **differ** does it show
   **"Your orders leave from x.x.x.x"** (with a copy button) and unlock Live. Same IP, no answer, a wrong password, a refused connection and an unreachable proxy
   each produce their own plain message.
4. **Register exactly that IP** in your broker's API settings (each broker's page is different). Most brokers allow one or two IPs and tie an IP to one
   customer — don't share a static IP between students.
5. **Before you connect a broker**, the card on the Connect screen saves the four boxes **on this device only** ("Save on this device"); right after you sign in,
   the saved address is put on the server and its IP is checked, so you start from "ready" (it still never arms live trading). If the server has orders
   switched off, or your broker has no order support yet, the card says so and keeps the address on this device.
6. *Remember on this device* (ticked by default) keeps the address in this browser so the next visit puts it back by itself. It is stored
   **as typed**, like the "plain" option for broker details: anyone who can open this browser profile can read it. Untick it on a shared computer.
   Choosing **Use default IP** or **Remove** forgets the saved address on this device and takes the proxy off the server.

### Every live order goes through the same gates (the server enforces them, not the page)

Server switch → broker supports orders → you are **armed** → proxy IP checked → NSE/BSE **share** (not an index, not forex/crypto) → one order at a
time → per-minute limit → no identical order in the last 10 s → **a fresh price is read (if that fails, the order is refused)** → quantity ≤ max, value ≤ max,
price a multiple of the tick, price within ±band % of the last price. Only then is the request sent, **limit orders only, valid for the day**
(no market orders, no stop orders, no bracket/cover).

* **Check order (no send)** runs every one of those checks and shows the exact request the server *would* send (URL, header **names**, body — never
  a secret) without sending anything.
* **Review & send** shows a plain summary and a real-money warning before the order is sent.
* If the network breaks while sending, the answer is **"unconfirmed"**: look at the *Orders* list before trying again — the broker may have
  accepted it.
* **Cancel** needs a working proxy but not armed mode. Reading orders and positions needs neither.
* Orders and positions shown under Live are the broker's own lists.

### Live orders are limit-only

Live orders are **limit orders valid for the day, for NSE / BSE shares and NSE options**. The Market, SL and SL-M types exist in Paper so you can practise them, and are not offered in Live. Orders on futures
are refused by the page, by the paper book and by the server's gate.

**Option orders are the least-tested part.** The code that sends an option order to each broker (Angel One: NFO + carry-forward / intraday; Kotak Neo: `nse_fo` + NRML / MIS; Groww: NSE + `FNO` + NRML / MIS; Upstox: the `NSE_FO` instrument key + D / I)
has only been run against stand-in servers, **never against a real account** — and the broker's own option product names are the likeliest thing to be wrong. Use *Check order (no send)* and compare the request with your broker's API documentation, then
start with **one lot** of a cheap, liquid option and check the broker's own order list. The server also checks, for every option order: a whole number of lots, at most `TRADE_MAX_LOTS` lots, the premium × units against `TRADE_MAX_VALUE`,
the price against `TRADE_FNO_PRICE_BAND_PCT` of the last price, and the contract's tick size. **Selling an option you do not already hold opens a short position; the loss can be far larger than the premium** — the review screen says so, and your broker's margin rules decide whether the order is accepted.
Server operators can switch option orders off with `TRADE_ALLOW_FNO=0`.

### Trading from the chart

Right-click a price on a share's chart for *Buy limit at…* / *Buy stop at…* / *Sell limit at…* / *Sell stop at…* (above the last price a Buy is a stop and a Sell a limit; below it the reverse).
In Live the same entries say *limit … · live* and are always limit orders. Picking one **only fills in the ticket** — you still press the button, and Live still goes through Check order → Review & send.
Open orders (paper, and live ones the broker reports) are drawn as dashed lines with a chip you can click to cancel; a position is drawn as a solid line at its average price. The chart shows live
orders by matching the broker's trading symbol to the share (`RELIANCE-EQ` → `RELIANCE`); an order whose symbol does not match simply has no chip, and the Trade tab's list is always the full picture.
There is **no dragging a line to change an order**, on purpose.

### Trader Mode

The **Trader** page (top bar, or the phone's bottom bar) puts the chart, the option chain with its trade ticket, your positions and the straddle price on one screen you can rearrange (see the README's *Trader Mode*). It adds no new way to
reach a broker: a **single contract** from the chain ticket (Live: **Sell / Buy** opens the order sheet; **Limit / SL…** opens it in Paper too) goes through the same order sheet as the chain in the Trade tab (Paper, or Live with the same limit-only rule, lots, price band and gates);
**straddle / strangle tickets, wings and Quick trade** place **several Paper orders at once** after a review, all or none. **In Live, several orders at once are not offered** — the review says so and offers to switch to Paper;
place the legs one at a time from the chain. The **Positions cockpit** (Exit ½, Exit, +1 lot, Roll, the Exit menu, Exit all, Undo) sends **Paper orders only**: every exit is an opposite market order in the paper book. Live broker positions are shown
read-only, because their broker names cannot be matched to the chain's contracts — close Live positions from the Trade tab. **Risk rules** (target / stop-loss in ₹) are checked by the Trader page in your browser: they work only while that page is open,
and only on Paper positions. None of this has been run against a real broker account.

### Broker notes

| Broker | Notes |
|---|---|
| **Angel One** | No market / IOC orders through the API (limit only here anyway). The order carries your verified proxy IP in `X-ClientPublicIP`. One IP per client. |
| **Upstox** | Orders need a **normal access token (valid one day)**, not the read-only *Analytics Token* — with an analytics token Upstox refuses orders (the Trade tab warns). One primary + one secondary IP. |
| **Kotak Neo** | **The order code we are least sure of** (a form-encoded `jData` request to the per-user base address); treat the first test as an experiment. |
| **Groww** | Cash segment (shares) only; the API needs Groww's paid Trade API plan. |

### The first live test (do this, in this order)

1. Use an account you can afford to be surprised on. **Never** start with a real position or a size that matters.
2. *Live → step 2:* proxy checked, IP registered at the broker, *Arm*.
3. Pick a cheap, liquid NSE share. Quantity **1**. A limit price **a few percent away from the market** so it cannot fill (a Buy below the market).
4. **Check order (no send)** → read the request → **Review & send**.
5. Open the broker's own app and confirm the order is there with the same quantity and price. Then **Cancel** it from HD Chart and confirm in the app again.
6. Anything unexpected (an order missing, a different price, an error text you do not understand): stop and tell whoever maintains this.

## For the person running the hub

| Variable | Default | Meaning |
|---|---|---|
| `TRADING_ENABLED` | off | `1` lets visitors send real orders through their own broker login. Leave it off unless you want this. |
| `TRADE_ALLOW_DIRECT` | off | `1` lets orders leave from **this server's own IP** — the **Default IP** in the Static IP card becomes usable (only if this server really has the static IP your broker knows — i.e. you run it yourself on a fixed IP). With it off the card still *shows* the default IP (`GET /api/in/trade/default-ip`, needs a broker sign-in) but says it cannot be used for orders. |
| `TRADE_ALLOW_PRIVATE_PROXY` | off | `1` lets a proxy address be a private / loopback one. Tests and local setups only. |
| `IP_ECHO_URL` | `https://api.ipify.org?format=json` | What answers "which IP do you see me as" for the proxy check. |
| `TRADE_MAX_QTY` / `TRADE_MAX_VALUE` | 500 / 100000 | Largest order: shares and rupees. |
| `TRADE_PRICE_BAND_PCT` | 10 | A limit price further than this % from the last price is refused (typo guard). |
| `TRADE_ALLOW_FNO` | on | `0` refuses every option order (shares still work). |
| `TRADE_MAX_LOTS` | 10 | Most lots in one option order. (The rupee limit `TRADE_MAX_VALUE` also applies, to premium × units.) |
| `TRADE_FNO_PRICE_BAND_PCT` | 30 | The price band for options — wider than a share's because premiums move fast. |
| `TRADE_ORDERS_PER_MIN` | 10 | Orders per visitor per minute. |
| `TRADE_ARM_MINUTES` | 60 | How long live trading stays armed after the visitor arms it. |

**Trust model.** A visitor's broker token and (if used) proxy login pass through this server and are held **in memory only** for their session, never
written to disk or logs (they are registered for redaction). The proxy login is never sent back to the browser — the status shows only
`host:port` and that a login exists. **The person running the hub can change its code and see those values, so for live trading use a hub you run
yourself, or one you trust completely.** Proxy addresses are validated: only `http`/`https`, no path or query, and loopback / private / link-local /
cloud-metadata / carrier-grade-NAT / multicast addresses are refused (so a proxy field cannot be used to reach the server's own network); the
name is resolved once and pinned.

### Try it without any real broker or money

```bash
npm run build
MOCK_TRADE=1 MOCK_DELAYED=1 npm run hub:mock:personal   # http://localhost:8788
```
This starts the hub with order placing on, a **fake Groww** (API key `GROWWAPIKEY-0123456789ABCDEF`, authenticator secret `JBSWY3DPEHPK3PXP`)
and a **fake static-IP proxy** on port 8798 — in the Static IP card pick *My static IP* and fill in host `127.0.0.1`, port `8798`, username `student42`, password `Pr0xy-P4ss-Very-Secret`
(all fake test values; or paste `http://student42:Pr0xy-P4ss-Very-Secret@127.0.0.1:8798`). Add `MOCK_ALLOW_DIRECT=1` to also let orders leave from the default IP (the fake server's is `198.51.100.7`). The fake proxy reports the IP `203.0.113.9`. The same flow is scripted in `scripts/trade-e2e.mjs` (`npm run e2e:trade`); the Static IP card has its own script, `scripts/static-ip-e2e.mjs` (`npm run e2e:static-ip`).

## What is verified, and what is not

* **Verified by tests** (unit, integration over real HTTP, and a real-browser run): paper engine; proxy validation and routing; the IP check; every order
  gate; the secret-handling (nothing reaches the page, the status or the hub log); two visitors never sharing state; the Trade tab flow from Paper to
  Live, arm, check, review, send, list, cancel, disarm, disconnect; phone layout.
* **Also verified (stand-ins only):** the paper order types and their edge cases (gaps, cash, reload); the chart's right-click ticket, order lines and cancel chips in a real browser (`npm run e2e:fno`, `npm run e2e:trade`); the Static IP card — boxes → proxy address, the default IP and its copy button, saving before sign-in and applying it right after, switching between the two choices, on three hub setups (server's own IP not allowed / allowed / orders off) and at phone width (`npm run e2e:static-ip`).
* **Not verified:** any real broker's order endpoint, request fields, error codes and rate limits (see the red notice); that a given static-IP
  provider's proxy speaks plain `CONNECT` with Basic auth the way the checks assume; the SEBI rules as each broker actually applies them today; what a
  broker does with an IP that is registered but also used by someone else.
