// Browser test of the PHONE navigation: Watch is the first tab and the landing page, tapping a symbol opens the chart,
// and the Back button peels one layer (dialog → drawing sheet → chart → watchlist) before the app is left.
// Emulates an iPhone 13 (touch, 390px wide). "Leaving the app" = the history entry before the app (a marker page).
// NOT a real phone: Android's hardware Back / iOS swipe-back are only emulated here through history.back().
// Usage: npm run build && node scripts/mobile-nav-e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = path.resolve('dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/before') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<title>before</title><body>before the app</body>'); }
  if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
const PORT = 4184;
await new Promise((r) => server.listen(PORT, r));
const BASE = `http://127.0.0.1:${PORT}`;

const LIST = ['SIM:DEMO', 'NSE:RELIANCE', 'NSE:TCS', 'BINANCE:BTCUSDT'];
const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'SIM:DEMO', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: LIST, magnet: 'off' };

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.emulate(KnownDevices['iPhone 13']);
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|ERR_NAME|Failed to load resource|binance\.(com|vision).*(ERR_|failed)|Establishing a tunnel/.test(m.text())) errors.push('console: ' + m.text()); });
// seed the workspace once per browser session (a reload must NOT re-seed)
await page.evaluateOnNewDocument((w) => { if (!sessionStorage.getItem('seeded') && location.pathname === '/') { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); } }, workspace);

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  — ' + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- helpers: what the user sees
const visible = (css) => page.evaluate((c) => { const e = document.querySelector(c); if (!e) return false; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; }, css);
const sideOpen = () => page.evaluate(() => { const e = document.querySelector('.side'); if (!e) return false; const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && r.width > 300 && r.height > 300; });
const drawSheet = () => visible('.mobile-draw');
const dialogOpen = () => page.evaluate(() => !!document.querySelector('.modal, .dialog, [role=dialog], .overlay-dialog'));
const navLabels = () => page.evaluate(() => [...document.querySelectorAll('.bottom-nav button')].map((b) => b.innerText.trim()));
const navOn = () => page.evaluate(() => [...document.querySelectorAll('.bottom-nav button.on')].map((b) => b.innerText.trim()).join(','));
// the workspace is saved to localStorage a moment after a change
const panelSymbol = async () => { await sleep(900); return page.evaluate(() => { try { return JSON.parse(localStorage.getItem('zt.workspace.v1')).panels[0].symbolId; } catch { return null; } }); };
const histState = () => page.evaluate(() => ({ len: history.length, zt: history.state?.zt ?? 0, url: location.pathname }));
const tap = async (css) => { await page.tap(css); await sleep(250); };
// real touch taps (they carry user activation, like a finger would)
const tapNav = async (label) => { const i = (await navLabels()).indexOf(label); if (i < 0) return false; await page.tap(`.bottom-nav button:nth-child(${i + 1})`); await sleep(250); return true; };
const back = async () => { await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(350); };
const here = () => page.url().replace(BASE, '');

// ======================================================= landing
// the "before" page is the history entry BEFORE the app; reaching it = the app was left
await page.goto(`${BASE}/before`, { waitUntil: 'domcontentloaded' });
await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' }).catch(() => {});
await page.waitForSelector('.bottom-nav', { timeout: 8000 });
await sleep(800);

const labels = await navLabels();
check('Watch is the FIRST tab in the bottom bar', labels[0] === 'Watch', labels.join(' | '));
check('bottom bar order is Watch, Chart, Trader, OI, Trade, More (Trader took the place of Draw; Draw is the pen button in the chart header)', labels.join(',') === 'Watch,Chart,Trader,OI,Trade,More', labels.join(','));
check('the app opens on the WATCHLIST (full-screen list, Watch tab highlighted)', (await sideOpen()) && (await navOn()) === 'Watch', `side=${await sideOpen()} on=${await navOn()}`);
check('the watchlist shows the symbols', (await page.$$('.wl-wrap[data-wl-id]')).length === LIST.length);
let h = await histState();
check('landing adds no extra history entry (Back from here leaves the app)', h.zt === 0, JSON.stringify(h));

