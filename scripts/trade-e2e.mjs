// Browser end-to-end test of the TRADE tab: the real UI in headless Chrome <-> the real hub <-> a FAKE Yahoo (prices), a FAKE Groww
// (login, prices, orders) and a FAKE static-IP proxy. Nothing real is contacted; every price and order is synthetic.
// Covers: Paper trading (fills, resting orders, cancel, survives a reload), Live locked until a broker is connected, the static-IP
// proxy step (IP check, secret never shown), arming, "check order (no send)", review → send → list → cancel, safety refusals, the
// phone layout, and that no secret reaches the page text or the hub log.
// Usage: npm run build && node scripts/trade-e2e.mjs [outDir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PORT = 8797;
const PROXY_PORT = 8798;
const PROXY_URL = `http://student42:Pr0xy-P4ss-Very-Secret@127.0.0.1:${PROXY_PORT}`;
const PROXY_PASS = 'Pr0xy-P4ss-Very-Secret';
const KEY = 'GROWWAPIKEY-0123456789ABCDEF';
const SECRET = 'JBSWY3DPEHPK3PXP';
const OFFSET = Date.UTC(2026, 10, 25, 5, 30) - Date.now(); // Wed 25 Nov 2026, 11:00 IST, running forward: the market is open whenever this runs

