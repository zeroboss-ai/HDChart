// How long does an Indian chart take to appear, and how smoothly does it run? Real UI in headless Chrome <-> real hub <-> FAKE Yahoo that answers
// with a realistic delay (MOCK_LATENCY_MS, default 400 ms — a typical round trip from a free cloud host to Yahoo). Synthetic prices.
// The numbers are for COMPARING before/after a change, on this machine; the real Yahoo has never been reached from here, so they are not
// a promise about the real feed.
// Usage: npm run build && node scripts/perf-india.mjs [latencyMs]
import { spawn } from 'node:child_process';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = 8797;
const LATENCY = Number(process.argv[2] ?? 400);
const OFFSET = Date.UTC(2026, 10, 25, 5, 30) - Date.now(); // Wed 25 Nov 2026, 11:00 IST, then running forward in real time

const hub = spawn('npx', ['tsx', 'server/mock/runPersonal.ts'], {
  env: { ...process.env, PORT: String(PORT), DIST_DIR: 'dist', MOCK_POLL_MS: '300', MOCK_RELAXED: '1', MOCK_DELAYED: '1', MOCK_LATENCY_MS: String(LATENCY), MOCK_LOG_YAHOO: '1', FAKE_NOW_OFFSET_MS: String(OFFSET), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${path.resolve('scripts/shift-clock.cjs')}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let hubLog = '';
hub.stdout.on('data', (d) => (hubLog += d));
hub.stderr.on('data', (d) => (hubLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const yahooLines = () => hubLog.split('\n').filter((l) => /YAHOO \+/.test(l));
const candleCalls = () => yahooLines().filter((l) => !/ 1d 1d$/.test(l.trim()) && !/ (1d) 1d\b/.test(l)).length;

let browser;
const rows = [];
const smoothRows = [];
const wlRows = [];
try {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/in/session`); if ((await r.json()).personalLogin) break; } catch {}
    await sleep(250);
    if (i === 79) throw new Error('hub did not become ready\n' + hubLog);
  }
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });

  const workspace = (symbolId, interval) => ({ v: 1, layout: '1', panels: [{ id: 'a', symbolId, interval, chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: [symbolId], magnet: 'off' });

  /** open the app fresh on `symbolId` / `interval` and time how long until the chart has candles; `warm` keeps the hub's caches (a second visit) */
  const measure = async (label, symbolId, interval) => {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument((w, off) => {
      const R = Date; const now = () => R.now() + off;
      class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
      window.Date = D;
      localStorage.clear();
      localStorage.setItem('zt.workspace.v1', JSON.stringify(w));
      window.__longTasks = [];
      try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longTasks.push(Math.round(e.duration)); }).observe({ entryTypes: ['longtask'] }); } catch {}
    }, workspace(symbolId, interval), OFFSET);
    const calls0 = yahooLines().length;
    const t0 = Date.now();
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
    const tLoad = Date.now() - t0;
    let tBars = -1;
    let tFull = -1;
    let n = 0;
    let range0 = null; // the visible time range at the first paint
    for (let i = 0; i < 1000; i++) {
      n = await page.evaluate(() => (window.__zt ? window.__zt.bars() : 0)).catch(() => 0);
      if (n >= 20 && tBars < 0) tBars = Date.now() - t0;
      if (n >= 20 && n < 1000) { const r = await page.evaluate(() => window.__zt.range()).catch(() => null); if (r) range0 = r; } // the picture as it stood just before the older bars came in
      if (n >= 1400 || (tBars >= 0 && n >= 1000 && i > 0 && Date.now() - t0 > tBars + 4000)) { tFull = Date.now() - t0; break; }
      await sleep(20);
    }
    await sleep(300);
    const range1 = await page.evaluate(() => window.__zt.range()).catch(() => null);
    n = await page.evaluate(() => window.__zt.bars());
    const spinner = await page.evaluate(() => !!document.querySelector('.panel .spinner'));
    const api = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/in/')).map((e) => ({ p: e.name.replace(/^.*\/api\/in\//, '').replace(/&from=\d+&to=\d+/, ''), start: Math.round(e.startTime), end: Math.round(e.responseEnd) })));
    const yl = yahooLines().slice(calls0).filter((l) => !/ 1d 1d$/.test(l));
    const long = await page.evaluate(() => window.__longTasks.slice());
    // is the picture where the user left it after the older bars were added behind it? (the visible TIME range must not move)
    if (process.env.PERF_VERBOSE) console.log(label, 'range at first paint', JSON.stringify(range0), 'after top-up', JSON.stringify(range1));
    const stable = range0 && range1 ? Math.abs(range0.from - range1.from) <= 1 && Math.abs(range0.to - range1.to) <= 1 : null;
    rows.push({ label, bars: n, tBars, tFull, tLoad, spinner, yahoo: yl.length, longTasks: long.length, longMax: Math.max(0, ...long), api, stable });
    await page.close();
  };

  /** drag-pan and wheel-zoom the chart for a few seconds with every animation frame timed; reports the frame gaps */
  const smooth = async (label, symbolId, interval) => {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument((w, off) => {
      const R = Date; const now = () => R.now() + off;
      class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
      window.Date = D;
      localStorage.clear();
      localStorage.setItem('zt.workspace.v1', JSON.stringify(w));
    }, workspace(symbolId, interval), OFFSET);
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
    for (let i = 0; i < 300 && (await page.evaluate(() => (window.__zt ? window.__zt.bars() : 0)).catch(() => 0)) < 1000; i++) await sleep(50);
    await sleep(800);
    const box = await page.$eval('.panel-body', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    await page.evaluate(() => {
      window.__gaps = [];
      window.__on = true;
      let last = performance.now();
      const tick = (t) => { window.__gaps.push(t - last); last = t; if (window.__on) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const cx = box.x + box.w * 0.5;
    const cy = box.y + box.h * 0.4;
    await page.mouse.move(cx, cy);
    for (let rep = 0; rep < 3; rep++) {
      await page.mouse.down();
      for (let i = 0; i <= 30; i++) { await page.mouse.move(cx + (rep % 2 ? -1 : 1) * i * 12, cy); await sleep(16); }
      await page.mouse.up();
    }
    for (let i = 0; i < 12; i++) { await page.mouse.wheel({ deltaY: i < 6 ? -240 : 240 }); await sleep(40); }
    await sleep(300);
    const gaps = await page.evaluate(() => { window.__on = false; return window.__gaps.slice(2); });
    await page.close();
    gaps.sort((a, b) => a - b);
    const q = (p) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] ?? 0;
    smoothRows.push({ label, frames: gaps.length, p50: q(0.5), p95: q(0.95), max: gaps[gaps.length - 1] ?? 0, slow: gaps.filter((g) => g > 50).length });
  };

  /** open the app with a watchlist of Indian symbols and time how long until EVERY row shows a price */
  const watchlistLoad = async (label, ids) => {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument((w, off) => {
      const R = Date; const now = () => R.now() + off;
      class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
      window.Date = D;
      localStorage.clear();
      localStorage.setItem('zt.workspace.v1', JSON.stringify(w));
    }, { ...workspace(ids[0], '5m'), watchlist: ids }, OFFSET);
    const t0 = Date.now();
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
    const times = [];
    for (let i = 0; i < 600; i++) {
      const px = await page.$$eval('.wl-row .px', (e) => e.map((x) => x.textContent?.trim() ?? ''));
      const have = px.filter((x) => x && x !== '—').length;
      while (times.length < have) times.push(Date.now() - t0);
      if (px.length >= ids.length && have >= ids.length) break;
      await sleep(25);
    }
    await page.close();
    wlRows.push({ label, n: ids.length, times });
  };

  const cases = [
    ['RELIANCE 5m', 'NSE:RELIANCE', '5m'],
    ['RELIANCE 15m', 'NSE:RELIANCE', '15m'],
    ['RELIANCE 1h', 'NSE:RELIANCE', '1h'],
    ['RELIANCE 4h', 'NSE:RELIANCE', '4h'],
    ['RELIANCE 1d', 'NSE:RELIANCE', '1d'],
    ['NIFTY 5m', 'NSE:NIFTY', '5m'],
    ['NIFTY 1m', 'NSE:NIFTY', '1m'],
  ];
  const only = process.env.PERF_ONLY;
  if (!only) {
    for (const [label, sym, iv] of cases) await measure(`${label} (cold)`, sym, iv);
    for (const [label, sym, iv] of cases.slice(0, 3)) await measure(`${label} (2nd visit)`, sym, iv);
  }

  await watchlistLoad('watchlist of 6 (cold)', ['NSE:RELIANCE', 'NSE:TCS', 'NSE:NIFTY', 'NSE:BANKNIFTY', 'BSE:SENSEX', 'NSE:NIFTYSMLCAP']);
  if (!only) {
    await smooth('RELIANCE 5m, 1500 bars', 'NSE:RELIANCE', '5m');
    await smooth('NIFTY 1m, 1500 bars', 'NSE:NIFTY', '1m');
  }
  if (process.env.PERF_VERBOSE) console.log(yahooLines().join('\n'));

  console.log(`\nfake Yahoo latency ≈ ${LATENCY} ms per request\n`);
  console.log('case'.padEnd(28) + 'first candles'.padStart(15) + 'all 1500'.padStart(11) + 'yahoo calls'.padStart(13) + '  long tasks'.padEnd(22) + 'bars'.padStart(6) + '  view kept');
  for (const r of rows) console.log(r.label.padEnd(28) + (r.tBars < 0 ? 'NEVER' : `${r.tBars} ms`).padStart(15) + (r.tFull < 0 ? '-' : `${r.tFull} ms`).padStart(11) + String(r.yahoo).padStart(13) + `  ${r.longTasks}× max ${r.longMax}ms`.padEnd(22) + String(r.bars).padStart(6) + '  ' + (r.stable === null ? '?' : r.stable ? 'yes' : 'NO'));
  for (const w of wlRows) console.log(`\n${w.label}: price shown in ${w.times.length}/${w.n} rows — first ${w.times[0] ?? '-'} ms, last ${w.times[w.times.length - 1] ?? 'NEVER'} ms  [${w.times.join(', ')}]`);
  console.log('\nsmoothness while dragging and zooming (headless Chrome without a GPU, so slower than a real browser):');
  for (const r of smoothRows) console.log(`  ${r.label.padEnd(26)} ${r.frames} frames · median ${r.p50.toFixed(1)} ms · 95th ${r.p95.toFixed(1)} ms · worst ${r.max.toFixed(0)} ms · ${r.slow} frames over 50 ms`);
  if (process.env.PERF_VERBOSE) for (const r of rows) console.log('\n' + r.label + '\n' + r.api.map((a) => `  ${String(a.start).padStart(5)}–${String(a.end).padStart(5)}  ${a.p}`).join('\n'));
} finally {
  await browser?.close().catch(() => {});
  try { process.kill(-hub.pid); } catch {}
}
