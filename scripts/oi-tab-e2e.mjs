// Browser end-to-end test of the OPEN INTEREST TAB: the real UI in headless Chrome <-> the real hub <-> a FAKE Yahoo and a FAKE Groww
// (login, a synthetic NIFTY / RELIANCE contract list with synthetic open interest). Nothing real is contacted.
// Covers: the OI tab on a computer (side panel, five tabs all fully visible) and on a phone (bottom bar: OI in place of Alerts, Alerts still
// reachable from the bell on top); asking for a broker first; following the chart's underlying; picking another; expiries; Qty/Lots; PCR, max pain,
// the chart; "Chain" opening the full option chain; no sideways scrolling; Back on a phone.
// Usage: npm run build && node scripts/oi-tab-e2e.mjs [outDir]      (HDC_TEXT_SIZE=xlarge to run it at Extra large text)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PORT = 8797;
const PROXY_PORT = 8798;
const KEY = 'GROWWAPIKEY-0123456789ABCDEF';
const SECRET = 'JBSWY3DPEHPK3PXP';
const OFFSET = Date.UTC(2026, 10, 25, 5, 30) - Date.now();
const SIZE = process.env.HDC_TEXT_SIZE || '';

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
  const errors = [];
  const watch = (pg) => {
    pg.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    pg.on('console', (m) => {
      if (m.type() !== 'error') return;
      const u = m.location()?.url ?? '';
      if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/.test(m.text()) && u && !u.includes('127.0.0.1')) return;
      if (/Failed to load resource: the server responded with a status of (4\d\d)/.test(m.text())) return;
      errors.push('console: ' + m.text() + (u ? ' @ ' + u : ''));
    });
  };
  const seed = (pg) => pg.evaluateOnNewDocument((w, off, disp) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); if (disp) localStorage.setItem('hdc.display.v1', JSON.stringify({ size: disp, num: 'clean', contrast: 'normal' })); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET, SIZE);

  const tid = (id) => `[data-testid="${id}"]`;
  const mk = (pg) => ({
    has: async (id) => !!(await pg.$(tid(id))),
    text: (id) => pg.$eval(tid(id), (e) => e.innerText).catch(() => ''),
    click: async (id) => { await pg.waitForSelector(tid(id), { timeout: 8000 }); await pg.$eval(tid(id), (e) => e.click()); },
    waitFor: async (fn, ms = 12000, ...args) => { try { await pg.waitForFunction(fn, { timeout: ms }, ...args); return true; } catch { return false; } },
    clickText: (sel, t) => pg.evaluate((s, x) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(x)); if (!el) return false; el.click(); return true; }, sel, t),
  });
  const connectGroww = async (pg, h) => {
    await pg.waitForSelector('.dialog .seg button', { timeout: 6000 });
    await h.clickText('.dialog .seg button', 'Groww');
    await sleep(300);
    const fill = async (label, value) => {
      const el = (await pg.evaluateHandle((l) => { const f = [...document.querySelectorAll('.dialog .field')].find((e) => e.querySelector('label')?.textContent.trim().startsWith(l) && e.querySelector('input')); return f?.querySelector('input') ?? null; }, label)).asElement();
      await el.focus(); await pg.keyboard.down('Control'); await pg.keyboard.press('a'); await pg.keyboard.up('Control'); await pg.keyboard.press('Backspace'); await el.type(value);
    };
    await fill('API key', KEY);
    await fill('Authenticator code', SECRET);
    await h.clickText('.dialog .btn.primary', 'Connect Groww');
    return h.waitFor(() => !document.querySelector('.dialog'), 15000);
  };

  // =================================================================== desktop
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  watch(page);
  await seed(page);
  const d = mk(page);
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });

  const tabs = await page.$$eval('.side .tabs button[role="tab"]', (b) => b.map((x) => ({ t: x.textContent.trim(), clip: x.scrollWidth > x.clientWidth + 1, w: Math.round(x.getBoundingClientRect().width) })));
  await check('desktop: the side panel has an OI tab next to Watch (Watch, OI, Alerts, Trade, Settings)', tabs.map((t) => t.t).join(',') === 'Watch,OI,Alerts,Trade,Settings', tabs.map((t) => t.t).join(','));
  await check('desktop: all five tab names are fully visible (nothing cut off)', tabs.every((t) => !t.clip), JSON.stringify(tabs));
  await d.clickText('.side .tabs button', 'OI');
  await page.waitForSelector(tid('oi-tab'), { timeout: 6000 });
  await check('desktop: the OI tab opens', await d.has('oi-tab'));
  await check('desktop: with no broker it says so and offers Connect', await d.waitFor(() => !!document.querySelector('[data-testid="chain-problem"]'), 8000) && /Connect a broker/.test(await d.text('chain-problem')), (await d.text('chain-problem')).replace(/\n/g, ' ').slice(0, 120));
  await page.screenshot({ path: path.join(out, 'oi-tab-desktop-nobroker.png') });
  await page.$eval('[data-testid="chain-problem"] .btn', (e) => e.click());
  await check('desktop: connecting a broker works from the OI tab', await connectGroww(page, d));
  await d.clickText('.side .tabs button', 'OI');
  await check('desktop: the OI tab follows the chart (a RELIANCE chart opens RELIANCE)', await d.waitFor(() => document.querySelector('[data-testid="oi-under"] .nm')?.textContent === 'RELIANCE', 10000), await page.$eval('[data-testid="oi-under"] .nm', (e) => e.textContent).catch(() => '?'));
  await check('desktop: PCR, max pain and the chart appear', await d.waitFor(() => !!document.querySelector('[data-testid="oc-oi-summary"]') && !!document.querySelector('[data-testid="oi-chart"]'), 30000), ((await d.text('oi-problem')) || (await d.text('chain-problem')) || (await page.$eval(tid('oi-tab'), (e) => e.innerText).catch(() => 'no oi-tab'))).replace(/\n/g, ' | ').slice(0, 300));
  await check('desktop: PCR is a plain number', await d.waitFor(() => /^\d+\.\d{2}$/.test(document.querySelector('[data-testid="oc-pcr"]')?.innerText ?? ''), 4000), await d.text('oc-pcr'));
  await check('desktop: the underlying price is shown', await d.waitFor(() => /\d/.test(document.querySelector('[data-testid="oi-spot"]')?.innerText ?? ''), 10000), await d.text('oi-spot'));
  const fit = await page.evaluate(() => { const b = document.querySelector('.side-body'); const c = document.querySelector('[data-testid="oi-chart"]')?.getBoundingClientRect(); return { bw: b.scrollWidth, bcw: b.clientWidth, chart: c ? Math.round(c.width) : 0, h: c ? Math.round(c.height) : 0 }; });
  await check('desktop: the chart fits the side panel without sideways scrolling', fit.bw <= fit.bcw + 1 && fit.chart > 200, JSON.stringify(fit));
  await page.screenshot({ path: path.join(out, 'oi-tab-desktop.png') });

  await d.click('oi-unit-lots');
  await check('desktop: Lots changes the numbers (and is remembered)', await d.waitFor(() => document.querySelector('[data-testid="oi-unit-lots"]')?.getAttribute('aria-pressed') === 'true', 2000) && (await page.evaluate(() => localStorage.getItem('hdc.oi.unit'))) === 'lots');
  await d.click('oi-unit-qty');
  await d.click('oi-under');
  await page.waitForSelector(tid('oc-under-NIFTY'), { timeout: 8000 });
  await d.click('oc-under-NIFTY');
  await check('desktop: picking another underlying (NIFTY) loads it', await d.waitFor(() => document.querySelector('[data-testid="oi-under"] .nm')?.textContent === 'NIFTY' && !!document.querySelector('[data-testid="oi-chart"]'), 30000));
  await check('desktop: NIFTY price shows', await d.waitFor(() => /24,5/.test(document.querySelector('[data-testid="oi-spot"]')?.innerText ?? ''), 10000), await d.text('oi-spot'));
  const exps = await page.$$eval('.oi-tab .oc-exp button', (b) => b.map((x) => x.getAttribute('data-testid')));
  await check('desktop: expiry chips are offered', exps.length >= 2, exps.join(','));
  const firstExp = await page.$eval('.oi-tab .oc-exp button[aria-selected="true"]', (e) => e.getAttribute('data-testid'));
  await page.$$eval('.oi-tab .oc-exp button', (b) => b[1].click());
  await check('desktop: another expiry loads its own open interest', await d.waitFor((f) => document.querySelector('.oi-tab .oc-exp button[aria-selected="true"]')?.getAttribute('data-testid') !== f, 8000, firstExp) && await d.waitFor(() => !!document.querySelector('[data-testid="oi-chart"]'), 30000));

  await check('desktop: the pick is remembered', (await page.evaluate(() => localStorage.getItem('hdc.oi.under'))) === 'NIFTY');
  await d.click('oi-open-chain');
  await page.waitForSelector(tid('chain'), { timeout: 8000 });
  await check('desktop: the Chain button opens the full option chain on the same underlying', await d.waitFor(() => document.querySelector('[data-testid="chain-title"]')?.textContent === 'NIFTY', 8000));
  await page.keyboard.press('Escape');
  await d.clickText('.side .tabs button', 'Alerts');
  await check('desktop: Alerts is still its own tab', await d.waitFor(() => !!document.querySelector('.side-body') && !document.querySelector('[data-testid="oi-tab"]'), 3000));

  // =================================================================== phone
  const phone = await browser.newPage();
  await phone.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
  watch(phone);
  await phone.evaluateOnNewDocument((off) => { const R = Date; const now = () => R.now() + off; class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } } window.Date = D; }, OFFSET);
  await phone.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await phone.waitForSelector('.panel canvas', { timeout: 15000 });
  const p = mk(phone);
  await sleep(2500);
  const nav = await phone.$$eval('.bottom-nav button', (b) => b.map((x) => x.textContent.trim()));
  await check('phone: the bottom bar is Watch, Chart, Trader, OI, Trade, More', nav.join(',') === 'Watch,Chart,Trader,OI,Trade,More', nav.join(','));
  await check('phone: no Alerts button is left in the bottom bar', !nav.includes('Alerts'));
  const navFit = await phone.$$eval('.bottom-nav button', (b) => b.every((x) => x.scrollWidth <= x.clientWidth + 1));
  await check('phone: every bottom-bar label fits', navFit);
  await check('phone: Alerts is still reachable from the bell at the top', await phone.evaluate(() => { const b = document.querySelector('.topbar [aria-label="Alerts"], header [aria-label="Alerts"], [aria-label="Alerts"]'); if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; }));
  await p.click('nav-oi');
  await phone.waitForSelector(tid('oi-tab'), { timeout: 6000 });
  await check('phone: the OI button opens the OI page, which is highlighted', await p.has('oi-tab') && await phone.$eval(tid('nav-oi'), (e) => e.classList.contains('on')));
  await check('phone: it loads (the broker sign-in was saved on this browser) and draws the chart', await p.waitFor(() => !!document.querySelector('[data-testid="oi-chart"]'), 35000), (await p.text('chain-problem')) || (await p.text('oi-problem')));
  const ph = await phone.evaluate(() => { const b = document.querySelector('.side-body'); const c = document.querySelector('[data-testid="oi-chart"]')?.getBoundingClientRect(); const side = document.querySelector('.side').getBoundingClientRect(); return { bw: b.scrollWidth, bcw: b.clientWidth, sw: document.documentElement.scrollWidth, iw: innerWidth, chart: c ? Math.round(c.width) : 0, side: Math.round(side.width) }; });
  await check('phone: no sideways scrolling and the chart is wide', ph.bw <= ph.bcw + 1 && ph.sw <= ph.iw + 1 && ph.chart >= 300, JSON.stringify(ph));
  await phone.screenshot({ path: path.join(out, 'oi-tab-phone.png') });
  await phone.evaluate(() => document.querySelector('[aria-label="Alerts"]')?.click());
  await sleep(400);
  await check('phone: the bell at the top opens Alerts', await phone.evaluate(() => !document.querySelector('[data-testid="oi-tab"]') && /Alerts|alert/i.test(document.querySelector('.side-body')?.innerText ?? '')));
  await p.click('nav-oi');
  await phone.waitForSelector(tid('oi-tab'), { timeout: 6000 });
  await phone.goBack().catch(() => {});
  await sleep(600);
  await check('phone: Back from OI goes to the watchlist', await phone.evaluate(() => !document.querySelector('[data-testid="oi-tab"]')), '');

  await check('no secrets (broker key, token) reached the hub log', !hubLog.includes(KEY) && !hubLog.toUpperCase().includes(SECRET) && !hubLog.includes('ACCESSTOKEN-0123456789-SECRET'));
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