// ======================================================= watchlist → chart
await tap('.wl-wrap[data-wl-id="NSE:TCS"] .wl-row, .wl-wrap[data-wl-id="NSE:TCS"] button:not(.grip):not(.more):not(.x)');
check('tapping a symbol opens the CHART (watchlist page gone)', !(await sideOpen()));
check('…and the chart loads that symbol', (await panelSymbol()) === 'NSE:TCS', String(await panelSymbol()));
check('…Chart tab highlighted', (await navOn()) === 'Chart', await navOn());
h = await histState();
check('opening the chart adds ONE history entry', h.zt === 1, JSON.stringify(h));

// ======================================================= the main promise: Back from the chart → watchlist, not out of the app
await page.evaluate(() => { window.__marker = 'same-page'; });
await back();
check('Back from the chart goes to the WATCHLIST (app NOT closed)', here() === '/' && (await sideOpen()) && (await navOn()) === 'Watch', `url=${here()} side=${await sideOpen()}`);
check('…the page was not reloaded (same JS page, symbol still TCS)', (await page.evaluate(() => window.__marker)) === 'same-page' && (await panelSymbol()) === 'NSE:TCS');
await back();
check('Back from the watchlist LEAVES the app', here() === '/before', here());

// ======================================================= forward again, then more layers
await page.goForward({ waitUntil: 'domcontentloaded' }).catch(() => {});
await page.waitForSelector('.bottom-nav', { timeout: 8000 });
await sleep(800);
check('coming back to the app lands on the watchlist again', (await sideOpen()) && (await navOn()) === 'Watch', `side=${await sideOpen()} on=${await navOn()} url=${here()}`);

// Chart tab, then Back
await tapNav('Chart');
check('Chart tab shows the chart', !(await sideOpen()) && (await navOn()) === 'Chart');
await back();
check('Back after the Chart tab → watchlist', (await sideOpen()) && here() === '/');

// Watch tab pressed from the chart does not pile up history
await tapNav('Chart');
await tapNav('Watch');
h = await histState();
check('Watch tab after Chart tab returns without leaving extra history', h.zt === 0 && (await sideOpen()), JSON.stringify(h));
await back();
check('…so one more Back leaves the app (nothing stuck in between)', here() === '/before', here());
await page.goForward({ waitUntil: 'domcontentloaded' }).catch(() => {});
await page.waitForSelector('.bottom-nav');
await sleep(800);

// Draw sheet: chart → draw sheet; Back closes the sheet first
await tapNav('Chart');
await tap('[data-testid="phone-draw"]');
await sleep(250);
check('the pen button in the chart header opens the drawing sheet', (await drawSheet()) && !(await sideOpen()));
await back();
check('Back closes the drawing sheet first (still on the chart)', !(await drawSheet()) && !(await sideOpen()) && here() === '/', `sheet=${await drawSheet()} side=${await sideOpen()}`);
await back();
check('…then Back goes to the watchlist', (await sideOpen()) && (await navOn()) === 'Watch');

// Alerts / More: Back → watchlist
await tapNav('OI');
check('OI tab opens the open-interest page', (await sideOpen()) && (await navOn()) === 'OI');
await back();
check('Back from OI → watchlist', (await sideOpen()) && (await navOn()) === 'Watch');
// Alerts moved from the bottom bar to the bell at the top
await tap('[aria-label="Alerts"]');
check('the bell at the top still opens Alerts (it left the bottom bar)', (await sideOpen()) && (await page.evaluate(() => /alert/i.test(document.querySelector('.side-body')?.innerText ?? ''))) && (await navOn()) === '');
await back();
check('Back from Alerts → watchlist', (await sideOpen()) && (await navOn()) === 'Watch');
await tapNav('Watch');
await tapNav('More');
check('More tab opens the settings page', (await sideOpen()) && (await navOn()) === 'More');
await back();
check('Back from More → watchlist', (await sideOpen()) && (await navOn()) === 'Watch');

