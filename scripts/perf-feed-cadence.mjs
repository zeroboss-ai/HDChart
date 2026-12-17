// How often does a price REALLY reach the browser, end to end, with the hub's production timings? Real UI in headless Chrome <-> real hub <->
// a FAKE Yahoo (the free delayed feed) and a FAKE Groww (polled prices). Counts the 'tick' messages the page receives on its WebSocket.
//
// Honest limits: the fakes answer instantly and always move the price, so these are the hub's OWN cadence (its polling gaps), the best case.
// A real Yahoo / Groww adds its network time and, when the price did not move, may produce no tick at all. The streaming brokers (Angel One,
// Upstox, Kotak Neo) and Binance are not tested here: their rate is whatever the broker's own socket sends, passed through unchanged
// (the hub does not coalesce ticks). Nothing real is contacted.
// Usage: npm run build && node scripts/perf-feed-cadence.mjs [seconds=60]
import { spawn } from 'node:child_process';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = 8798;
const SECONDS = Number(process.argv[2] ?? 60);
const KEY = 'GROWWAPIKEY-0123456789ABCDEF';
const SECRET = 'JBSWY3DPEHPK3PXP';
const OFFSET = Date.UTC(2026, 10, 25, 5, 30) - Date.now(); // Wed 25 Nov 2026, 11:00 IST: the market is open

const hub = spawn('npx', ['tsx', 'server/mock/runPersonal.ts'], {
  // MOCK_POLL_MS=1500 is the hub's real default for polled brokers; the free delayed feed keeps its real default (15 s) because DELAYED_POLL_MS is not set
  env: { ...process.env, PORT: String(PORT), DIST_DIR: 'dist', MOCK_POLL_MS: '1500', MOCK_RELAXED: '1', MOCK_DELAYED: '1', FAKE_NOW_OFFSET_MS: String(OFFSET), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${path.resolve('scripts/shift-clock.cjs')}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let hubLog = '';
hub.stdout.on('data', (d) => (hubLog += d));
hub.stderr.on('data', (d) => (hubLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (ts) => {
  const gaps = ts.slice(1).map((t, i) => t - ts[i]).sort((a, b) => a - b);
  const q = (p) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] ?? 0;
  return { n: ts.length, first: ts[0] ?? -1, min: gaps[0] ?? 0, median: q(0.5), max: gaps[gaps.length - 1] ?? 0 };
};

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/in/session`); if ((await r.json()).personalLogin) break; } catch {}
    await sleep(250);
    if (i === 79) throw new Error('hub did not become ready\n' + hubLog);
  }
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: ['NSE:RELIANCE'], magnet: 'off' };
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument((w, off) => {
    const R = Date; const now = () => R.now() + off;
    class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
    window.Date = D;
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  }, workspace, OFFSET);
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  let t0 = 0;
  const ticks = []; // ms since t0 of each RELIANCE tick frame
  cdp.on('Network.webSocketFrameReceived', (e) => {
    const p = e.response?.payloadData;
    if (typeof p !== 'string' || !p.includes('"tick"') || !p.includes('RELIANCE')) return;
    ticks.push(Date.now() - t0);
  });

  // ---- 1. the free delayed feed (no login)
  t0 = Date.now();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 20000 });
  await sleep(SECONDS * 1000);
  const delayed = stats(ticks.slice());
  console.log(`free delayed feed (Yahoo, hub default poll 15 s): ${delayed.n} ticks in ${SECONDS} s · first after ${delayed.first} ms · gap min ${delayed.min} / median ${delayed.median} / max ${delayed.max} ms`);

  // ---- 2. a broker whose prices are polled (fake Groww, hub default 1.5 s): connect from the option chain's "Connect a broker" button, then count
  await page.$eval('[data-testid="open-chain"]', (e) => e.click());
  await page.waitForSelector('[data-testid="chain-problem"] .btn', { timeout: 10000 });
  await page.$eval('[data-testid="chain-problem"] .btn', (e) => e.click());
  await page.waitForSelector('.dialog .seg button', { timeout: 8000 });
  await page.evaluate(() => [...document.querySelectorAll('.dialog .seg button')].find((e) => e.textContent.trim().includes('Groww'))?.click());
  await sleep(300);
  const fill = async (label, value) => {
    const el = (await page.evaluateHandle((l) => { const f = [...document.querySelectorAll('.dialog .field')].find((e) => e.querySelector('label')?.textContent.trim().startsWith(l) && e.querySelector('input')); return f?.querySelector('input') ?? null; }, label)).asElement();
    await el.focus(); await el.type(value);
  };
  await fill('API key', KEY);
  await fill('Authenticator code', SECRET);
  await page.evaluate(() => [...document.querySelectorAll('.dialog .btn.primary')].find((e) => e.textContent.includes('Connect Groww'))?.click());
  await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 20000 });
  await sleep(5000); // the symbol re-subscribes on the broker feed
  const secs = Math.min(SECONDS, 40);
  ticks.length = 0;
  t0 = Date.now();
  await sleep(secs * 1000);
  const polled = stats(ticks.slice());
  console.log(`polled broker (fake Groww, hub default poll 1.5 s): ${polled.n} ticks in ${secs} s · gap min ${polled.min} / median ${polled.median} / max ${polled.max} ms  (≈ ${(polled.n / secs).toFixed(2)} per second)`);

  // ---- 3. the option chain (live prices around the money + open interest) and the OI chart: are frames still smooth while they update?
  await page.$eval('[data-testid="open-chain"]', (e) => e.click());
  await page.waitForSelector('[data-testid="oc-under-NIFTY"]', { timeout: 15000 });
  await page.$eval('[data-testid="oc-under-NIFTY"]', (e) => e.click());
  await page.waitForSelector('.oc-row[data-strike]', { timeout: 15000 });
  await sleep(6000); // prices around the money and the first open-interest snapshot arrive
  const frames = async (label, ms) => {
    await page.evaluate(() => { window.__g = []; window.__on = true; let last = performance.now(); const t = (n) => { window.__g.push(n - last); last = n; if (window.__on) requestAnimationFrame(t); }; requestAnimationFrame(t); });
    const sc = await page.$('[data-testid="chain-table"]');
    const box = sc ? await sc.boundingBox() : null;
    const end = Date.now() + ms;
    while (Date.now() < end) { // scroll the table up and down like a user would
      if (box) { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel({ deltaY: 120 }); }
      await sleep(80);
      if (box) await page.mouse.wheel({ deltaY: -120 });
      await sleep(80);
    }
    const g = await page.evaluate(() => { window.__on = false; return window.__g.slice(1); });
    g.sort((a, b) => a - b);
    const q = (p) => g[Math.min(g.length - 1, Math.floor(g.length * p))] ?? 0;
    console.log(`${label}: ${(g.length / (ms / 1000)).toFixed(0)} fps · median ${q(0.5).toFixed(1)} ms · 95th ${q(0.95).toFixed(1)} ms · worst ${(g[g.length - 1] ?? 0).toFixed(0)} ms · ${g.filter((x) => x > 33.5).length} frames over 33 ms`);
  };
  await frames('option chain table (scrolling, prices + OI updating)', 8000);
  await page.$eval('[data-testid="oc-view-oi"]', (e) => e.click());
  await sleep(1500);
  await frames('OI chart (updating)', 8000);
} finally {
  await browser?.close().catch(() => {});
  try { process.kill(-hub.pid); } catch {}
}
