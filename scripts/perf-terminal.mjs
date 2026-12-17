// How smooth is the whole terminal? Real built UI in headless Chrome on the SIMULATED feed (no hub, no network), every animation frame timed.
//
// What it reports per case:
//   fps          frames painted per second while the case runs (the page asks for a frame every ~16.7 ms on a 60 Hz screen)
//   median/95th  gap between two frames (16.7 ms = a perfect 60 fps)
//   >33 / >50    frames that took longer than 2 / 3 refresh intervals (a visible hitch)
//   busy         share of the time the main thread was working (CDP TaskDuration) — the number that carries over to other machines
//   long tasks   main-thread jobs over 50 ms
//
// Honest limits: this container has 2 CPUs and NO GPU (software rendering), so it is a pessimistic machine for drawing; the "phone" cases slow
// the CPU down 4× to stand in for a mid-range phone, which is an estimate, not a phone. Prices are synthetic. The rates of the REAL feeds are
// not tested here (they are read from the code and listed in the report).
//
// Usage: npm run build && node scripts/perf-terminal.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve('dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404);
    return res.end('nf');
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(4179, r));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INDS = [
  { uid: 'i1', defId: 'ema', inputs: { length: 21 }, visible: true },
  { uid: 'i2', defId: 'bbands', inputs: {}, visible: true },
  { uid: 'i3', defId: 'rsi', inputs: {}, visible: true },
  { uid: 'i4', defId: 'macd', inputs: {}, visible: true },
];
const SYMS = ['SIM:DEMO', 'SIM:VOLATILE', 'SIM:INDEX'];
const panel = (i, extra = {}) => ({ id: 'p' + i, symbolId: SYMS[i % 3], interval: '1m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1, ...extra });
const ws = (layout, n, extra = {}, pextra = {}) => ({
  v: 1, layout, panels: Array.from({ length: n }, (_, i) => panel(i, pextra)), active: 'p0',
  sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata',
  watchlist: SYMS, magnet: 'off', ...extra,
});

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const results = [];
const errors = [];

/**
 * @param name     label
 * @param workspace  saved layout to open
 * @param o.viewport {width,height}
 * @param o.cpu      CPU slowdown factor (1 = this machine, 4 = "mid-range phone" estimate)
 * @param o.tickBoost  make the simulated feed tick this many times faster (stress: real feeds can burst)
 * @param o.action  'none' | 'drag' — what the "user" does during the measurement window
 * @param o.seconds  length of the measurement window
 */
async function run(name, workspace, o = {}) {
  if (process.env.PERF_ONLY && !new RegExp(process.env.PERF_ONLY, 'i').test(name)) return;
  const page = await browser.newPage();
  await page.setViewport(o.viewport ?? { width: 1440, height: 900, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${name}] console: ${m.text()}`); });
  await page.evaluateOnNewDocument((w, boost) => {
    localStorage.setItem('zt.workspace.v1', JSON.stringify(w));
    if (boost > 1) {
      // the simulated feed steps every 250 ms; make that `boost` times faster (and nothing else)
      const si = window.setInterval.bind(window);
      window.setInterval = (fn, ms, ...a) => si(fn, ms === 250 ? Math.max(4, Math.round(250 / boost)) : ms, ...a);
    }
    window.__long = [];
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ entryTypes: ['longtask'] }); } catch {}
  }, workspace, o.tickBoost ?? 1);
  const cdp = await page.createCDPSession();
  if (o.cpu && o.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: o.cpu });
  await page.goto('http://localhost:4179/', { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 30000 });
  const want = workspace.panels.length;
  for (let i = 0; i < 200 && (await page.$$('.panel canvas')).length < want; i++) await sleep(100);
  await sleep(2500 * (o.cpu ?? 1) ** 0.5); // let history, indicators and the first paints settle
  await cdp.send('Performance.enable');
  await cdp.send('HeapProfiler.enable');
  /** memory the page still holds AFTER a garbage collection (so only things it really keeps, not garbage not yet swept) */
  const heapAfterGc = async () => {
    await page.evaluate(() => { window.__skip = 3; }).catch(() => {});
    await cdp.send('HeapProfiler.collectGarbage');
    const m = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(m.metrics.map((x) => [x.name, x.value])).JSHeapUsedSize / 1048576;
  };
  const heap0 = await heapAfterGc();
  const m0 = await cdp.send('Performance.getMetrics');
  await page.evaluate(() => {
    window.__gaps = [];
    window.__on = true;
    window.__long.length = 0;
    let last = performance.now();
    window.__skip = 0;
    // frames around a garbage collection that the TEST asked for are not the page's doing, so they are not counted
    const tick = (t) => { if (window.__skip > 0) window.__skip--; else window.__gaps.push(t - last); last = t; if (window.__on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const heapSamples = [];
  const t0 = Date.now();
  const seconds = o.seconds ?? 6;
  if ((o.action ?? 'none') === 'drag') {
    const box = await page.$eval('.panel .panel-body', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const cx = box.x + box.w * 0.5;
    const cy = box.y + box.h * 0.4;
    await page.mouse.move(cx, cy);
    while (Date.now() - t0 < seconds * 1000) {
      await page.mouse.down();
      for (let i = 0; i <= 30; i++) { await page.mouse.move(cx + i * 10, cy + (i % 5)); await sleep(16); }
      await page.mouse.up();
      for (let i = 0; i < 6; i++) { await page.mouse.wheel({ deltaY: -200 }); await sleep(40); }
      await page.mouse.down();
      for (let i = 0; i <= 30; i++) { await page.mouse.move(cx - i * 10, cy); await sleep(16); }
      await page.mouse.up();
      for (let i = 0; i < 6; i++) { await page.mouse.wheel({ deltaY: 200 }); await sleep(40); }
    }
  } else if (o.gcEvery) {
    // a soak: every `gcEvery` seconds collect garbage and note what is still held (the measuring itself is not counted as busy time below)
    while (Date.now() - t0 < seconds * 1000) {
      await sleep(o.gcEvery * 1000);
      heapSamples.push(await heapAfterGc());
    }
  } else {
    await sleep(seconds * 1000);
  }
  const elapsed = (Date.now() - t0) / 1000;
  const m1 = await cdp.send('Performance.getMetrics');
  const heap1 = await heapAfterGc();
  const mm = (ms) => Object.fromEntries(ms.metrics.map((x) => [x.name, x.value]));
  const a = mm(m0);
  const b = mm(m1);
  const gaps = await page.evaluate(() => { window.__on = false; return window.__gaps.slice(1); });
  const long = await page.evaluate(() => window.__long.slice());
  gaps.sort((x, y) => x - y);
  const q = (p) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] ?? 0;
  const busy = ((b.TaskDuration - a.TaskDuration) / ((b.Timestamp - a.Timestamp) || elapsed)) * 100;
  const script = ((b.ScriptDuration - a.ScriptDuration) / ((b.Timestamp - a.Timestamp) || elapsed)) * 100;
  results.push({
    name,
    fps: gaps.length / elapsed,
    p50: q(0.5), p95: q(0.95), p99: q(0.99), max: gaps[gaps.length - 1] ?? 0,
    over33: gaps.filter((g) => g > 33.5).length, over50: gaps.filter((g) => g > 50).length,
    busy, script, long: long.length, longMax: Math.max(0, ...long),
    heapMB: heap1 - heap0, heapNow: heap1, heapStart: heap0, heapSamples,
    canvases: (await page.$$('.panel canvas')).length,
  });
  await page.close();
}

const phone = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
try {
  // ---- one chart ----------------------------------------------------------------------------------------------------
  await run('1 chart, live ticks (idle)', ws('1', 1), {});
  await run('1 chart + 4 indicators, live ticks', ws('1', 1, {}, { indicators: INDS }), {});
  await run('1 chart + 4 indicators, 10x ticks', ws('1', 1, {}, { indicators: INDS }), { tickBoost: 10 });
  await run('1 chart + 4 indicators, drag/zoom', ws('1', 1, {}, { indicators: INDS }), { action: 'drag', seconds: 8 });
  await run('1 chart + 4 indicators, drag/zoom, 10x ticks', ws('1', 1, {}, { indicators: INDS }), { action: 'drag', seconds: 8, tickBoost: 10 });
  // ---- many charts ----------------------------------------------------------------------------------------------------
  await run('4 charts + indicators, live ticks', ws('4', 4, {}, { indicators: INDS }), {});
  await run('4 charts + indicators, drag/zoom one', ws('4', 4, {}, { indicators: INDS }), { action: 'drag', seconds: 8 });
  await run('6 charts + indicators, live ticks', ws('6', 6, {}, { indicators: INDS }), {});
  await run('6 charts + indicators, 10x ticks', ws('6', 6, {}, { indicators: INDS }), { tickBoost: 10 });
  // ---- heavy chart types -----------------------------------------------------------------------------------------------
  await run('footprint chart, live trades', ws('1', 1, {}, { chartType: 'footprint', interval: '5m' }), {});
  await run('volume profile + depth heatmap', ws('1', 1, {}, { volumeProfile: true, heatmap: true, indicators: INDS.slice(0, 2) }), {});
  // ---- a Retina / 4K-class screen: 4x the pixels to draw (software rendering here, so this is a hard test) -------------------------------
  const retina = { width: 1440, height: 900, deviceScaleFactor: 2 };
  await run('RETINA 2x: 1 chart + 4 indicators, live ticks', ws('1', 1, {}, { indicators: INDS }), { viewport: retina });
  await run('RETINA 2x: 1 chart + 4 indicators, drag/zoom', ws('1', 1, {}, { indicators: INDS }), { viewport: retina, action: 'drag', seconds: 8 });
  await run('RETINA 2x: 4 charts + indicators, live ticks', ws('4', 4, {}, { indicators: INDS }), { viewport: retina });
  // ---- phone (this machine's CPU slowed 4x) -------------------------------------------------------------------------------
  await run('PHONE-ish (4x slower CPU): 1 chart + 4 ind', ws('1', 1, {}, { indicators: INDS }), { viewport: phone, cpu: 4, seconds: 8 });
  await run('PHONE-ish (4x slower CPU): drag/zoom', ws('1', 1, {}, { indicators: INDS }), { viewport: phone, cpu: 4, seconds: 8, action: 'drag' });
  // ---- long run: does memory keep growing? ---------------------------------------------------------------------------------
  await run('3 min soak, 4 charts, 10x ticks (memory)', ws('4', 4, {}, { indicators: INDS }), { tickBoost: 10, seconds: 180, gcEvery: 30 });
} finally {
  await browser.close().catch(() => {});
  server.close();
}

const f = (n, d = 1) => n.toFixed(d);
console.log('\ncase'.padEnd(52) + 'fps'.padStart(6) + 'median'.padStart(8) + '95th'.padStart(7) + '99th'.padStart(7) + 'worst'.padStart(7) + '>33ms'.padStart(7) + '>50ms'.padStart(7) + 'busy%'.padStart(7) + ' long tasks'.padStart(14) + 'heap Δ*'.padStart(9));
for (const r of results) {
  console.log(
    r.name.padEnd(52) + f(r.fps, 0).padStart(6) + f(r.p50).padStart(8) + f(r.p95).padStart(7) + f(r.p99).padStart(7) + f(r.max, 0).padStart(7) +
      String(r.over33).padStart(7) + String(r.over50).padStart(7) + f(r.busy, 0).padStart(7) + `  ${r.long}× max ${r.longMax}`.padStart(14) + `${r.heapMB >= 0 ? '+' : ''}${f(r.heapMB)} MB`.padStart(9),
  );
}
console.log('* heap Δ = memory still held after a garbage collection at the end minus at the start of the window (growth that is only un-swept garbage is not counted)');
const soak = results.find((r) => r.heapSamples.length);
if (soak) console.log(`soak: held memory after GC every 30 s: start ${soak.heapStart.toFixed(1)} MB → ${soak.heapSamples.map((x) => x.toFixed(1)).join(' → ')} MB`);
console.log(errors.length ? `\nBROWSER ERRORS (${errors.length}):\n` + errors.slice(0, 10).join('\n') : '\nno browser errors');
fs.mkdirSync('scripts/out', { recursive: true });
fs.writeFileSync('scripts/out/perf-terminal.json', JSON.stringify(results, null, 1));
