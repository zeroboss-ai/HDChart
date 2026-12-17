// Browser test of Settings → Display: text size, number font, contrast. Real built UI on a plain static server with the simulated SIM symbols.
// Checks: the buttons, the page's text really grows (and the chart's axis text with it), Clean vs Monospace numbers, High contrast, saved across a
// reload, damaged saved data falls back, nothing overflows sideways at Extra large (desktop and phone), no TradingView logo, no errors.
// Usage: npm run build && node scripts/display-e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve('dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
const PORT = 4189;
await new Promise((r) => server.listen(PORT, r));
const URL0 = `http://localhost:${PORT}/`;
const INDS = ['ema', 'rsi'].map((d, i) => ({ uid: 'i' + i, defId: d, inputs: d === 'ema' ? { length: 21 } : {}, visible: true }));
const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'SIM:DEMO', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: INDS, volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: ['SIM:DEMO'], magnet: 'off' };

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  — ' + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

async function open(viewport, store = {}) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|ERR_NAME|Failed to load resource|Establishing a tunnel/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.evaluateOnNewDocument((w, store) => {
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); for (const [k, v] of Object.entries(store)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }
  }, workspace, store);
  await page.goto(URL0, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 20000 });
  await sleep(1500);
  return page;
}
const root$ = (page) => page.evaluate(() => ({ ts: document.documentElement.dataset.ts, num: document.documentElement.dataset.num, contrast: document.documentElement.dataset.contrast, scale: document.documentElement.style.getPropertyValue('--ts'), body: parseFloat(getComputedStyle(document.body).fontSize) }));
const legendPx = (page) => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.legend .num')).fontSize));
const numFamily = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.legend .num')).fontFamily);
const axis = (page) => page.evaluate(() => window.__zt.appearance());
const pick = async (page, group, id) => {
  const ok = await page.evaluate((g, i) => { const b = document.querySelector(`[data-testid="display-settings"] [aria-label="${g}"] button[data-${g === 'Text size' ? 'size' : g === 'Number font' ? 'num' : 'contrast'}="${i}"]`); if (!b) return false; b.click(); return true; }, group, id);
  await sleep(500);
  return ok;
};
const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || document.body.scrollWidth > innerWidth + 1);

