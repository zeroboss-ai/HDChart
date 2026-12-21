// Browser test of moving the PRICE range on the chart: a vertical drag in the chart (finger or mouse) moves it, the price axis still stretches it, the
// "Auto" button / a double tap on the axis fit it to the bars again. Real hub, fake data (nothing real is contacted).
// Usage: npm run build && node scripts/chart-pan-e2e.mjs [outDir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PORT = 8821;
const PROXY_PORT = 8822;
const KEY = 'GROWWAPIKEY-0123456789ABCDEF';
const SECRET = 'JBSWY3DPEHPK3PXP';
const OFFSET = Date.UTC(2026, 10, 25, 5, 30) - Date.now();
const SIZE = process.env.HDC_TEXT_SIZE || '';

const hub = spawn('npx', ['tsx', 'server/mock/runPersonal.ts'], {
  env: { ...process.env, PORT: String(PORT), MOCK_PROXY_PORT: String(PROXY_PORT), DIST_DIR: process.env.DIST || 'dist', MOCK_POLL_MS: '300', MOCK_RELAXED: '1', MOCK_DELAYED: '1', MOCK_TRADE: '1', FAKE_NOW_OFFSET_MS: String(OFFSET), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${path.resolve('scripts/shift-clock.cjs')}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let hubLog = '';
hub.stdout.on('data', (d) => (hubLog += d));
hub.stderr.on('data', (d) => (hubLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
let browser;
try {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/in/session`); if ((await r.json()).personalLogin) break; } catch {}
    await sleep(250);
  }
  const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: ['NSE:RELIANCE'], magnet: 'off' };
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument((w, off) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET);
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await sleep(1500);
  const labels = await page.$$eval('.bottom-nav button', (b) => b.map((x) => x.textContent.trim()));
  console.log('nav', labels.join(','));
  await page.tap(`.bottom-nav button:nth-child(${labels.indexOf('Chart') + 1})`);
  await page.waitForSelector('.panel canvas', { timeout: 15000 });
  await sleep(2500);
  const cdp = await page.createCDPSession();
  const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const drag = async (x0, y0, x1, y1, steps = 12) => {
    await touch('touchStart', x0, y0);
    for (let i = 1; i <= steps; i++) { await touch('touchMove', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps); await sleep(16); }
    await touch('touchEnd');
    await sleep(600);
  };
  const probe = () => page.evaluate(() => ({ y2000: window.__zt.priceY(2000), y3000: window.__zt.priceY(3000), range: window.__zt.range() }));
  const tapAt = async (x, y) => { await touch('touchStart', x, y); await sleep(40); await touch('touchEnd'); };
  const pane = await page.$eval('.panel canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const cx = 120, cy = pane.y + pane.h * 0.5;
  const axisX = 390 - 28;
  const hasAuto = () => page.$('[data-testid="auto-scale"]').then((e) => !!e);
  const near = (v, want, tol) => Math.abs(v - want) <= tol;
  const dy = (a, b) => b.y2000 - a.y2000;
  const y0 = await probe();

  // ---- a horizontal drag moves time only: price stays fitted, no Auto button
  await drag(cx, cy, cx + 120, cy);
  let b = await probe();
  check('phone: a sideways drag moves the time axis', b.range.from !== y0.range.from);
  check('phone: …and leaves the price scale fitted (no vertical move, no Auto button)', near(dy(y0, b), 0, 1) && !(await hasAuto()), `dy ${dy(y0, b)}`);

  // ---- the reported problem: a vertical drag in the chart moves the price range
  let a = b;
  await drag(cx, cy, cx, cy - 100);
  b = await probe();
  check('phone: dragging UP in the chart moves the picture up (lower prices come into view)', near(dy(a, b), -100, 12), `moved ${dy(a, b).toFixed(1)}px for a 100px drag`);
  check('phone: the time axis did not move during a vertical drag', b.range.from === a.range.from && b.range.to === a.range.to);
  check('phone: an "Auto" button appears (the price scale is no longer fitting the bars)', await hasAuto());
  await page.screenshot({ path: path.join(out, 'phone-chart-pan-auto.png') });
  a = b;
  await drag(cx, cy, cx, cy + 160);
  b = await probe();
  check('phone: dragging DOWN moves it back down (and further)', dy(a, b) > 100, `moved ${dy(a, b).toFixed(1)}px for a 160px drag`);
  const autoBox = await page.$eval('[data-testid="auto-scale"]', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; });
  check('phone: the Auto button is a proper touch target inside the screen', autoBox.h >= 36 && autoBox.w >= 56 && autoBox.r <= 392 && autoBox.b <= 800, JSON.stringify(autoBox));
  await page.tap('[data-testid="auto-scale"]');
  await sleep(500);
  b = await probe();
  check('phone: tapping Auto fits the price scale to the bars again (back where it started) and hides itself', near(b.y2000, y0.y2000, 2) && !(await hasAuto()), `y2000 ${y0.y2000.toFixed(1)} -> ${b.y2000.toFixed(1)}`);

  // ---- the price axis still stretches / squeezes (as TradingView), and that also offers Auto
  a = b;
  await drag(axisX, cy, axisX, cy - 100);
  b = await probe();
  check('phone: dragging the price axis stretches the scale (two prices move apart by different amounts)', !near(b.y3000 - a.y3000, b.y2000 - a.y2000, 5) && (await hasAuto()), `y2000 ${dy(a, b).toFixed(1)}, y3000 ${(b.y3000 - a.y3000).toFixed(1)}`);
  await tapAt(axisX, cy); await sleep(90); await tapAt(axisX, cy); await sleep(700);
  b = await probe();
  check('phone: a double tap on the price axis resets it and hides Auto', near(b.y2000, y0.y2000, 2) && !(await hasAuto()), `y2000 ${b.y2000.toFixed(1)}`);

  // ---- mostly-sideways drags with a little wobble do not touch the price
  a = b;
  await drag(cx, cy, cx - 150, cy + 12);
  b = await probe();
  check('phone: a sideways drag with a small wobble still only moves time', near(dy(a, b), 0, 1) && !(await hasAuto()), `dy ${dy(a, b)}`);

  // ---- a mouse on a computer pans too
  const desk = await browser.newPage();
  await desk.setViewport({ width: 1280, height: 800 });
  await desk.evaluateOnNewDocument((w, off) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET);
  await desk.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await desk.waitForSelector('.panel canvas', { timeout: 15000 });
  await sleep(2500);
  const dp = await desk.$eval('.panel canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const dprobe = () => desk.evaluate(() => ({ y2000: window.__zt.priceY(2000), auto: !document.querySelector('[data-testid="auto-scale"]') }));
  const m0 = await dprobe();
  await desk.mouse.move(dp.x + 300, dp.y + dp.h / 2);
  await desk.mouse.down();
  await desk.mouse.move(dp.x + 300, dp.y + dp.h / 2 - 50, { steps: 6 });
  await desk.mouse.move(dp.x + 300, dp.y + dp.h / 2 - 100, { steps: 6 });
  await desk.mouse.up();
  await sleep(500);
  const m1 = await dprobe();
  check('desktop: dragging up with the mouse moves the price range too', near(m1.y2000 - m0.y2000, -100, 12) && m0.auto && !m1.auto, `moved ${(m1.y2000 - m0.y2000).toFixed(1)}px`);
  await desk.click('[data-testid="auto-scale"]');
  await sleep(500);
  const m2 = await dprobe();
  check('desktop: Auto brings it back', near(m2.y2000, m0.y2000, 2) && m2.auto);
  // a right-button drag, a click and a plain wheel do nothing to the price
  await desk.mouse.click(dp.x + 300, dp.y + dp.h / 2);
  await sleep(300);
  check('desktop: a plain click does not turn auto-scale off', (await dprobe()).auto);
  await desk.close();
  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
  process.exitCode = results.every(Boolean) ? 0 : 1;
} finally {
  await browser?.close().catch(() => {});
  try { process.kill(-hub.pid, 'SIGTERM'); } catch {}
}