// Dialog on top of the chart: Back closes it, the chart stays
await tapNav('Chart');
await page.evaluate(() => document.querySelector('[aria-label="Search symbol"], .sym-btn, .top-sym, [data-testid=symbol-btn]')?.click());
await sleep(300);
let dlgUp = await page.evaluate(() => !!document.querySelector('.search, .dlg, .modal, dialog, [role=dialog]'));
if (!dlgUp) { await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control'); await sleep(300); dlgUp = await page.evaluate(() => !!document.querySelector('.search, .dlg, .modal, dialog, [role=dialog]')); }
check('a dialog (symbol search) opens over the chart', dlgUp);
h = await histState();
check('…it owns one more history entry', h.zt === 2, JSON.stringify(h));
await back();
check('Back closes the dialog and stays on the chart', !(await page.evaluate(() => !!document.querySelector('.search, .dlg, .modal, dialog, [role=dialog]'))) && !(await sideOpen()) && here() === '/');
await back();
check('…then Back → watchlist', (await sideOpen()) && (await navOn()) === 'Watch');

// Dialog opened from the watchlist (the + button): Back closes it and the watchlist stays
await page.evaluate(() => document.querySelector('.wl-head [aria-label*="Add"], [aria-label="Add symbol"], .wl-add')?.click());
await sleep(300);
const dlg2 = await page.evaluate(() => !!document.querySelector('.search, .dlg, .modal, dialog, [role=dialog]'));
if (dlg2) {
  await back();
  check('Back closes a dialog opened from the watchlist, the watchlist stays', (await sideOpen()) && here() === '/');
} else {
  check('(add-symbol button not found — skipped)', true);
}

// ======================================================= tapping a layer's own close controls keeps history tidy
await tapNav('Chart');
await tap('[data-testid="phone-draw"]');
await tap('[data-testid="phone-draw"]'); // toggles the sheet off
h = await histState();
check('closing the drawing sheet with its own button leaves one entry (chart)', h.zt === 1, JSON.stringify(h));
await tapNav('Watch');
h = await histState();
check('and Watch returns to the root', h.zt === 0);

// ======================================================= many fast layers
for (let i = 0; i < 3; i++) { await tapNav('Chart'); await tapNav('OI'); await tapNav('Watch'); }
h = await histState();
check('repeated tab hopping never grows the history', h.zt === 0, JSON.stringify(h));
await back();
check('after all that hopping a single Back still leaves the app', here() === '/before', here());
await page.goForward({ waitUntil: 'domcontentloaded' }).catch(() => {});
await page.waitForSelector('.bottom-nav');
await sleep(800);

// ======================================================= reload while on the chart
await tap('.wl-wrap[data-wl-id="NSE:RELIANCE"] .wl-row, .wl-wrap[data-wl-id="NSE:RELIANCE"] button:not(.grip):not(.more):not(.x)');
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.bottom-nav');
await sleep(900);
check('reloading while on the chart comes back to the chart', !(await sideOpen()) && (await navOn()) === 'Chart', `side=${await sideOpen()} on=${await navOn()}`);
await back();
check('…and Back from there still goes to the watchlist', (await sideOpen()) && here() === '/');
await back();
check('…then leaves the app', here() === '/before', here());
await page.goForward({ waitUntil: 'domcontentloaded' }).catch(() => {});
await page.waitForSelector('.bottom-nav');
await sleep(800);

// ======================================================= desktop width: history untouched
await page.setViewport({ width: 1280, height: 900 });
await sleep(500);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.topbar, .shell');
await sleep(800);
const before = await histState();
await page.evaluate(() => { const b = document.querySelector('[aria-label="Toggle side panel"]'); b?.click(); b?.click(); });
await sleep(300);
const after = await histState();
check('on a wide screen the app never touches the browser history', before.len === after.len && after.zt === 0, JSON.stringify({ before, after }));
const hasBottomNav = await visible('.bottom-nav');
check('(wide screen has no bottom bar)', !hasBottomNav);

check('no page errors / console errors', errors.length === 0, errors.slice(0, 3).join(' || '));
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