try {
  // ---------------------------------------------------------------- desktop
  let page = await open({ width: 1440, height: 900 });
  await page.evaluate(() => [...document.querySelectorAll('.side .tabs button')].find((e) => e.innerText.trim().startsWith('Settings'))?.click());
  await sleep(300);
  check('Settings has a Display section with Text size, Numbers and Contrast', await page.evaluate(() => { const d = document.querySelector('[data-testid="display-settings"]'); return !!d && d.querySelectorAll('.seg').length === 3 && d.querySelectorAll('button').length === 8; }));

  const d0 = await root$(page);
  check('default: normal size, clean numbers, normal contrast, 14 px body text', d0.ts === 'default' && d0.num === 'clean' && d0.contrast === 'normal' && d0.body === 14, JSON.stringify(d0));
  const legend0 = await legendPx(page);
  const axis0 = await axis(page);
  check('default: the chart axis text is 12 px', axis0.fontPx === 12, JSON.stringify(axis0));
  check('default: numbers are in the clean UI font, not the monospace one', /Inter/.test(await numFamily(page)) && !/JetBrains/.test(await numFamily(page)), await numFamily(page));
  check('no TradingView logo on the chart, HD Chart mark present', (await page.evaluate(() => document.querySelectorAll('.chart-host a[href*="tradingview"]').length)) === 0 && (await page.evaluate(() => document.querySelectorAll('.brand-corner').length)) === 1);

  check('Large: button works', await pick(page, 'Text size', 'large'));
  const dl = await root$(page);
  check('Large: scale 1.15 and body text grows', dl.ts === 'large' && Number(dl.scale) === 1.15 && dl.body > d0.body * 1.1, JSON.stringify(dl));
  check('Large: legend text grows with it', (await legendPx(page)) > legend0 * 1.1, `${legend0} → ${await legendPx(page)}`);
  check('Large: the chart axis text grows too (14 px)', (await axis(page)).fontPx === 14, JSON.stringify(await axis(page)));
  check('Large: no sideways scroll at 1440 px', !(await hscroll(page)));

  check('Extra large: button works', await pick(page, 'Text size', 'xlarge'));
  check('Extra large: axis text 16 px, body text about 18 px', (await axis(page)).fontPx === 16 && (await root$(page)).body > 17, JSON.stringify(await axis(page)));
  check('Extra large: no sideways scroll at 1440 px', !(await hscroll(page)));
  await page.setViewport({ width: 1280, height: 800 });
  await sleep(400);
  check('Extra large: no sideways scroll at 1280 px', !(await hscroll(page)));
  await page.setViewport({ width: 1440, height: 900 });

  check('Small: button works', await pick(page, 'Text size', 'small'));
  check('Small: text is smaller than the default but axis text stays readable (≥ 11 px)', (await root$(page)).body < d0.body && (await axis(page)).fontPx >= 11, JSON.stringify(await axis(page)));

  check('Monospace numbers: button works', await pick(page, 'Number font', 'mono'));
  check('Monospace numbers: the legend uses the monospace font', /JetBrains|monospace/.test(await numFamily(page)), await numFamily(page));
  await pick(page, 'Number font', 'clean');
  check('Clean numbers again', /Inter/.test(await numFamily(page)));

  const dim = await page.evaluate(() => getComputedStyle(document.querySelector('.field .muted')).color);
  check('High contrast: button works', await pick(page, 'Text contrast', 'high'));
  const bright = await page.evaluate(() => getComputedStyle(document.querySelector('.field .muted')).color);
  const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
  check('High contrast: secondary text is brighter on the dark theme', lum(bright) > lum(dim) + 15, `${dim} → ${bright}`);
  check('High contrast: the chart axis text colour changed too', (await axis(page)).textColor !== axis0.textColor, `${axis0.textColor} → ${(await axis(page)).textColor}`);
  await pick(page, 'Text contrast', 'normal');

  // saved across a reload
  await pick(page, 'Text size', 'large');
  await pick(page, 'Number font', 'mono');
  await pick(page, 'Text contrast', 'high');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('hdc.display.v1') || 'null'));
  check('the choices are saved in this browser', saved && saved.size === 'large' && saved.num === 'mono' && saved.contrast === 'high', JSON.stringify(saved));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.panel canvas');
  await sleep(1200);
  const dr = await root$(page);
  check('after a reload the page is already large / monospace / high contrast', dr.ts === 'large' && dr.num === 'mono' && dr.contrast === 'high', JSON.stringify(dr));
  check('after a reload the chart axis text is already 14 px', (await axis(page)).fontPx === 14, JSON.stringify(await axis(page)));
  await page.close();

  // ---------------------------------------------------------------- light theme + damaged saved data
  page = await open({ width: 1440, height: 900 }, { 'hdc.display.v1': '{"size":"huge","num":5,"contrast":"high"}' });
  const dd = await root$(page);
  check('damaged saved data: unknown values fall back to the default, the valid one is kept', dd.ts === 'default' && dd.num === 'clean' && dd.contrast === 'high', JSON.stringify(dd));
  await page.close();
  page = await open({ width: 1440, height: 900 }, { 'hdc.display.v1': 'this is not json' });
  check('unreadable saved data: the app still starts, with the defaults', (await root$(page)).ts === 'default');
  await page.close();

  // ---------------------------------------------------------------- phone
  page = await open({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, { 'hdc.display.v1': JSON.stringify({ size: 'xlarge', num: 'clean', contrast: 'normal' }) });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((e) => e.innerText.trim() === 'Chart' && e.getBoundingClientRect().top > 600)?.click());
  await sleep(1200);
  check('phone, Extra large: no sideways scroll on the chart screen', !(await hscroll(page)));
  check('phone, Extra large: all six bottom-bar buttons are fully on screen and their words are not cut off', await page.evaluate(() => { const nav = [...document.querySelectorAll('.bottom-nav button')]; return nav.length === 6 && nav.every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && e.scrollWidth <= e.clientWidth + 1; }); }));
  await page.evaluate(() => [...document.querySelectorAll('button')].find((e) => e.innerText.trim() === 'Watch' && e.getBoundingClientRect().top > 600)?.click());
  await sleep(800);
  check('phone, Extra large: no sideways scroll on the watchlist screen', !(await hscroll(page)));
  await page.close();
} finally {
  await browser.close().catch(() => {});
  server.close();
}
check('no browser errors', errors.length === 0, errors.slice(0, 3).join(' | '));
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
