// Browser end-to-end test of FUTURES & OPTIONS and the paper order types: the real UI in headless Chrome <-> the real hub <-> a FAKE
// Yahoo (free prices) and a FAKE Groww (login, a synthetic NIFTY / RELIANCE contract list, prices). Nothing real is contacted.
// Covers: paper Market / SL / SL-M orders in the ticket; the option chain asking for a broker first, then loading after Connect; the
// money strike and live prices only around it; expiry chips; picking a contract -> chart + watchlist; the Trade tab refusing
// futures/options; search finding a contract; an expired contract's chart saying why; the phone layout; no secrets in the page or log.
// Usage: npm run build && node scripts/fno-e2e.mjs [outDir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PORT = 8795;
const PROXY_PORT = 8796;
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
const check = async (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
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
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const u = m.location()?.url ?? '';
    if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/.test(m.text()) && u && !u.includes('127.0.0.1')) return;
    // the option chain asking for a broker (401) and an unknown contract (404) are answers the page handles and shows
    if (/Failed to load resource: the server responded with a status of (4\d\d)/.test(m.text())) return;
    errors.push('console: ' + m.text() + (u ? ' @ ' + u : ''));
  });
  await page.evaluateOnNewDocument((w, off, disp) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); if (disp) localStorage.setItem('hdc.display.v1', JSON.stringify({ size: disp, num: 'clean', contrast: 'normal' })); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET, process.env.HDC_TEXT_SIZE || '');

  const tid = (id) => `[data-testid="${id}"]`;
  const has = async (id) => !!(await page.$(tid(id)));
  const text = (id) => page.$eval(tid(id), (e) => e.innerText).catch(() => '');
  const bodyText = () => page.evaluate(() => document.body.innerText);
  const click = async (id) => { await page.waitForSelector(tid(id), { timeout: 8000 }); await page.$eval(tid(id), (e) => e.click()); };
  const setInput = async (id, value) => { await page.waitForSelector(tid(id), { timeout: 8000 }); const el = await page.$(tid(id)); await el.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await el.type(String(value)); await sleep(250); };
  const waitFor = async (fn, ms = 12000, ...args) => { try { await page.waitForFunction(fn, { timeout: ms }, ...args); return true; } catch { return false; } };
  const clickText = (sel, t) => page.evaluate((s, x) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(x)); if (!el) return false; el.click(); return true; }, sel, t);
  const openTrade = async () => { await clickText('.tabs button', 'Trade'); await page.waitForSelector(tid('trade-panel'), { timeout: 6000 }); };
  const lastPrice = async () => { await waitFor(() => /₹[\d,]+/.test(document.querySelector('[data-testid="trade-last"]')?.innerText ?? ''), 25000); const t = await text('trade-last'); return Number(t.replace(/[₹,]/g, '')); };
  const fieldInput = async (label) => (await page.evaluateHandle((l) => { const f = [...document.querySelectorAll('.dialog .field')].find((e) => e.querySelector('label')?.textContent.trim().startsWith(l) && e.querySelector('input')); return f?.querySelector('input') ?? null; }, label)).asElement();
  const fill = async (label, value) => { const el = await fieldInput(label); if (!el) throw new Error('no field ' + label); await el.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await el.type(value); };
  const workspaceNow = () => page.evaluate(() => JSON.parse(localStorage.getItem('zt.workspace.v1') ?? '{}'));
  const msgText = () => text('trade-msg');

  // ---- 1. PAPER order types (no broker needed: the free delayed prices are enough)
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  await openTrade();
  const px = await lastPrice();
  await check('the ticket has the four paper order types', (await Promise.all(['limit', 'market', 'sl', 'slm'].map((t) => has(`trade-type-${t}`)))).every(Boolean));
  await click('trade-type-market');
  await check('Market hides the limit price (it fills at the last price)', !(await has('trade-price')) && !(await has('trade-trigger')));
  await setInput('trade-qty', '3');
  await check('Market says it fills at the last price', /at the last price/.test(await text('trade-value')), await text('trade-value'));
  await click('trade-submit');
  await check('a paper Market BUY fills at once', await waitFor(() => /Paper order filled/.test(document.querySelector('[data-testid="trade-msg"]')?.innerText ?? ''), 4000), await msgText());
  await check('…a position appears', (await page.$$(tid('paper-position'))).length === 1);

  await click('trade-type-slm');
  await click('trade-side-sell');
  await check('SL-M shows a trigger field and no limit price', (await has('trade-trigger')) && !(await has('trade-price')));
  await check('the SELL trigger starts below the last price', await waitFor((p) => { const v = Number(document.querySelector('[data-testid="trade-trigger"]')?.value); return v > 0 && v < p; }, 5000, px), await page.$eval(tid('trade-trigger'), (e) => e.value).catch(() => '?'));
  await setInput('trade-qty', '2');
  await click('trade-submit');
  await check('a paper SL-M SELL waits as an open stop', await waitFor(() => !!document.querySelector('[data-testid="paper-order"][data-state="open"][data-type="SL-M"]'), 4000), await msgText());
  await check('…and the order list calls it a stop', /stop ₹/.test(await page.$eval('[data-testid="paper-order"][data-type="SL-M"]', (e) => e.innerText).catch(() => '')));
  await page.$eval('[data-testid="paper-order"][data-state="open"] button', (e) => e.click());
  await check('cancelling the stop works', await waitFor(() => document.querySelectorAll('[data-testid="paper-order"][data-state="open"]').length === 0, 4000));

  await click('trade-type-sl');
  await click('trade-side-buy');
  await check('SL shows both a trigger and a limit price', (await has('trade-trigger')) && (await has('trade-price')));
  await check('the BUY trigger starts above the last price, the limit at the trigger', await waitFor((p) => { const t = Number(document.querySelector('[data-testid="trade-trigger"]')?.value); const l = Number(document.querySelector('[data-testid="trade-price"]')?.value); return t > p && Math.abs(l - t) < 0.001; }, 5000, px));
  await setInput('trade-qty', '1');
  await click('trade-submit');
  await check('a paper SL BUY waits as an open stop-limit', await waitFor(() => !!document.querySelector('[data-testid="paper-order"][data-state="open"][data-type="SL"]'), 4000), await msgText());
  await setInput('trade-trigger', (px * 0.97).toFixed(2));
  await click('trade-submit');
  await check('a BUY stop below the price is refused in plain words', await waitFor(() => /must be above the current price/.test(document.querySelector('[data-testid="trade-msg"]')?.innerText ?? ''), 4000), await msgText());
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  await openTrade();
  await check('the open stop-limit survives a reload, with its type', await waitFor(() => !!document.querySelector('[data-testid="paper-order"][data-state="open"][data-type="SL"]'), 6000));
  await page.$eval('[data-testid="paper-order"][data-state="open"] button', (e) => e.click());
  await page.screenshot({ path: path.join(out, 'trade-paper-types.png') });

  // ---- 1b. trading from the chart: right-click a price -> the ticket is filled in; open orders are drawn with a cancel chip
  const body = await page.$eval('.panel-body', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const rightClickAt = async (fy) => { await page.mouse.click(body.x + body.w * 0.45, body.y + body.h * fy, { button: 'right' }); await page.waitForSelector(tid('chart-menu'), { timeout: 4000 }); await sleep(150); };
  const ctxText = (side) => page.$eval(tid(`ctx-${side}`), (e) => e.innerText).catch(() => '');
  await rightClickAt(0.2);
  const hiBuy = await ctxText('buy');
  const hiSell = await ctxText('sell');
  await check('right-click above the market offers a Buy STOP and a Sell LIMIT (paper)', /Buy stop at/.test(hiBuy) && /Sell limit at/.test(hiSell) && /paper/.test(hiBuy), `${hiBuy} / ${hiSell}`);
  await page.keyboard.press('Escape');
  await rightClickAt(0.62);
  const loBuy = await ctxText('buy');
  const loSell = await ctxText('sell');
  await check('right-click below the market offers a Buy LIMIT and a Sell STOP (paper)', /Buy limit at/.test(loBuy) && /Sell stop at/.test(loSell), `${loBuy} / ${loSell}`);
  const loPrice = Number(/at ([\d.]+)/.exec(loBuy)?.[1]);
  const ordersBefore = await page.$$eval(tid('paper-order'), (e) => e.length);
  await click('ctx-buy');
  await check('picking it fills the ticket: Buy, Limit, that price (nothing is sent)', await waitFor((p) => document.querySelector('[data-testid="trade-type-limit"]')?.getAttribute('aria-pressed') === 'true' && Math.abs(Number(document.querySelector('[data-testid="trade-price"]')?.value) - p) < 0.006 && document.querySelector('[data-testid="trade-side-buy"]')?.classList.contains('on') !== false, 4000, loPrice), `price field ${await page.$eval(tid('trade-price'), (e) => e.value).catch(() => '?')} vs ${loPrice}`);
  await check('…and no order was created by the menu', (await page.$$eval(tid('paper-order'), (e) => e.length)) === ordersBefore);
  const before = await page.$$eval('[data-testid="paper-order"][data-state="open"]', (e) => e.length);
  await setInput('trade-qty', '1');
  await click('trade-submit');
  await check('pressing the button places it', await waitFor((n) => document.querySelectorAll('[data-testid="paper-order"][data-state="open"]').length === n + 1, 4000, before), await msgText());
  await check('the open order is drawn on the chart as a chip', await waitFor(() => [...document.querySelectorAll('[data-testid="chart-order"][data-kind="paper"]')].some((c) => /BUY 1 @/.test(c.innerText)), 4000), await page.$$eval('[data-testid="chart-order"]', (c) => c.map((x) => x.innerText).join(' | ')));
  await page.screenshot({ path: path.join(out, 'chart-order-chip.png') });
  await rightClickAt(0.2);
  await click('ctx-buy'); // a Buy STOP
  await check('a Buy stop fills the ticket as SL-M with the trigger', await waitFor(() => document.querySelector('[data-testid="trade-type-slm"]')?.getAttribute('aria-pressed') === 'true' && Number(document.querySelector('[data-testid="trade-trigger"]')?.value) > 0, 4000));
  await page.$eval('[data-testid="chart-order"][data-kind="paper"] button', (e) => e.click());
  await check('the chip cancels the order (and leaves the chart)', await waitFor(() => document.querySelectorAll('[data-testid="chart-order"]').length === 0 && document.querySelectorAll('[data-testid="paper-order"][data-state="open"]').length === 0, 4000));
  await click('trade-mode-live');
  await rightClickAt(0.2);
  const liveBuy = await ctxText('buy');
  await check('in Live mode the menu only offers limit orders, labelled live', /Buy limit at/.test(liveBuy) && /live/.test(liveBuy) && !/stop/.test(liveBuy), liveBuy);
  await click('ctx-buy');
  await check('…and the live ticket is filled in as a limit order', await waitFor(() => !document.querySelector('[data-testid="trade-type-slm"]') && !!document.querySelector('[data-testid="trade-price"]'), 4000));
  await click('trade-mode-paper');

  // ---- 2. the option chain asks for a broker first
  await click('open-chain');
  await page.waitForSelector(tid('chain'), { timeout: 6000 });
  await check('the option chain opens from the top bar', await has('chain'));
  await check('with no broker it says so and offers Connect', await waitFor(() => !!document.querySelector('[data-testid="chain-problem"]'), 8000) && /Connect a broker/.test(await text('chain-problem')), (await text('chain-problem')).replace(/\n/g, ' ').slice(0, 140));
  await page.$eval('[data-testid="chain-problem"] .btn', (e) => e.click());
  await page.waitForSelector('.dialog .seg button', { timeout: 6000 });

  // ---- 3. connect the fake Groww; the chain works
  await clickText('.dialog .seg button', 'Groww');
  await sleep(300);
  await fill('API key', KEY);
  await fill('Authenticator code', SECRET);
  await clickText('.dialog .btn.primary', 'Connect Groww');
  await check('connecting closes the screen', await waitFor(() => !document.querySelector('.dialog'), 15000));
  await click('open-chain');
  await page.waitForSelector(tid('oc-under-NIFTY'), { timeout: 10000 });
  const unders = await page.$$eval('[data-testid^="oc-under-"]', (e) => e.map((x) => x.getAttribute('data-testid').slice(9)));
  await check('the list offers the broker\'s underlyings (NIFTY first, then RELIANCE)', unders[0] === 'NIFTY' && unders.includes('RELIANCE'), unders.join(','));
  await setInput('chain-title', '').catch(() => {});
  await page.type('.search input', 'rel');
  await check('typing filters the list', await waitFor(() => document.querySelectorAll('[data-testid^="oc-under-"]').length === 1, 3000));
  await page.$eval('.search input', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await click('oc-under-NIFTY');
  await page.waitForSelector('.oc-row[data-strike]', { timeout: 10000 });
  await check('the chain shows the title and many strikes', (await text('chain-title')) === 'NIFTY' && (await page.$$('.oc-row[data-strike]')).length >= 25);
  await check('the nearest expiry is chosen and there are several expiry chips', (await page.$$('.oc-exp button')).length === 3 && (await page.$eval('.oc-exp button[aria-selected="true"]', (e) => e.getAttribute('data-testid'))).startsWith('oc-exp-'));
  await check('the cash price of NIFTY is shown', await waitFor(() => /24,510/.test(document.querySelector('[data-testid="chain-spot"]')?.innerText ?? ''), 10000), await text('chain-spot'));
  await check('the money strike (24500) is marked', await waitFor(() => document.querySelector('.oc-row.atm')?.getAttribute('data-strike') === '24500', 6000), await page.$eval('.oc-row.atm', (e) => e.getAttribute('data-strike')).catch(() => 'none'));
  await check('strikes around the money show live prices', await waitFor(() => { const r = document.querySelector('.oc-row.atm'); return !!r && /\d/.test(r.querySelector('.oc-cell.ce .p')?.innerText ?? '') && /\d/.test(r.querySelector('.oc-cell.pe .p')?.innerText ?? ''); }, 10000));
  const farRow = await page.$eval('.oc-row[data-strike="23100"]', (e) => ({ live: e.classList.contains('live'), ce: e.querySelector('.oc-cell.ce .p')?.innerText })).catch(() => null);
  await check('a far-away strike streams nothing (shows ·), because one connection holds limited prices', !!farRow && !farRow.live && farRow.ce === '·', JSON.stringify(farRow));
  await check('the in-the-money calls are shaded (below the price)', await page.$eval('.oc-row[data-strike="24300"] .oc-cell.ce', (e) => e.classList.contains('itm')).catch(() => false));
  await page.screenshot({ path: path.join(out, 'chain-desktop.png') });

  const firstExp = await page.$eval('.oc-exp button[aria-selected="true"]', (e) => e.getAttribute('data-testid'));
  await page.$$eval('.oc-exp button', (b) => b[1].click());
  await check('another expiry loads its own chain', await waitFor((f) => document.querySelector('.oc-exp button[aria-selected="true"]')?.getAttribute('data-testid') !== f && document.querySelectorAll('.oc-row[data-strike]').length >= 25, 8000, firstExp));
  await check('…and the live prices follow it', await waitFor(() => { const r = document.querySelector('.oc-row.atm'); return !!r && /\d/.test(r.querySelector('.oc-cell.ce .p')?.innerText ?? ''); }, 10000));
  await check('the future of that expiry is offered', await has('chain-fut'));

  // ---- open interest (the fake Groww sends synthetic OI: call wall 3 strikes above the money, put wall 3 below, see server/mock/growwMock.ts)
  await check('open interest summary appears for the chain', await waitFor(() => !!document.querySelector('[data-testid="oc-oi-summary"]'), 25000), (await text('oi-updated')) || (await page.$eval(tid('oi-problem'), (e) => e.innerText).catch(() => 'no summary')));
  await check('PCR is a plain number', await waitFor(() => /^\d+\.\d{2}$/.test(document.querySelector('[data-testid="oc-pcr"]')?.innerText ?? ''), 4000), await text('oc-pcr'));
  await check('resistance is the call wall (24800) and support the put wall (24200)', (await text('oc-res')) === '24800' && (await text('oc-sup')) === '24200', `${await text('oc-res')} / ${await text('oc-sup')}`);
  await check('max pain is one of the strikes shown', /^\d{5}$/.test(await text('oc-maxpain')), await text('oc-maxpain'));
  await check('the future\'s OI and its buildup reading are shown', (await has('oc-fut-oi')) && /\d/.test(await text('oc-fut-oi')) && /Long buildup|Short buildup|Long unwinding|Short covering/.test(await text('oc-fut-oi')), (await text('oc-fut-oi')).replace(/\n/g, ' '));
  await check('the strike rows got OI cells with bars', await waitFor(() => document.querySelectorAll('.oc-oi[data-oi]').length >= 20, 6000), String(await page.$$eval('.oc-oi[data-oi]', (e) => e.length)));
  await check('R marks the strike with the most call OI and S the most put OI', await page.evaluate(() => document.querySelector('.oc-oi.ce.peak')?.getAttribute('data-testid') === 'oc-oi-ce-24800' && document.querySelector('.oc-oi.pe.peak')?.getAttribute('data-testid') === 'oc-oi-pe-24200' && document.querySelectorAll('.oc-oi.peak').length === 2));
  await check('changes since the previous close show in both colours', await page.evaluate(() => !!document.querySelector('.oc-oi .d.up') && !!document.querySelector('.oc-oi .d.down')));
  const apiOi = await page.evaluate(async () => { const e = document.querySelector('[data-testid^="oc-exp-"][aria-selected="true"]').getAttribute('data-testid').slice(7); const r = await fetch(`/api/in/fno/oi?u=NIFTY&expiry=${e}&centre=24510&strikes=40`, { credentials: 'same-origin' }); return r.json(); });
  const apiRow = apiOi.rows?.find((r) => r.strike === 24500);
  await check('the cell for 24500 shows what the hub sent', !!apiRow && (await page.$eval('[data-testid="oc-oi-ce-24500"]', (e) => Number(e.getAttribute('data-oi')))) === apiRow.ce.oi && (await page.$eval('[data-testid="oc-oi-pe-24500"]', (e) => Number(e.getAttribute('data-oi')))) === apiRow.pe.oi, JSON.stringify(apiRow));
  await check('open interest reached the page without the broker\'s key or token', !JSON.stringify(apiOi).includes(KEY) && !JSON.stringify(apiOi).includes('ACCESSTOKEN'));
  const lotsBefore = await text('oc-oi-ce-24500');
  await click('oi-unit-lots');
  await check('Lots shows fewer, smaller numbers than Qty and is remembered', (await waitFor((b) => document.querySelector('[data-testid="oc-oi-ce-24500"]')?.innerText !== b, 3000, lotsBefore)) && (await page.evaluate(() => localStorage.getItem('hdc.oi.unit'))) === 'lots', `${lotsBefore.replace(/\n/g, ' ')} → ${(await text('oc-oi-ce-24500')).replace(/\n/g, ' ')}`);
  await click('oi-unit-qty');
  await page.$eval('.oc-row.atm .oc-cell.ce', (e) => e.click());
  await check('the chain stays usable with OI columns: tapping a price still picks the contract', await waitFor(() => document.querySelector('.oc-row.atm .oc-cell.ce')?.getAttribute('aria-pressed') === 'true', 3000));
  await page.screenshot({ path: path.join(out, 'chain-oi.png') });

  await click('oc-view-oi');
  await check('the OI chart draws bars for calls and puts around the money', await waitFor(() => document.querySelectorAll('[data-testid^="oi-bar-ce-"]').length >= 10 && document.querySelectorAll('[data-testid^="oi-bar-pe-"]').length >= 10, 6000), String(await page.$$eval('[data-testid^="oi-bar-ce-"]', (e) => e.length)));
  await check('…with the underlying\'s price and max pain marked', (await has('oi-spot')) && (await has('oi-pain')));
  await check('…and the price label sits inside the picture (not cut off at the top)', await page.evaluate(() => { const t = document.querySelector('[data-testid="oi-spot"] text'); const svg = document.querySelector('[data-testid="oi-chart"]'); if (!t || !svg) return false; const a = t.getBoundingClientRect(); const b = svg.getBoundingClientRect(); return /24,510/.test(t.textContent ?? '') && a.top >= b.top - 0.5 && a.bottom <= b.bottom && a.left >= b.left && a.right <= b.right; }));
  await check('…and the tallest call bar is the call wall, the tallest put bar the put wall', await page.evaluate(() => { const top = (side) => [...document.querySelectorAll(`[data-testid^="oi-bar-${side}-"]`)].sort((a, b) => Number(b.getAttribute('data-value')) - Number(a.getAttribute('data-value')))[0]?.getAttribute('data-testid'); return top('ce') === 'oi-bar-ce-24800' && top('pe') === 'oi-bar-pe-24200'; }));
  await page.screenshot({ path: path.join(out, 'oi-chart.png') });
  await click('oi-mode-change');
  await check('Change in OI draws bars both above and below zero', await waitFor(() => document.querySelector('[data-testid="oi-chart"]')?.getAttribute('data-mode') === 'change' && [...document.querySelectorAll('[data-testid^="oi-bar-"]')].some((b) => Number(b.getAttribute('data-value')) < 0) && [...document.querySelectorAll('[data-testid^="oi-bar-"]')].some((b) => Number(b.getAttribute('data-value')) > 0), 4000));
  await page.screenshot({ path: path.join(out, 'oi-chart-change.png') });
  await click('oc-view-chain');
  await check('back on the chain, the strike rows and OI are still there', await waitFor(() => document.querySelectorAll('.oc-row[data-strike]').length >= 25 && document.querySelectorAll('.oc-oi[data-oi]').length >= 20, 4000));

  // ---- 4. pick a contract: chart + watchlist
  await page.$eval('.oc-row.atm .oc-cell.ce', (e) => e.click());
  await check('picking a call shows its name, lot and price per lot', await waitFor(() => /NIFTY .* 24500 CE/.test(document.querySelector('[data-testid="chain-sel-title"]')?.innerText ?? '') && /lot 75/.test(document.querySelector('[data-testid="chain-sel"]')?.innerText ?? '') && /per lot/.test(document.querySelector('[data-testid="chain-sel"]')?.innerText ?? ''), 8000), (await text('chain-sel')).replace(/\n/g, ' '));
  await click('chain-watch');
  await check('Watch adds it to the watchlist', await waitFor(() => JSON.parse(localStorage.getItem('zt.workspace.v1') ?? '{}').lists?.[0]?.items?.some((i) => /^NFO:NIFTY\d{2}[A-Z]{3}\d{2}24500CE$/.test(i.id ?? '')) || JSON.parse(localStorage.getItem('zt.workspace.v1') ?? '{}').watchlist?.some?.((i) => /^NFO:NIFTY/.test(i)), 4000));
  // ---- 4b. buy and sell from the chain (Paper)
  const shs = (id) => `[data-testid="chain-sheet"] [data-testid="${id}"]`; // the sheet's own ticket (the side panel's Trade tab may be showing another one)
  const sclick = async (id) => { await page.waitForSelector(shs(id), { timeout: 8000 }); await page.$eval(shs(id), (e) => e.click()); };
  const stext = (id) => page.$eval(shs(id), (e) => e.innerText).catch(() => '');
  const shown = (sel) => page.evaluate((q) => { const e = document.querySelector(q); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0; }, sel);
  await check('the picked call has Buy, Sell, Chart and Watch buttons', (await has('chain-buy')) && (await has('chain-sell')) && (await has('chain-open')) && (await has('chain-watch')) && (await page.$eval(tid('chain-buy'), (e) => !e.disabled)));
  await click('chain-buy');
  await check('Buy opens the order sheet for the picked contract, in place of the table', await waitFor(() => !!document.querySelector('[data-testid="chain-sheet"]') && /24500 CE/.test(document.querySelector('[data-testid="sheet-title"]')?.innerText ?? ''), 6000) && !(await shown('.oc-table')) && (await shown('[data-testid="chain-sheet"]')) && (await shown('[data-testid="chain-sheet"] [data-testid="trade-submit"]')), await text('sheet-title'));
  await check('the sheet starts in Paper, with Buy chosen and the contract on the ticket', (await page.$eval(shs('sheet-mode-paper'), (e) => e.getAttribute('aria-pressed'))) === 'true' && (await waitFor(() => /NIFTY.*24500CE/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-sym"]')?.innerText ?? ''), 8000)) && (await page.$eval(shs('trade-side-buy'), (e) => e.getAttribute('aria-pressed'))) === 'true', await stext('trade-sym'));
  await check('an option is ordered in LOTS (label, units shown, NRML / MIS)', (await page.$eval('[data-testid="chain-sheet"] label[for="trade-qty"]', (e) => e.textContent.trim())) === 'Lots' && (await waitFor(() => /= 75 units \(1 lot = 75\)/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-units"]')?.innerText ?? ''), 6000)) && (await stext('trade-prod-delivery')) === 'NRML' && (await stext('trade-prod-intraday')) === 'MIS', await stext('trade-units'));
  await check('the ticket has the last price and pre-fills the limit', await waitFor(() => /\d/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-last"]')?.innerText ?? '') && Number(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-price"]')?.value) > 0, 12000), (await stext('trade-last')) + ' / ' + (await page.$eval(shs('trade-price'), (e) => e.value).catch(() => '')));
  await page.$eval(shs('trade-qty'), (e) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '2'); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await check('2 lots = 150 units', await waitFor(() => /= 150 units/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-units"]')?.innerText ?? ''), 3000), await stext('trade-units'));
  await check('Paper shows the expiry note for an option', /not settled at expiry/.test(await stext('trade-option-note')));
  await sclick('trade-submit');
  await check('Buying 2 lots in Paper fills at the last price', await waitFor(() => /Paper order filled: BUY 2 lots \(150\) NIFTY\d{2}[A-Z]{3}\d{2}24500CE @/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-msg"]')?.innerText ?? ''), 6000), await stext('trade-msg'));
  await sclick('sheet-mode-live');
  await check('Live in the sheet says it sends a real order and is untested for options', await waitFor(() => /real order/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="sheet-live-note"]')?.innerText ?? '') && /never been run against a real account/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="sheet-live-note"]')?.innerText ?? ''), 4000));
  await check('Live names what is missing instead of sending (no broker order is possible here)', await waitFor(() => !!document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-blocker"]') || (document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-review-btn"]')?.disabled ?? true), 6000));
  await sclick('trade-side-sell');
  await check('Live Sell on an option warns that it can open a short position', await waitFor(() => /short position/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-short-warn"]')?.innerText ?? ''), 3000));
  await sclick('sheet-mode-paper');
  await click('sheet-back');
  await check('Back returns to the chain with the contract still picked', await waitFor(() => !document.querySelector('[data-testid="chain-sheet"]'), 3000) && (await shown('.oc-table')) && /24500 CE/.test(await text('chain-sel-title')));
  // sell (write) a put: a short, with margin
  await page.$eval('.oc-row.atm .oc-cell.pe', (e) => e.click());
  await check('picking the put changes the selection', await waitFor(() => /24500 PE/.test(document.querySelector('[data-testid="chain-sel-title"]')?.innerText ?? ''), 4000));
  await click('chain-sell');
  await check('Sell opens the sheet on Sell', await waitFor(() => /24500 PE/.test(document.querySelector('[data-testid="sheet-title"]')?.innerText ?? '') && document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-side-sell"]')?.getAttribute('aria-pressed') === 'true', 6000));
  await check('the Sell button says how much paper margin a short blocks', await waitFor(() => /opens a short: about ₹[\d,]+ of paper margin is blocked/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-option-note"]')?.innerText ?? ''), 6000), await stext('trade-option-note'));
  await waitFor(() => Number(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-price"]')?.value) > 0, 12000);
  await sclick('trade-submit');
  await check('Selling 1 lot in Paper fills (a short)', await waitFor(() => /Paper order filled: SELL 1 lot \(75\) NIFTY\d{2}[A-Z]{3}\d{2}24500PE @/.test(document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-msg"]')?.innerText ?? ''), 6000), await stext('trade-msg'));
  await page.screenshot({ path: path.join(out, 'chain-order-sheet.png') });
  await click('sheet-back');
  await page.$eval('.oc-row.atm .oc-cell.ce', (e) => e.click());
  await click('chain-open');
  await check('Open chart closes the chain', await waitFor(() => !document.querySelector('.dialog'), 4000));
  await waitFor(() => { const w = JSON.parse(localStorage.getItem('zt.workspace.v1') ?? '{}'); return /^NFO:/.test(w.panels?.find((p) => p.id === w.active)?.symbolId ?? ''); }, 5000);
  const ws1 = await workspaceNow();
  const sid = ws1.panels?.find((p) => p.id === ws1.active)?.symbolId ?? '';
  await check('the chart now shows the option contract', /^NFO:NIFTY\d{2}[A-Z]{3}\d{2}24500CE$/.test(sid), sid);
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  await sleep(2500);
  await check('the contract chart loads (no "Symbol not found")', !(await has('nf-chain')) && (await page.$$('.panel canvas')).length > 0);
  await check('the chart header names the contract', /NIFTY/.test(await page.evaluate(() => document.querySelector('.panel')?.innerText ?? '')));
  await check('an option chart has Buy / Sell too, under its name', await page.evaluate(() => { const n = document.querySelector('.panel .legend .row')?.getBoundingClientRect(); const t = document.querySelector('[data-testid="chart-trade"]')?.getBoundingClientRect(); return !!n && !!t && t.top >= n.bottom - 1; }));
  await click('chart-buy');
  await check('Buy on an option chart opens the Trade tab on that contract, in lots', await waitFor(() => /NIFTY.*24500CE/.test(document.querySelector('[data-testid="trade-sym"]')?.innerText ?? '') && document.querySelector('[data-testid="trade-side-buy"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('label[for="trade-qty"]')?.textContent.trim() === 'Lots', 8000), await text('trade-sym'));
  await clickText('.tabs button', 'Watch');
  const cb = await page.$eval('.panel-body', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.click(cb.x + cb.w * 0.45, cb.y + cb.h * 0.4, { button: 'right' });
  await page.waitForSelector(tid('chart-menu'), { timeout: 4000 });
  await check('an option chart\'s menu now has Buy / Sell entries too (Paper), and still has the alert', (await has('ctx-buy')) && (await has('ctx-sell')) && /Add alert at/.test(await text('chart-menu')));
  await page.keyboard.press('Escape');
  await page.screenshot({ path: path.join(out, 'chain-contract-chart.png') });

  // ---- 5. the Trade tab refuses futures and options (Paper and Live)
  await openTrade();
  await check('the Trade tab ticket takes the option contract (in lots) — no "not available" message', await waitFor(() => /NIFTY.*24500CE/.test(document.querySelector('[data-testid="trade-sym"]')?.innerText ?? ''), 6000) && !(await has('trade-untradable')) && (await page.$eval('label[for="trade-qty"]', (e) => e.textContent.trim())) === 'Lots');
  await check('the paper positions list the long call in lots and the short put as short', await waitFor(() => { const t = [...document.querySelectorAll('[data-testid="paper-position"]')].map((e) => e.innerText.replace(/\s+/g, ' ')); return t.some((x) => /24500CE 2 lots \(150\) @/.test(x)) && t.some((x) => /24500PE short 1 lot \(75\) @/.test(x)); }, 6000), (await page.evaluate(() => [...document.querySelectorAll('[data-testid="paper-position"]')].map((e) => e.innerText.replace(/\s+/g, ' ')).join(' || '))));
  await check('the short put blocks paper margin, shown beside cash and equity', await waitFor(() => /₹[\d,]+/.test(document.querySelector('[data-testid="paper-margin"]')?.innerText ?? ''), 4000), await text('paper-margin'));
  await click('trade-mode-live');
  await check('Live: the option contract can be reviewed (not blocked as "not available"), limit-only', !(await has('trade-untradable')) && /limit orders only/.test(await text('trade-live-types')));
  await click('trade-mode-paper');
  const refusal = await page.evaluate(async (sym) => { const r = await fetch('/api/in/trade/order', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: { sym, side: 'BUY', qty: 1, price: 100, product: 'DELIVERY' } }) }); let b = null; try { b = await r.json(); } catch {} return { status: r.status, body: b }; }, sid);
  await check('the server refuses an unarmed order (even a valid option order) and says why', refusal.status >= 400 && refusal.status < 500 && /futures|options|not available|armed/i.test(JSON.stringify(refusal.body)), JSON.stringify(refusal));

  // ---- 6. search finds a contract by typing it
  await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
  await page.waitForSelector('.search input', { timeout: 5000 });
  await check('the search box links to the option chain', await has('search-chain'));
  await page.type('.search input', 'NIFTY 24600 PE');
  await check('typing "NIFTY 24600 PE" finds the put, tagged as an option', await waitFor(() => [...document.querySelectorAll('.row-item')].some((r) => /24600 PE/.test(r.innerText) && /option/.test(r.innerText)), 8000), await page.evaluate(() => (document.querySelector('.list')?.innerText ?? '').replace(/\n/g, ' | ').slice(0, 200)));
  await page.$$eval('.row-item', (rows) => rows.find((r) => /24600 PE/.test(r.innerText))?.click());
  await sleep(1500);
  const ws2 = await workspaceNow();
  await check('picking it opens that contract in the chart', /24600PE$/.test(ws2.panels?.find((p) => p.id === ws2.active)?.symbolId ?? ''));

  // ---- 7. an expired / unknown contract says why
  await page.evaluate(() => { const w = JSON.parse(localStorage.getItem('zt.workspace.v1')); w.panels[0].symbolId = 'NFO:NIFTY01JAN24FUT'; localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); });
  await page.reload({ waitUntil: 'load' });
  await check('an expired contract says it is not in the broker\'s list and offers the option chain', await waitFor(() => !!document.querySelector('[data-testid="nf-chain"]'), 15000) && /expiry/.test(await page.evaluate(() => document.body.innerText)));
  await click('nf-chain');
  await check('…the button opens the chain for that underlying', await waitFor(() => document.querySelector('[data-testid="chain-title"]')?.innerText === 'NIFTY', 10000));
  await page.keyboard.press('Escape');

  // ---- 8. phone layout
  const phone = await browser.newPage();
  await phone.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
  await phone.evaluateOnNewDocument((off) => { const R = Date; const now = () => R.now() + off; class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } } window.Date = D; }, OFFSET);
  await phone.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await phone.waitForSelector('.panel canvas', { timeout: 15000 });
  // the saved broker details sign this browser in by themselves (same origin, shared storage)
  await sleep(2500);
  await phone.evaluate(() => { document.querySelector('[data-testid="wl-chain"]')?.click(); });
  const phoneHasWl = await phone.$(tid('wl-chain'));
  if (!phoneHasWl) {
    // the watchlist is a tab on the phone: open it first
    await phone.evaluate(() => { [...document.querySelectorAll('.bottom-bar button, .mobile-bar button, nav button')].find((b) => /Watch/i.test(b.textContent))?.click(); });
    await sleep(500);
    await phone.evaluate(() => { document.querySelector('[data-testid="wl-chain"]')?.click(); });
  }
  await phone.waitForSelector(tid('chain'), { timeout: 8000 }).catch(() => {});
  await check('the option chain opens on a phone from the watchlist', !!(await phone.$(tid('chain'))));
  await phone.waitForSelector(tid('oc-under-NIFTY'), { timeout: 10000 }).catch(() => {});
  await phone.evaluate(() => document.querySelector('[data-testid="oc-under-NIFTY"]')?.click());
  await phone.waitForSelector('.oc-row[data-strike]', { timeout: 10000 }).catch(() => {});
  await check('the phone chain also shows live prices around the money', await phone.waitForFunction(() => { const r = document.querySelector('.oc-row.atm'); return !!r && /\d/.test(r.querySelector('.oc-cell.ce .p')?.innerText ?? ''); }, { timeout: 15000 }).then(() => true, () => false));
  await check('the phone chain also shows open interest cells', await phone.waitForFunction(() => document.querySelectorAll('.oc-oi[data-oi]').length >= 10, { timeout: 25000 }).then(() => true, () => false));
  const over = await phone.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, dw: document.querySelector('.dialog')?.scrollWidth, dcw: document.querySelector('.dialog')?.clientWidth, tw: document.querySelector('.oc-table')?.scrollWidth, tcw: document.querySelector('.oc-table')?.clientWidth }));
  await check('no sideways scrolling on a phone (chain open)', over.sw <= over.iw + 1 && (over.dw ?? 0) <= (over.dcw ?? 0) + 1 && (over.tw ?? 0) <= (over.tcw ?? 0) + 1, JSON.stringify(over));
  await phone.screenshot({ path: path.join(out, 'chain-phone.png') });
  // the chain is a full-screen sheet on a phone (not a small floating card) and the table gets most of it
  const sheet = await phone.evaluate(() => {
    const d = document.querySelector('.dialog').getBoundingClientRect();
    const t = document.querySelector('.oc-table').getBoundingClientRect();
    const rows = [...document.querySelectorAll('.oc-row[data-strike]')].filter((r) => { const b = r.getBoundingClientRect(); return b.top >= t.top - 1 && b.bottom <= t.bottom + 1; });
    return { dl: Math.round(d.left), dt: Math.round(d.top), dw: Math.round(d.width), dh: Math.round(d.height), iw: innerWidth, ih: innerHeight, table: Math.round(t.height), rows: rows.length };
  });
  await check('phone: the option chain fills the whole screen', sheet.dl === 0 && sheet.dt === 0 && sheet.dw === sheet.iw && sheet.dh >= sheet.ih - 1, JSON.stringify(sheet));
  await check('phone: the table has at least 45% of the screen height', sheet.table >= sheet.ih * 0.45, JSON.stringify(sheet));
  await check('phone: at least 8 strikes are fully visible at once (it was 3–4 in a small card)', sheet.rows >= 8, JSON.stringify(sheet));
  await check('phone: the long notes are tucked away until the (i) button is pressed', await phone.evaluate(() => { const n = document.querySelector('[data-testid="chain-note"] .muted'); return !!n && getComputedStyle(n).display === 'none'; }));
  await phone.evaluate(() => document.querySelector('[data-testid="chain-info"]')?.click());
  await sleep(300);
  await check('phone: the (i) button shows the notes, including how to trade options (Buy / Sell)', await phone.evaluate(() => { const n = document.querySelector('[data-testid="chain-note"] .muted'); return !!n && getComputedStyle(n).display !== 'none' && /Buy or Sell/.test(n.innerText); }));
  await phone.evaluate(() => document.querySelector('[data-testid="chain-info"]')?.click());
  await sleep(200);
  await phone.evaluate(() => document.querySelector('[data-testid="oc-view-oi"]')?.click());
  await sleep(1200);
  const oiPhone = await phone.evaluate(() => { const t = document.querySelector('.oc-table'); const c = document.querySelector('[data-testid="oi-chart"]')?.getBoundingClientRect(); return { chart: !!c && c.height > 150, tw: t?.scrollWidth, tcw: t?.clientWidth, sw: document.documentElement.scrollWidth, iw: innerWidth, top: Math.round(t?.scrollTop ?? -1) }; });
  await check('phone: the OI chart view opens at its top, with no sideways scroll of the page', oiPhone.chart && oiPhone.sw <= oiPhone.iw + 1 && oiPhone.top === 0, JSON.stringify(oiPhone));
  await phone.screenshot({ path: path.join(out, 'chain-phone-oi.png') });
  await phone.evaluate(() => document.querySelector('[data-testid="oc-view-chain"]')?.click());
  await sleep(300);
  // buy / sell on a phone
  await phone.evaluate(() => document.querySelector('.oc-row.atm .oc-cell.ce')?.click());
  await sleep(400);
  const bar = await phone.evaluate(() => { const sel = document.querySelector('[data-testid="chain-sel"]'); const bs = [...sel.querySelectorAll('.oc-btns .btn')].map((b) => b.getBoundingClientRect()); const sr = sel.getBoundingClientRect(); return { n: bs.length, rows: new Set(bs.map((b) => Math.round(b.top))).size, inside: bs.every((b) => b.left >= sr.left - 1 && b.right <= sr.right + 1), minW: Math.round(Math.min(...bs.map((b) => b.width))), minH: Math.round(Math.min(...bs.map((b) => b.height))), selH: Math.round(sr.height) }; });
  await check('phone: Buy, Sell, Chart and Watch sit on one tappable row inside the bar', bar.n === 4 && bar.rows === 1 && bar.inside && bar.minW >= 56 && bar.minH >= 32, JSON.stringify(bar));
  const rowsBefore = await phone.evaluate(() => { const t = document.querySelector('.oc-table').getBoundingClientRect(); return [...document.querySelectorAll('.oc-row[data-strike]')].filter((r) => { const b = r.getBoundingClientRect(); return b.top >= t.top - 1 && b.bottom <= t.bottom + 1; }).length; });
  await check('phone: with a contract picked the table still shows 6+ strikes', rowsBefore >= 6, String(rowsBefore));
  await phone.evaluate(() => document.querySelector('[data-testid="chain-buy"]')?.click());
  await phone.waitForSelector('[data-testid="chain-sheet"] [data-testid="trade-submit"]', { timeout: 8000 }).catch(() => {});
  await sleep(800);
  const ps = await phone.evaluate(() => { const sh = document.querySelector('[data-testid="chain-sheet"]').getBoundingClientRect(); const dl = document.querySelector('.dialog'); const sub = document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-submit"]'); const sr = sub.getBoundingClientRect(); return { sheetW: Math.round(sh.width), sheetH: Math.round(sh.height), iw: innerWidth, ih: innerHeight, sw: document.documentElement.scrollWidth, dw: dl.scrollWidth, dcw: dl.clientWidth, submitVisible: sr.top >= 0 && sr.bottom <= innerHeight, submitH: Math.round(sr.height) }; });
  await check('phone: the order sheet fills the screen without sideways scrolling', ps.sheetW >= ps.iw - 2 && ps.sheetH > ps.ih * 0.7 && ps.sw <= ps.iw + 1 && ps.dw <= ps.dcw + 1, JSON.stringify(ps));
  await phone.evaluate(() => document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-submit"]')?.scrollIntoView({ block: 'center' }));
  await sleep(200);
  await phone.screenshot({ path: path.join(out, 'chain-order-sheet-phone.png') });
  await check('phone: the Buy (paper) button can be scrolled into view and is big enough to tap', await phone.evaluate(() => { const r = document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-submit"]').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.height >= 32; }));
  await phone.evaluate(() => document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-submit"]')?.click());
  await check('phone: a paper buy works and the answer is on screen', await phone.waitForFunction(() => { const m = document.querySelector('[data-testid="chain-sheet"] [data-testid="trade-msg"]'); if (!m || !/Paper order filled: BUY 1 lot \(75\)/.test(m.innerText)) return false; const r = m.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }, { timeout: 8000 }).then(() => true, () => false));
  await phone.evaluate(() => document.querySelector('[data-testid="sheet-back"]')?.click());
  await sleep(300);
  await check('phone: Chain goes back to the table', await phone.evaluate(() => !document.querySelector('[data-testid="chain-sheet"]') && document.querySelector('.oc-table').getBoundingClientRect().height > 200));
  await phone.evaluate(() => document.querySelector('.dialog [aria-label="Close"]')?.click());
  await sleep(300);
  await check('phone: the close button leaves the chain', !(await phone.$('.dialog')));
  // the chart's Buy / Sell on a phone (the phone's chart is on an expired contract from the earlier steps: go back to RELIANCE first)
  await phone.evaluate((w) => localStorage.setItem('zt.workspace.v1', JSON.stringify(w)), workspace);
  await phone.reload({ waitUntil: 'load' });
  await phone.waitForSelector('.panel canvas', { timeout: 15000 });
  await phone.evaluate(() => [...document.querySelectorAll('.bottom-nav button')].find((b) => /Chart/.test(b.textContent))?.click());
  await sleep(1500);
  await check('phone: the chart has Buy and Sell under the symbol name, easy to tap', await phone.evaluate(() => { const n = document.querySelector('.panel .legend .row')?.getBoundingClientRect(); const b = document.querySelector('[data-testid="chart-buy"]')?.getBoundingClientRect(); const s2 = document.querySelector('[data-testid="chart-sell"]')?.getBoundingClientRect(); return !!n && !!b && !!s2 && b.top >= n.bottom - 1 && b.height >= 24 && b.width >= 48 && s2.left >= b.right - 1 && s2.right <= innerWidth; }));
  await phone.screenshot({ path: path.join(out, 'chart-buy-sell-phone.png') });
  await phone.evaluate(() => document.querySelector('[data-testid="chart-sell"]')?.click());
  await check('phone: Sell on the chart opens the Trade page with Sell chosen for this symbol', await phone.waitForFunction(() => document.querySelector('[data-testid="trade-side-sell"]')?.getAttribute('aria-pressed') === 'true' && /RELIANCE/.test(document.querySelector('[data-testid="trade-sym"]')?.innerText ?? '') && [...document.querySelectorAll('.bottom-nav button.on')].some((b) => b.textContent.trim() === 'Trade'), { timeout: 6000 }).then(() => true, () => false));
  await phone.close();

  await check('no secrets (broker key, token) reached the hub log', !hubLog.includes(KEY) && !hubLog.toUpperCase().includes(SECRET) && !hubLog.includes('ACCESSTOKEN-0123456789-SECRET'));
  await check('…nor the page text', !(await bodyText()).includes(KEY) && !(await page.content()).includes('ACCESSTOKEN-0123456789-SECRET'));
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
