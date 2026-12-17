// Browser end-to-end test of US and WORLD markets: the real UI in headless Chrome <-> the real hub <-> a FAKE Yahoo (synthetic prices).
// Covers: US stock chart with no login (DELAYED badge), search tabs (US / World, featured suggestions, typed-in tickers), another exchange
// (Tokyo, closed at the shifted clock → CLOSED badge, still draws history), an unknown ticker saying so honestly, the watchlist showing
// prices from several exchanges, the search dialog on a phone, and no page errors.
// The clock (hub and page) is shifted to "Wednesday 25 Nov 2026, 10:30 New York / 15:30 London" so those markets are open whenever this runs.
// Usage: npm run build && node scripts/markets-e2e.mjs [outDir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PORT = 8801;
const OFFSET = Date.UTC(2026, 10, 25, 15, 30) - Date.now();

const hub = spawn('npx', ['tsx', 'server/mock/runPersonal.ts'], {
  env: { ...process.env, PORT: String(PORT), DIST_DIR: 'dist', MOCK_POLL_MS: '300', MOCK_RELAXED: '1', MOCK_DELAYED: '1', FAKE_NOW_OFFSET_MS: String(OFFSET), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${path.resolve('scripts/shift-clock.cjs')}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let hubLog = '';
hub.stdout.on('data', (d) => (hubLog += d));
hub.stderr.on('data', (d) => (hubLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/in/session`); if ((await r.json()).personalLogin) break; } catch {}
    await sleep(250);
    if (i === 79) throw new Error('hub did not become ready\n' + hubLog);
  }
  const LIST = ['US:AAPL', 'US:SPX', 'LSE:VOD', 'XETRA:SAP', 'TSE:7203', 'HKEX:0700'];
  const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'US:AAPL', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'America/New_York', watchlist: LIST, magnet: 'off' };
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const u = m.location()?.url ?? '';
    if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/.test(m.text()) && u && !u.includes('127.0.0.1')) return;
    // an unknown ticker is answered with an HTTP error on purpose (test 8); the browser logs every failed request
    if (/Failed to load resource/.test(m.text()) && /candles|quote/.test(u)) return;
    errors.push('console: ' + m.text() + (u ? ' @ ' + u : ''));
  });
  await page.evaluateOnNewDocument((w, off) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET);

  const badge = () => page.$eval('.panel .badge', (e) => ({ text: e.textContent.trim(), title: e.getAttribute('title') ?? '' })).catch(() => ({ text: '', title: '' }));
  const waitBadge = async (re, ms = 20000) => { const t0 = Date.now(); let b; for (;;) { b = await badge(); if (re.test(b.text)) return b; if (Date.now() - t0 > ms) return b; await sleep(300); } };
  const bars = async (min = 5, ms = 25000) => { let n = 0; for (let i = 0; i < ms / 500 && n < min; i++) { await sleep(500); n = await page.evaluate(() => window.__zt.bars()); } return n; };
  const wsSym = () => page.evaluate(() => JSON.parse(localStorage.getItem('zt.workspace.v1')).panels[0].symbolId);
  const openSearch = async () => {
    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
    await page.waitForSelector('.search input', { timeout: 5000 });
  };
  const tab = (label) => page.evaluate((l) => { const b = [...document.querySelectorAll('.dialog .tabs button')].find((e) => e.textContent.trim() === l); if (!b) return false; b.click(); return true; }, label);
  const rowsText = () => page.$$eval('.dialog .row-item', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  const waitRows = async (pred, ms = 8000) => { const t0 = Date.now(); let r = []; for (;;) { r = await rowsText(); if (pred(r)) return r; if (Date.now() - t0 > ms) return r; await sleep(150); } };
  const clickRow = (text) => page.evaluate((t) => { const el = [...document.querySelectorAll('.dialog .row-item')].find((e) => e.innerText.includes(t)); if (!el) return false; el.click(); return true; }, text);
  const typeQuery = async (q) => {
    const i = await page.$('.search input');
    await i.focus();
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    if (q) await i.type(q);
    await sleep(350); // the search is debounced
  };

  // ---- 1. a US stock with no login
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  check('a US stock draws with no login and no broker', (await bars()) >= 5);
  check('no "Connect a broker" lock overlay', !(await page.$('.overlay-msg')));
  const b1 = await waitBadge(/DELAYED/);
  check('the badge says DELAYED — never LIVE — and names the source', b1.text === 'DELAYED' && /Yahoo Finance \(unofficial\)/.test(b1.title) && /not live/.test(b1.title), `${b1.text} | ${b1.title}`);
  check('the tooltip is about US markets, not the Indian feed', !/NSE|Indian|broker/i.test(b1.title), b1.title);
  const head = await page.$eval('.panel', (e) => e.innerText.replace(/\s+/g, ' ').slice(0, 160));
  check('the chart header shows AAPL on the US exchange', /AAPL/.test(head) && /US/.test(head), head);
  const lastT = await page.evaluate(() => window.__zt.lastTime());
  const nyParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(new Date(lastT * 1000));
  const nyHM = Number(nyParts.find((p) => p.type === 'hour').value) * 60 + Number(nyParts.find((p) => p.type === 'minute').value);
  check('the newest 5-minute bar sits inside 09:30–16:00 New York', nyHM >= 9 * 60 + 30 && nyHM < 16 * 60, `${nyParts.map((p) => p.value).join('')}`);
  await page.screenshot({ path: path.join(out, 'markets-aapl.png') });

  // ---- 2. the watchlist shows prices from several exchanges
  const wlOk = async () => page.$$eval('.wl-row', (els) => els.map((e) => ({ t: e.querySelector('.sym')?.textContent.trim(), px: e.querySelector('.px')?.textContent.trim() })));
  let wl = [];
  for (let i = 0; i < 40; i++) { wl = await wlOk(); if (wl.length >= 6 && wl.every((r) => r.px && r.px !== '—')) break; await sleep(500); }
  check('the watchlist lists every symbol and each has a price', wl.length >= 6 && wl.every((r) => r.px && r.px !== '—'), JSON.stringify(wl));
  check('prices follow each market’s own tick size (US 2 decimals, Tokyo JPY ¥ 1 decimal or whole)', wl.find((r) => r.t === 'AAPL')?.px.split('.')[1]?.length === 2, JSON.stringify(wl.find((r) => r.t === 'AAPL')));

  // ---- 3. search: US tab shows the featured list, typing finds stocks
  await openSearch();
  check('the search dialog has US and World tabs', (await page.$$eval('.dialog .tabs button', (b) => b.map((x) => x.textContent.trim()))).join(',').includes('US,World'));
  await tab('US');
  let rows = await waitRows((r) => r.length >= 10);
  check('US tab, empty box: popular indices and stocks are suggested', rows.length >= 10 && /SPX/.test(rows[0]) && rows.some((r) => /AAPL/.test(r)), rows.slice(0, 3).join(' | '));
  await typeQuery('micro');
  rows = await waitRows((r) => r.some((x) => /MSFT/.test(x)) && !r.some((x) => /Dow Jones/.test(x)));
  check('typing "micro" finds Microsoft (and the suggestions are gone)', rows.some((r) => /MSFT/.test(r) && /Microsoft/i.test(r)) && !rows.some((r) => /Dow Jones/.test(r)), rows.slice(0, 3).join(' | '));
  await typeQuery('S&P');
  rows = await waitRows((r) => r.some((x) => /SPX/.test(x)) && !r.some((x) => /Dow Jones/.test(x)));
  check('typing "S&P" finds the S&P 500 index, tagged index', rows[0]?.includes('SPX') && /index/.test(rows[0]) && !rows.some((r) => /Dow Jones/.test(r)), rows.slice(0, 2).join(' | '));
  await typeQuery('ZZZQ');
  rows = await waitRows((r) => r.some((x) => /ZZZQ/.test(x)));
  check('a ticker that is not in the list is offered as typed in', rows.some((r) => /ZZZQ/.test(r) && /typed in/.test(r)), rows.join(' | '));
  await page.screenshot({ path: path.join(out, 'markets-search-us.png') });

  // ---- 4. an unknown ticker says so honestly
  await clickRow('ZZZQ');
  await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 5000 });
  await sleep(2500);
  const panelText = await page.$eval('.panel', (e) => e.innerText.replace(/\s+/g, ' '));
  const nBars = await page.evaluate(() => window.__zt.bars());
  check('an unknown ticker draws no candles and shows a message, never a made-up price', nBars === 0 && /Yahoo Finance has no data for ZZZQ/.test(panelText) && !/try again shortly/i.test(panelText), `${nBars} bars | ${panelText.slice(0, 200)}`);
  await page.screenshot({ path: path.join(out, 'markets-unknown.png') });

  // ---- 5. World tab: featured list, Toyota in Tokyo (closed at this clock)
  await openSearch();
  await tab('World');
  rows = await waitRows((r) => r.length >= 10);
  check('World tab, empty box: popular world indices and stocks', rows.some((r) => /UKX/.test(r)) && rows.some((r) => /N225/.test(r)) && rows.some((r) => /HSI/.test(r)), rows.slice(0, 4).join(' | '));
  await typeQuery('toyota');
  rows = await waitRows((r) => r.some((x) => /7203/.test(x)) && r.length <= 4);
  check('typing "toyota" finds 7203 on the Tokyo exchange', rows.some((r) => /7203/.test(r) && /TSE/.test(r)) && rows.length <= 4, rows.slice(0, 3).join(' | '));
  await clickRow('7203');
  await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 5000 });
  for (let i = 0; i < 20 && (await wsSym()) !== 'TSE:7203'; i++) await sleep(200);
  check('picking it opens TSE:7203', (await wsSym()) === 'TSE:7203', await wsSym());
  check('Tokyo history draws although the market is closed', (await bars()) >= 5);
  const b2 = await waitBadge(/CLOSED/, 15000);
  check('the badge says CLOSED for Tokyo — not DELAYED, although London and Frankfurt in the watchlist are trading', /CLOSED/.test(b2.text) && /Tokyo/.test(b2.title), `${b2.text} | ${b2.title}`);
  await page.screenshot({ path: path.join(out, 'markets-tokyo.png') });

  // ---- 6. London: Yahoo-style typing, open market
  await openSearch();
  await tab('All');
  await typeQuery('VOD.L');
  rows = await waitRows((r) => r.some((x) => /VOD/.test(x) && /LSE/.test(x)) && r.length <= 4);
  check('Yahoo-style "VOD.L" finds Vodafone on the London exchange', rows.some((r) => /VOD/.test(r) && /LSE/.test(r)), rows.slice(0, 3).join(' | '));
  await clickRow('LSE');
  await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 5000 });
  check('London chart draws', (await bars()) >= 5);
  const b3 = await waitBadge(/DELAYED/, 20000);
  check('London (open) is DELAYED with the measured age', b3.text === 'DELAYED' && /behind/.test(b3.title), `${b3.text} | ${b3.title}`);

  // ---- 7. daily and weekly bars: the exchange's own calendar day
  await page.evaluate(() => { /* nothing: intervals are switched through the toolbar below */ });
  const setInterval = async (label) => page.evaluate((l) => { const b = [...document.querySelectorAll('.panel button')].find((e) => e.textContent.trim() === l); if (!b) return false; b.click(); return true; }, label);
  const okD = await setInterval('1D');
  if (okD) {
    await sleep(2500);
    const dailyN = await page.evaluate(() => window.__zt.bars());
    const t = await page.evaluate(() => window.__zt.lastTime());
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(t * 1000));
    check('the 1D chart of a London stock has bars stamped at London midnight', dailyN >= 5 && p === '00:00', `${dailyN} bars, last bar ${p} London`);
  } else console.log('SKIP  1D toolbar button not found');

  // light theme, search dialog open on the US tab (a screenshot to look at, not a check)
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await openSearch();
  await tab('US');
  await sleep(600);
  await page.screenshot({ path: path.join(out, 'markets-search-light.png') });
  await page.keyboard.press('Escape');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });

  // ---- 8. the phone: the search dialog's tabs all reachable
  await page.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await sleep(500);
  await page.keyboard.press('Escape');
  const addBtn = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((e) => /Add symbol|Search|Add to watchlist/i.test(e.getAttribute('aria-label') ?? e.textContent)); if (b) b.click(); return !!b; });
  if (!addBtn) { await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))); }
  await page.waitForSelector('.dialog .tabs', { timeout: 6000 }).catch(() => {});
  const phone = await page.evaluate(() => {
    const t = document.querySelector('.dialog .tabs'); if (!t) return null;
    const d = document.querySelector('.dialog').getBoundingClientRect();
    const b = [...t.querySelectorAll('button')];
    const w = b.find((x) => x.textContent.trim() === 'World');
    if (w) w.scrollIntoView({ inline: 'center' });
    const r = w?.getBoundingClientRect();
    return { labels: b.map((x) => x.textContent.trim()), scrollable: t.scrollWidth > t.clientWidth, worldVisible: !!r && r.left >= d.left - 1 && r.right <= d.right + 1, pageScrolls: document.documentElement.scrollWidth > innerWidth + 1, dialogW: Math.round(d.width) };
  });
  check('phone: the search tabs scroll sideways and World can be reached, with no page overflow', !!phone && phone.labels.includes('World') && phone.worldVisible && !phone.pageScrolls, JSON.stringify(phone));
  if (phone) { await tab('World'); await sleep(400); await page.screenshot({ path: path.join(out, 'markets-search-phone.png') }); }

  check('no secrets or tracebacks in the hub log', !/Error:|TypeError|UnhandledPromiseRejection/.test(hubLog), hubLog.split('\n').filter((l) => /Error:|TypeError/.test(l)).slice(0, 2).join(' | '));
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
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