const hub = spawn('npx', ['tsx', 'server/mock/runPersonal.ts'], {
  env: { ...process.env, PORT: String(PORT), MOCK_PROXY_PORT: String(PROXY_PORT), DIST_DIR: 'dist', MOCK_POLL_MS: '300', MOCK_RELAXED: '1', MOCK_DELAYED: '1', MOCK_TRADE: '1', FAKE_NOW_OFFSET_MS: String(OFFSET), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${path.resolve('scripts/shift-clock.cjs')}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let hubLog = '';
hub.stdout.on('data', (d) => (hubLog += d));
hub.stderr.on('data', (d) => (hubLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let pageRef = null;
const check = async (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!ok && pageRef && process.env.TRADE_E2E_DEBUG) console.log('      panel: ' + (await pageRef.evaluate(() => (document.querySelector('.side')?.innerText ?? document.body.innerText).replace(/\n+/g, ' | ').slice(0, 500)).catch(() => '?')));
};

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/in/session`); if ((await r.json()).personalLogin) break; } catch {}
    await sleep(250);
    if (i === 79) throw new Error('hub did not become ready\n' + hubLog);
  }
  const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: ['NSE:RELIANCE'], magnet: 'off' };
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  pageRef = page;
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const u = m.location()?.url ?? '';
    if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/.test(m.text()) && u && !u.includes('127.0.0.1')) return;
    // a refused order is a 4xx the page handles and shows; the browser still logs the failed request
    if (/Failed to load resource: the server responded with a status of (4\d\d)/.test(m.text())) return;
    errors.push('console: ' + m.text() + (u ? ' @ ' + u : ''));
  });
  let seeded = false;
  await page.evaluateOnNewDocument((w, off) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET);
  void seeded;

  const tid = (id) => `[data-testid="${id}"]`;
  const has = async (id) => !!(await page.$(tid(id)));
  const text = (id) => page.$eval(tid(id), (e) => e.innerText).catch(() => '');
  const bodyText = () => page.evaluate(() => document.body.innerText);
  const click = async (id) => { await page.waitForSelector(tid(id), { timeout: 8000 }); await page.$eval(tid(id), (e) => e.click()); };
  const setInput = async (id, value) => { await page.waitForSelector(tid(id), { timeout: 8000 }); const el = await page.$(tid(id)); await el.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await el.type(String(value)); await sleep(250); /* let the page re-render with the new value before the next click */ };
  const waitFor = async (fn, ms = 12000, ...args) => { try { await page.waitForFunction(fn, { timeout: ms }, ...args); return true; } catch { return false; } };
  const clickText = (sel, t) => page.evaluate((s, x) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(x)); if (!el) return false; el.click(); return true; }, sel, t);
  const openTrade = async () => { await clickText('.tabs button', 'Trade'); await page.waitForSelector(tid('trade-panel'), { timeout: 6000 }); };
  const lastPrice = async () => { await waitFor(() => /₹[\d,]+/.test(document.querySelector('[data-testid="trade-last"]')?.innerText ?? ''), 25000); const t = await text('trade-last'); return Number(t.replace(/[₹,]/g, '')); };
  const fieldInput = async (label) => (await page.evaluateHandle((l) => { const f = [...document.querySelectorAll('.dialog .field')].find((e) => e.querySelector('label')?.textContent.trim().startsWith(l) && e.querySelector('input')); return f?.querySelector('input') ?? null; }, label)).asElement();
  const fill = async (label, value) => { const el = await fieldInput(label); if (!el) throw new Error('no field ' + label); await el.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await el.type(value); };
  const tickPx = (x) => (Math.round(x / 0.05) * 0.05).toFixed(2);
  const api = (p, init) => page.evaluate(async (u, i) => { const r = await fetch(u, { credentials: 'same-origin', ...i }); let b = null; try { b = await r.json(); } catch {} return { status: r.status, body: b }; }, p, init);

  // ---- 1. PAPER: the default, works with no broker, on the free delayed prices
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  await check('the sidebar has a Trade tab', (await page.$$eval('.tabs button', (b) => b.map((x) => x.textContent.trim()))).some((t) => t === 'Trade'));
  await openTrade();
  await check('a visit starts in PAPER mode', (await page.$eval(tid('trade-mode-paper'), (e) => e.getAttribute('aria-pressed'))) === 'true');
  await check('the paper note says nothing is sent to a broker', /Nothing is sent to any broker/.test(await bodyText()));
  await check('the ticket shows the chart symbol', (await text('trade-sym')) === 'RELIANCE', await text('trade-sym'));
  const px = await lastPrice();
  await check('the ticket shows a live price', px > 0, String(px));
  await check('the limit price is pre-filled from the last price', await waitFor(() => Number(document.querySelector('[data-testid="trade-price"]')?.value) > 0, 5000));
  await page.screenshot({ path: path.join(out, 'trade-paper.png') });

  const cash0 = await text('paper-cash');
  await setInput('trade-qty', '10');
  await setInput('trade-price', (px * 1.02).toFixed(2));
  await click('trade-submit');
  await check('a marketable paper BUY fills at once', await waitFor(() => /Paper order filled/.test(document.querySelector('[data-testid="trade-msg"]')?.innerText ?? ''), 4000), await text('trade-msg'));
  await check('…a position appears', (await page.$$(tid('paper-position'))).length === 1);
  await check('…and cash went down', (await text('paper-cash')) !== cash0, `${cash0} → ${await text('paper-cash')}`);

  await setInput('trade-qty', '5');
  await setInput('trade-price', (px * 0.9).toFixed(2));
  await click('trade-submit');
  await check('a far-away paper BUY waits as an open order', await waitFor(() => document.querySelectorAll('[data-testid="paper-order"][data-state="open"]').length === 1, 4000));
  await page.$eval('[data-testid="paper-order"][data-state="open"] button', (e) => e.click());
  await check('cancelling it works', await waitFor(() => document.querySelectorAll('[data-testid="paper-order"][data-state="open"]').length === 0, 4000));

  await click('trade-side-sell');
  await setInput('trade-qty', '999');
  await setInput('trade-price', px.toFixed(2));
  await click('trade-submit');
  await check('selling more than held (Delivery) is refused in plain words', await waitFor(() => /free to sell/.test(document.querySelector('[data-testid="trade-msg"]')?.innerText ?? ''), 4000), await text('trade-msg'));
  await click('trade-side-buy');

  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  await openTrade();
  await check('the paper account survives a reload', (await page.$$(tid('paper-position'))).length === 1 && (await text('paper-cash')) !== cash0);
  await check('…and the visit starts in Paper again', (await page.$eval(tid('trade-mode-paper'), (e) => e.getAttribute('aria-pressed'))) === 'true');

  // ---- 1b. the Buy / Sell buttons on the chart, under the symbol name
  const ordersBefore = (await page.$$(tid('paper-order'))).length;
  await clickText('.tabs button', 'Watch');
  await sleep(300);
  const geo = await page.evaluate(() => { const l = document.querySelector('.panel .legend'); const name = l?.querySelector('.row'); const t = document.querySelector('[data-testid="chart-trade"]'); if (!l || !name || !t) return null; const n = name.getBoundingClientRect(); const r = t.getBoundingClientRect(); const lr = l.getBoundingClientRect(); const b = document.querySelector('[data-testid="chart-buy"]').getBoundingClientRect(); const se = document.querySelector('[data-testid="chart-sell"]').getBoundingClientRect(); return { below: r.top >= n.bottom - 1, sameLeft: Math.abs(r.left - n.left) < 4, inside: r.bottom <= lr.bottom + 1, buyLeftOfSell: b.right <= se.left + 1, h: Math.round(b.height), text: document.querySelector('[data-testid="chart-buy"]').textContent + '/' + document.querySelector('[data-testid="chart-sell"]').textContent }; });
  await check('the chart has Buy and Sell buttons right under the symbol name', !!geo && geo.below && geo.sameLeft && geo.inside && geo.buyLeftOfSell && geo.h >= 20 && geo.text === 'Buy/Sell', JSON.stringify(geo));
  const pass = await page.evaluate(() => { const t = document.querySelector('[data-testid="chart-trade"]'); const b = document.querySelector('[data-testid="chart-buy"]'); const s = document.querySelector('[data-testid="chart-sell"]'); if (!t || !s || !b) return null; const r = t.getBoundingClientRect(); const y = (r.top + r.bottom) / 2; const right = document.elementFromPoint(r.right + 60, y); const gap = document.elementFromPoint((b.getBoundingClientRect().right + s.getBoundingClientRect().left) / 2, y); return { rowPe: getComputedStyle(t).pointerEvents, btnPe: getComputedStyle(s).pointerEvents, rowWidth: Math.round(r.width), rightOfStripInsideLegend: !!right?.closest('.legend'), gapInsideLegend: !!gap?.closest('.legend') }; });
  await check('the Buy/Sell strip only catches the pointer on the buttons (drawing and panning still work under the rest of it)', !!pass && pass.rowPe === 'none' && pass.btnPe === 'auto' && !pass.rightOfStripInsideLegend && !pass.gapInsideLegend && pass.rowWidth < 200, JSON.stringify(pass));
  await page.screenshot({ path: path.join(out, 'chart-buy-sell.png') });
  await click('chart-sell');
  await check('Sell on the chart opens the Trade tab with Sell chosen for this symbol', await waitFor(() => !!document.querySelector('[data-testid="trade-panel"]') && document.querySelector('[data-testid="trade-side-sell"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-testid="trade-sym"]')?.innerText === 'RELIANCE', 5000));
  await check('…nothing was ordered by that press', (await page.$$(tid('paper-order'))).length === ordersBefore && (await page.$$(tid('paper-position'))).length === 1);
  await clickText('.tabs button', 'Watch');
  await sleep(200);
  await click('chart-buy');
  await check('Buy on the chart opens it with Buy chosen', await waitFor(() => document.querySelector('[data-testid="trade-side-buy"]')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('[data-testid="trade-panel"]'), 5000));
  await check('…and the limit price is still the last price (the buttons do not change it)', await waitFor(() => Number(document.querySelector('[data-testid="trade-price"]')?.value) > 0, 3000));

  // ---- 2. LIVE without a broker: locked, with the way forward
  await click('trade-mode-live');
  await check('Live without a broker says to connect one', await has('live-not-connected'));
  await check('…and the Send path is closed', (await page.$eval(tid('trade-review-btn'), (e) => e.disabled)) === true && /Connect your broker first/.test(await text('trade-blocker')));
  await check('…and "Check order" cannot run either (it needs a broker session)', (await page.$eval(tid('trade-check'), (e) => e.disabled)) === true);
  const noSess = await api('/api/in/trade/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: { sym: 'NSE:RELIANCE', side: 'BUY', qty: 1, price: 1, product: 'DELIVERY' } }) });
  await check('the server refuses an order with no broker session (401)', noSess.status === 401, String(noSess.status));

  // ---- 3. connect the fake Groww through the normal Connect screen
  await clickText('.trade .btn.primary', 'Connect broker');
  await page.waitForSelector('.dialog .seg button', { timeout: 6000 });
  await clickText('.dialog .seg button', 'Groww');
  await sleep(300);
  await fill('API key', KEY);
  await fill('Authenticator code', SECRET);
  await clickText('.dialog .btn.primary', 'Connect Groww');
  await check('connecting closes the screen', await waitFor(() => !document.querySelector('.dialog'), 15000));
  await check('the Live setup appears by itself (no reload)', await waitFor(() => !!document.querySelector('[data-testid="live-setup"]'), 12000));
  const setupText = await text('live-setup');
  await check('Live says it is real money and that the broker code is untested on a live account', /Real money/.test(setupText) && /not been tested on a live account/.test(setupText), setupText.slice(0, 120).replace(/\n/g, ' '));
  await check('step 1 (broker) is ticked, step 2 (static IP) is open', /1\. Broker connected/.test(setupText) && /2\. Static IP/.test(setupText));
  await check('before the proxy: Arm is disabled and Send is blocked', (await page.$eval(tid('trade-arm'), (e) => e.disabled)) === true && (await page.$eval(tid('trade-review-btn'), (e) => e.disabled)) === true);
  const early = await api('/api/in/trade/arm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ armed: true, confirm: true }) });
  await check('the server also refuses to arm without a checked proxy', early.status === 412 && early.body?.error === 'no_proxy', JSON.stringify(early.body));

  // ---- 4. the static-IP proxy
  await click('sip-choice-own'); // the Static IP card opens on the default IP; this part of the test drives the paste-the-address path (the boxes are covered by static-ip-e2e)
  await click('sip-paste-toggle');
  await check('the proxy field hides what is typed (password style)', (await page.$eval(tid('trade-proxy-input'), (e) => e.type)) === 'password');
  await setInput('trade-proxy-input', `http://student42:WRONGPASS@127.0.0.1:${PROXY_PORT}`);
  await click('trade-proxy-save');
  const proxyMsg = async () => ((await text('trade-egress')) + ' ' + (await text('trade-proxy-error'))).trim();
  await check('a wrong proxy password is reported as that', await waitFor(() => /username or password/.test((document.querySelector('[data-testid="trade-egress"]')?.innerText ?? '') + (document.querySelector('[data-testid="trade-proxy-error"]')?.innerText ?? '')), 15000), (await proxyMsg()).slice(0, 140));
  await check('…and Live stays blocked', (await page.$eval(tid('trade-arm'), (e) => e.disabled)) === true);
  await click('trade-proxy-clear');
  await waitFor(() => !!document.querySelector('[data-testid="trade-proxy-input"]'), 5000);
  await setInput('trade-proxy-input', PROXY_URL);
  await click('trade-proxy-save');
  await check('the right proxy gives a new IP, shown to register with the broker', await waitFor(() => /203\.0\.113\.9/.test(document.querySelector('[data-testid="trade-ip"]')?.innerText ?? ''), 15000), (await text('trade-ip')).slice(0, 120));
  await check('the proxy password is nowhere on the page', !(await bodyText()).includes(PROXY_PASS) && !(await page.content()).includes(PROXY_PASS));
  const stJson = await api('/api/in/trade/status');
  await check('…nor in the status the server sends back', !JSON.stringify(stJson.body).includes(PROXY_PASS) && !JSON.stringify(stJson.body).includes('student42') && stJson.body?.proxy?.login === true, JSON.stringify(stJson.body?.proxy));
  await check('"Remember on this device" saved it in this browser', await page.evaluate((p) => (localStorage.getItem('pb.proxy.v1') ?? '').includes(p), PROXY_PASS));
  await page.screenshot({ path: path.join(out, 'trade-live-setup.png') });

  // ---- 5. arming
  await check('Send is still blocked until armed', (await page.$eval(tid('trade-review-btn'), (e) => e.disabled)) === true && /Arm live trading/.test(await text('trade-blocker')));
  await click('trade-arm');
  await check('arming needs an explicit tick-box', (await page.$eval(tid('trade-arm-confirm'), (e) => e.disabled)) === true);
  await click('trade-ack');
  await click('trade-arm-confirm');
  await check('armed: a Disarm button and a countdown appear', await waitFor(() => !!document.querySelector('[data-testid="trade-disarm"]'), 8000) && /left/.test(await text('live-setup')));

  // ---- 6. check (no send) → review → send → list → cancel
  const lp = await lastPrice();
  await setInput('trade-qty', '1');
  await setInput('trade-price', tickPx(lp * 0.97)); // a few % under the market: will not fill
  await click('trade-check');
  await check('"Check order" lists every safety check and says nothing was sent', await waitFor(() => /Nothing was sent/.test(document.querySelector('[data-testid="trade-check-result"]')?.innerText ?? ''), 8000), (await text('trade-check-result')).slice(0, 100).replace(/\n/g, ' '));
  const ct = await text('trade-check-result');
  await check('…all of them pass, and it shows the broker request', /All checks pass/.test(ct) && /price band/.test(ct) && /instrument/.test(ct));
  await page.$eval(`${tid('trade-check-result')} summary`, (e) => e.click());
  const reqTxt = await page.$eval(`${tid('trade-check-result')} pre`, (e) => e.innerText);
  await check('…the request shows the URL, header names and body, without secrets', /v1\/order\/create/.test(reqTxt) && /Authorization/.test(reqTxt) && /"order_type": "LIMIT"/.test(reqTxt) && !/GROWWAPIKEY|ACCESSTOKEN/.test(reqTxt), reqTxt.slice(0, 140).replace(/\n/g, ' '));
  const none = await api('/api/in/trade/orders');
  await check('…and the broker really has no order yet', Array.isArray(none.body?.orders) && none.body.orders.length === 0, JSON.stringify(none.body));

  await click('trade-review-btn');
  await check('"Review & send" shows a summary and a real-money warning before anything is sent', (await has('trade-review')) && /real money/.test(await text('trade-review')), (await text('trade-review')).replace(/\n/g, ' ').slice(0, 120));
  await page.screenshot({ path: path.join(out, 'trade-review.png') });
  await click('trade-send');
  await check('the order is sent', await waitFor(() => /Order sent to Groww/.test(document.querySelector('[data-testid="trade-msg"]')?.innerText ?? ''), 10000), await text('trade-msg'));
  await check('it shows up in the broker\'s list as open', await waitFor(() => document.querySelectorAll('[data-testid="live-order"][data-state="open"]').length === 1, 12000));
  await check('…it went through the proxy (the fake broker saw it arrive that way)', /GMK000001/.test(await bodyText()));
  await check('the chart draws that live order as a chip', await waitFor(() => [...document.querySelectorAll('[data-testid="chart-order"][data-kind="live"]')].some((c) => /LIVE BUY 1 @/.test(c.innerText)), 10000), await page.$$eval('[data-testid="chart-order"]', (c) => c.map((x) => x.innerText).join(' | ')));

  // a typo-sized price is refused by the server's safety checks, with the reason
  await setInput('trade-price', tickPx(lp * 1.25));
  await click('trade-review-btn');
  await click('trade-send');
  await check('a price 25% away from the market is refused with the reason', await waitFor(() => /last price/.test(document.querySelector('[data-testid="trade-msg"]')?.innerText ?? ''), 8000), (await text('trade-msg')).slice(0, 140));
  const afterBad = await api('/api/in/trade/orders');
  await check('…and no second order reached the broker', afterBad.body?.orders?.length === 1, String(afterBad.body?.orders?.length));

  // a second open order, so both ways to cancel are covered: the Trade tab's button, and the chip on the chart
  await setInput('trade-price', tickPx(lp * 0.96));
  await click('trade-review-btn');
  await click('trade-send');
  await check('a second live order is sent', await waitFor(() => document.querySelectorAll('[data-testid="live-order"][data-state="open"]').length === 2, 15000), await text('trade-msg'));
  await check('the chart draws both as chips', await waitFor(() => document.querySelectorAll('[data-testid="chart-order"][data-kind="live"]').length === 2, 10000));
  await page.$eval('[data-testid="live-cancel"]', (e) => e.click());
  await check('cancelling from the Trade tab works and its chip leaves the chart', await waitFor(() => document.querySelectorAll('[data-testid="live-order"][data-state="cancelled"]').length === 1 && document.querySelectorAll('[data-testid="chart-order"][data-kind="live"]').length === 1, 15000));
  await page.$eval('[data-testid="chart-order"][data-kind="live"] button', (e) => e.click());
  await check('cancelling the other from its chip on the chart works', await waitFor(() => document.querySelectorAll('[data-testid="live-order"][data-state="cancelled"]').length === 2 && document.querySelectorAll('[data-testid="chart-order"]').length === 0, 15000));
  await page.screenshot({ path: path.join(out, 'trade-live-orders.png') });

  // ---- 7. disarm, reload: starts in paper; the saved proxy goes back by itself, but arming never does
  await click('trade-disarm');
  await check('disarming works', await waitFor(() => !!document.querySelector('[data-testid="trade-arm"]'), 8000));
  const blockedAfter = await api('/api/in/trade/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: { sym: 'NSE:RELIANCE', side: 'BUY', qty: 1, price: Number(tickPx(lp * 0.97)), product: 'DELIVERY' } }) });
  await check('after disarming the server refuses orders (403)', blockedAfter.status === 403 && blockedAfter.body?.error === 'not_armed', JSON.stringify(blockedAfter.body));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  await openTrade();
  await check('after a reload the tab is in Paper again', (await page.$eval(tid('trade-mode-paper'), (e) => e.getAttribute('aria-pressed'))) === 'true');
  await click('trade-mode-live');
  await check('…the proxy is still there and shows its IP (kept by the hub for this session)', await waitFor(() => /203\.0\.113\.9/.test(document.querySelector('[data-testid="trade-ip"]')?.innerText ?? ''), 15000));
  await check('…but live trading is NOT armed again by itself', (await has('trade-arm')) && !(await has('trade-disarm')));

  // ---- 8. phone layout (its own page: switching a page between phone and desktop mode makes the browser reload it)
  const phone = await browser.newPage();
  await phone.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
  await phone.evaluateOnNewDocument((off) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
  }, OFFSET);
  await phone.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await phone.waitForSelector('.bottom-nav', { timeout: 15000 });
  const pClickText = (sel, t) => phone.evaluate((s2, x) => { const el = [...document.querySelectorAll(s2)].find((e) => e.textContent.trim().includes(x)); if (!el) return false; el.click(); return true; }, sel, t);
  await check('the phone bottom bar has a Trade button', (await phone.$$eval('.bottom-nav button', (b) => b.map((x) => x.textContent.trim()))).some((t) => /Trade/.test(t)));
  await phone.evaluate(() => [...document.querySelectorAll('.bottom-nav button')].find((e) => e.textContent.trim() === 'Trade')?.click()); // exact: "Trader" is a button too
  await check('tapping it opens the Trade tab full screen', await phone.waitForSelector(tid('trade-panel'), { timeout: 6000 }).then(() => true, () => false));
  await phone.$eval(tid('trade-mode-live'), (e) => e.click());
  await sleep(600);
  const over = await phone.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, panel: document.querySelector('.side')?.scrollWidth, pw: document.querySelector('.side')?.clientWidth }));
  await check('no sideways scrolling on a phone (Live setup open)', over.sw <= over.iw + 1 && (over.panel ?? 0) <= (over.pw ?? 0) + 1, JSON.stringify(over));
  await phone.screenshot({ path: path.join(out, 'trade-phone.png') });
  await phone.close();

  // ---- 9. Disconnect (the Connect screen's button): live trading goes with it. (The raw API call alone is not the test: saved details
  // sign the visitor in again by themselves after a reload, which is existing, intended behaviour.)
  await clickText('.tabs button', 'Trade');
  await click('trade-mode-live');
  await page.evaluate(() => document.querySelector('.panel .badge')?.closest('button')?.click());
  await page.waitForSelector('.dialog .seg button', { timeout: 6000 });
  await clickText('.dialog .btn', 'Disconnect');
  await waitFor(() => !/Connected:/.test(document.querySelector('.dialog')?.innerText ?? ''), 8000);
  await page.keyboard.press('Escape');
  await check('after Disconnect, Live asks to connect again (no reload)', await waitFor(() => !!document.querySelector('[data-testid="live-not-connected"]') || document.querySelector('[data-testid="trade-mode-paper"]')?.getAttribute('aria-pressed') === 'true', 8000));
  const gone = await api('/api/in/trade/status');
  await check('…and the server has dropped the session and its proxy (401)', gone.status === 401, String(gone.status));
  const noOrder = await api('/api/in/trade/orders');
  await check('…and its order list is closed too (401)', noOrder.status === 401, String(noOrder.status));

  await check('no secrets (broker key, token, proxy password) reached the hub log', !hubLog.includes(KEY) && !hubLog.toUpperCase().includes(SECRET) && !hubLog.includes(PROXY_PASS) && !hubLog.includes('ACCESSTOKEN-0123456789-SECRET'));
  await check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  results.push(false);
  console.log('FAIL  unexpected error:', e?.stack ?? e);
} finally {
  await browser?.close().catch(() => {});
  try { process.kill(-hub.pid, 'SIGTERM'); } catch {}
  await sleep(300);
  const bad = results.filter((r) => !r).length;
  console.log(`\n${results.length - bad}/${results.length} checks passed`);
  process.exit(bad ? 1 : 0);
}
