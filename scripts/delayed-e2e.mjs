// Browser end-to-end test of the FREE DELAYED feed: the real UI in headless Chrome <-> the real hub <-> a FAKE Yahoo (synthetic prices)
// and a FAKE Groww. Covers: no-login prices labelled DELAYED (with the measured age), forex search/chart, the honest note on the Connect
// screen, a broker taking over Indian prices while forex stays on the free feed, and Disconnect falling back to the free feed.
// Both the hub and the page run on a shifted clock ("Wednesday 11:00 IST") so the markets are open whenever this is run.
// Usage: npm run build && node scripts/delayed-e2e.mjs [outDir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PORT = 8799;
const KEY = 'GROWWAPIKEY-0123456789ABCDEF';
const SECRET = 'JBSWY3DPEHPK3PXP';
const OFFSET = Date.UTC(2026, 10, 25, 5, 30) - Date.now(); // Wed 25 Nov 2026, 11:00 IST, then running forward in real time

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
  const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: ['NSE:RELIANCE'], magnet: 'off' };
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  const external = new Set(); // this sandbox's proxy refuses outside hosts (web fonts etc.): that is not an app error; anything from our own hub still counts
  page.on('requestfailed', (r) => { if (!r.url().startsWith(`http://127.0.0.1:${PORT}`) && !r.url().startsWith(`ws://127.0.0.1:${PORT}`)) external.add(r.url()); });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const u = m.location()?.url ?? '';
    if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/.test(m.text()) && u && !u.includes('127.0.0.1')) return;
    errors.push('console: ' + m.text() + (u ? ' @ ' + u : ''));
  });
  await page.evaluateOnNewDocument((w, off) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET);

  const session = async () => { for (let i = 0; ; i++) { try { return await page.evaluate(async () => (await fetch('/api/in/session', { credentials: 'same-origin' })).json()); } catch (e) { if (i >= 8) throw e; await sleep(300); } } };
  const badge = () => page.$eval('.panel .badge', (e) => ({ text: e.textContent.trim(), title: e.getAttribute('title') ?? '' })).catch(() => ({ text: '', title: '' }));
  const waitBadge = async (re, ms = 20000) => { const t0 = Date.now(); let b; for (;;) { b = await badge(); if (re.test(b.text)) return b; if (Date.now() - t0 > ms) return b; await sleep(300); } };
  const bars = async (min = 5, ms = 25000) => { let n = 0; for (let i = 0; i < ms / 500 && n < min; i++) { await sleep(500); n = await page.evaluate(() => window.__zt.bars()); } return n; };
  const wsSym = () => page.evaluate(() => JSON.parse(localStorage.getItem('zt.workspace.v1')).panels[0].symbolId);
  const dialogText = () => page.$eval('.dialog', (e) => e.innerText).catch(() => '');
  const clickText = (sel, text) => page.evaluate((s, t) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(t)); if (!el) return false; el.click(); return true; }, sel, text);
  const switchTo = async (query, rowText, expectId) => {
    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
    await page.waitForSelector('.search input', { timeout: 5000 });
    await page.type('.search input', query);
    await page.waitForFunction((t) => [...document.querySelectorAll('.row-item')].some((e) => e.innerText.includes(t)), { timeout: 10000 }, rowText);
    await page.evaluate((t) => { [...document.querySelectorAll('.row-item')].find((e) => e.innerText.includes(t)).click(); }, rowText);
    await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 5000 });
    for (let i = 0; i < 20 && (await wsSym()) !== expectId; i++) await sleep(200);
    return wsSym();
  };
  const fieldInput = async (label) => (await page.evaluateHandle((l) => { const f = [...document.querySelectorAll('.dialog .field')].find((e) => e.querySelector('label')?.textContent.trim().startsWith(l) && e.querySelector('input')); return f?.querySelector('input') ?? null; }, label)).asElement();
  const fill = async (label, value) => { const el = await fieldInput(label); if (!el) throw new Error('no field ' + label); await el.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await el.type(value); };

  // ---- 1. first visit, no broker: prices, labelled DELAYED, no lock
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  const s0 = await session();
  check('the hub offers the free delayed feed and says it is unofficial', s0.feed === 'ready' && s0.source === 'public' && s0.public?.unofficial === true && s0.live === 'login_required', JSON.stringify({ feed: s0.feed, source: s0.source, live: s0.live }));
  check('no locked screen: an Indian chart loads with no login', (await bars()) >= 5);
  check('no "Connect a broker" lock overlay on the chart', !(await page.$('.overlay-msg')));
  const b1 = await waitBadge(/DELAYED/);
  check('the badge says DELAYED — never LIVE', b1.text === 'DELAYED', b1.text);
  check('its tooltip names the source, the measured delay and that it is not live', /Yahoo Finance \(unofficial\)/.test(b1.title) && /1[4-9] min behind/.test(b1.title) && /not live/.test(b1.title) && /connect a broker for live prices/.test(b1.title), b1.title);
  await page.screenshot({ path: path.join(out, 'delayed-reliance.png') });
  // the badge is the user's only sign that prices are delayed: it must be fully visible at every width (it was once pushed out of the header)
  const badgeVisible = () => page.evaluate(() => {
    const b = document.querySelector('.panel .badge')?.getBoundingClientRect();
    const h = document.querySelector('.panel .panel-head')?.getBoundingClientRect();
    if (!b || !h) return { ok: false, why: 'missing' };
    const inside = b.width > 20 && b.left >= h.left - 0.5 && b.right <= h.right + 0.5 && b.top >= h.top - 0.5 && b.bottom <= h.bottom + 0.5;
    const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); // a covered badge still has a box: make sure nothing sits on top of it
    const onTop = !!top && (top.closest('.badge') !== null);
    return { ok: inside && onTop, why: `badge ${Math.round(b.left)}–${Math.round(b.right)} in header ${Math.round(h.left)}–${Math.round(h.right)}, on top: ${onTop}` };
  });
  for (const [w, h] of [[1280, 900], [1024, 768], [800, 700], [390, 800]]) {
    await page.setViewport({ width: w, height: h });
    await sleep(350);
    if (w <= 820) await clickText('.bottom-nav button', 'Chart'); // phone layout: the chart is one tab of the bottom bar
    await sleep(350);
    const v = await badgeVisible();
    check(`the DELAYED badge is fully visible at ${w}px wide`, v.ok, v.why);
    if (w === 390) await page.screenshot({ path: path.join(out, 'delayed-phone.png') });
  }
  await page.setViewport({ width: 1280, height: 900 });
  await sleep(300);

  // ---- 2. the Connect screen is honest about it
  await page.evaluate(() => document.querySelector('.panel .badge')?.closest('button')?.click());
  await page.waitForSelector('.dialog .seg button', { timeout: 6000 });
  const dt = await dialogText();
  check('Connect screen says the prices are free, delayed, unofficial and not live', /free, delayed prices/.test(dt) && /unofficial/.test(dt) && /not live/.test(dt), dt.replace(/\n+/g, ' / ').slice(0, 160));
  await page.screenshot({ path: path.join(out, 'delayed-connect.png') });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 4000 }).catch(() => {});

  // ---- 3. forex: found by search, chart loads, own status
  check('searching for forex finds EUR/USD', (await switchTo('eurusd', 'EURUSD', 'FX:EURUSD')) === 'FX:EURUSD');
  check('the forex chart loads', (await bars()) >= 5);
  const b2 = await waitBadge(/DELAYED/);
  check('forex badge is DELAYED with an age in seconds and the same honest source', b2.text === 'DELAYED' && /Yahoo Finance \(unofficial\) · prices about \d+ s behind/.test(b2.title), b2.title);
  await page.screenshot({ path: path.join(out, 'delayed-eurusd.png') });
  const tabs = await page.evaluate(async () => { document.querySelector('.panel .badge'); return null; });
  void tabs;

  // ---- 4. a broker takes over Indian prices; forex stays on the free feed
  check('back to RELIANCE', (await switchTo('reliance', 'NSE', 'NSE:RELIANCE')) === 'NSE:RELIANCE');
  await page.evaluate(() => document.querySelector('.panel .badge')?.closest('button')?.click());
  await page.waitForSelector('.dialog .seg button', { timeout: 6000 });
  await clickText('.dialog .seg button', 'Groww');
  await sleep(300);
  await fill('API key', KEY);
  await fill('Authenticator code', SECRET);
  await clickText('.dialog .btn.primary', 'Connect Groww');
  await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 12000 }).then(() => check('connecting a broker closes the screen', true)).catch(async () => check('connecting a broker closes the screen', false, (await dialogText()).slice(-200)));
  const s1 = await session();
  check('the session is now the broker\'s, and the free feed is still on offer for forex', s1.connected?.broker === 'groww' && s1.source === undefined && s1.public?.id === 'yahoo', JSON.stringify({ c: s1.connected?.broker, source: s1.source }));
  const b3 = await waitBadge(/LIVE/, 25000);
  check('Indian prices are now the broker\'s (LIVE, near-live polled), not the free feed\'s', b3.text === 'LIVE' && /Groww/.test(b3.title) && !/Yahoo/.test(b3.title), b3.text + ' | ' + b3.title);
  await page.screenshot({ path: path.join(out, 'delayed-broker-live.png') });
  check('forex still works while the broker is connected', (await switchTo('eurusd', 'EURUSD', 'FX:EURUSD')) === 'FX:EURUSD');
  check('…and its chart loads', (await bars()) >= 5);
  const b4 = await waitBadge(/DELAYED/);
  check('…and is still marked DELAYED by the free feed', b4.text === 'DELAYED' && /Yahoo Finance/.test(b4.title), b4.text + ' | ' + b4.title);

  // ---- 5. disconnect → Indian prices fall back to the free feed
  await switchTo('reliance', 'NSE', 'NSE:RELIANCE');
  await page.evaluate(() => document.querySelector('.panel .badge')?.closest('button')?.click());
  await page.waitForSelector('.dialog .seg button', { timeout: 6000 });
  const dt2 = await dialogText();
  check('Connect screen explains forex, US and world markets stay on the free feed while connected', /Forex, US and world markets always come from the free delayed feed/.test(dt2), dt2.replace(/\n+/g, ' / ').slice(0, 120));
  await clickText('.dialog .btn', 'Disconnect');
  await page.waitForFunction(() => !/Connected:/.test(document.querySelector('.dialog')?.innerText ?? ''), { timeout: 8000 }).catch(() => {});
  await page.keyboard.press('Escape');
  const s2 = await session();
  check('after Disconnect the hub is back on the free delayed feed', s2.source === 'public' && !s2.connected, JSON.stringify({ source: s2.source }));
  const b5 = await waitBadge(/DELAYED/, 25000);
  check('the Indian chart is DELAYED again', b5.text === 'DELAYED' && /Yahoo Finance/.test(b5.title), b5.text);

  check('no secrets reached the hub log', !hubLog.includes(KEY) && !hubLog.toUpperCase().includes(SECRET));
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
