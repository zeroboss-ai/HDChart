// Browser test of the chart settings: candle colours (presets + custom), grid lines, the right-click chart menu,
// and the compare-symbol line (add, % scale, rebase on scroll, interval / chart-type changes, footprint, remove, reload).
// Runs against the built app on a plain static server with the simulated SIM symbols (no feed needed).
// Usage: npm run build && node scripts/chart-settings-e2e.mjs [outDir]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = path.resolve('dist');
const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
const PORT = 4182;
await new Promise((r) => server.listen(PORT, r));
const URL0 = `http://localhost:${PORT}/`;

const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'SIM:DEMO', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', magnet: 'off' };

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
await browser.defaultBrowserContext().overridePermissions(`http://localhost:${PORT}`, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|ERR_NAME|Failed to load resource|binance\.(com|vision).*(ERR_|failed)|Establishing a tunnel/.test(m.text())) errors.push('console: ' + m.text()); });
page.on('dialog', (d) => d.accept());
await page.evaluateOnNewDocument((w) => { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); } }, workspace);

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  — ' + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000, step = 150) => { const t = Date.now(); for (;;) { let v; try { v = await fn(); } catch { v = false; } if (v) return v; if (Date.now() - t > ms) return false; await sleep(step); } };
const stored = async () => { await sleep(700); return page.evaluate(() => JSON.parse(localStorage.getItem('zt.workspace.v1'))); };
const app = () => page.evaluate(() => window.__zt.appearance());
const cmp = () => page.evaluate(() => window.__zt.compare());
const chip = () => page.evaluate(() => { const c = document.querySelector('[data-testid=compare-chip]'); return c ? { state: c.dataset.state, text: c.innerText.replace(/\s+/g, ' ').trim() } : null; });
const toasts = () => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.innerText.replace(/\s+/g, ' ')).join(' | '));
const rootVar = (n) => page.evaluate((n) => document.documentElement.style.getPropertyValue(n).trim(), n);
const clickText = async (sel, text) => {
  const ok = await page.evaluate((s, t) => { const el = [...document.querySelectorAll(s)].find((e) => e.innerText.replace(/\s+/g, ' ').trim().startsWith(t)); if (!el) return false; el.click(); return true; }, sel, text);
  await sleep(150);
  return ok;
};
const menuItem = (t) => clickText('.menu-item', t);
const hasMenuItem = (t) => page.evaluate((t) => [...document.querySelectorAll('.menu-item')].some((e) => e.innerText.replace(/\s+/g, ' ').trim().startsWith(t)), t);
const chartBox = () => page.$eval('.chart-host', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const rightClick = async (fx, fy) => { const b = await chartBox(); const x = b.x + b.w * fx, y = b.y + b.h * fy; await page.mouse.click(x, y, { button: 'right' }); await sleep(250); return { x, y, b }; };
const closeMenus = async () => { await page.keyboard.press('Escape'); await sleep(150); };
const openSettingsTab = async () => { await clickText('.side .tabs button', 'Settings'); await sleep(250); };
const pickSymbol = async (q, ticker) => {
  await page.waitForSelector('.search input', { timeout: 5000 });
  await page.type('.search input', q);
  await page.waitForFunction((t) => [...document.querySelectorAll('.list .row-item .t')].some((e) => e.textContent.trim() === t), { timeout: 8000 }, ticker);
  await page.evaluate((t) => [...document.querySelectorAll('.list .row-item')].find((r) => r.querySelector('.t')?.textContent.trim() === t).click(), ticker);
  await sleep(300);
};
const waitBars = async (min = 20) => until(async () => (await page.evaluate(() => window.__zt.bars())) >= min, 15000);
const waitCompareOk = async () => until(async () => (await chip())?.state === 'ok' && ((await cmp())?.points ?? 0) > 10, 15000);

await page.goto(URL0, { waitUntil: 'load' });
await page.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
check('chart loads (SIM:DEMO)', await waitBars(), 'no bars');

// ------------------------------------------------------------------ A. colours and grid
console.log('\n— A. candle colours and grid lines —');
await openSettingsTab();
check('Settings shows the colour section', !!(await page.$('[data-testid=appearance]')));
const a0 = await app();
check('default: both grid directions on, no colour override', a0.vert === true && a0.horz === true && (await rootVar('--up')) === '', JSON.stringify(a0));
check('Default preset is selected', await page.$eval('[data-scheme=default]', (e) => e.getAttribute('aria-pressed') === 'true'));

await page.click('[data-scheme=classic]');
await sleep(500);
check('Classic preset sets the page colour variables', (await rootVar('--up')) === '#089981' && (await rootVar('--down')) === '#f23645', `${await rootVar('--up')} / ${await rootVar('--down')}`);
const a1 = await app();
check('…and the candles on the chart use them', String(a1.up).toLowerCase() === '#089981' && String(a1.down).toLowerCase() === '#f23645', JSON.stringify(a1));

await page.click('[data-scheme=cb]');
await sleep(500);
const a2 = await app();
check('Colour-blind-safe preset (blue / orange) applies', String(a2.up).toLowerCase() === '#2962ff' && String(a2.down).toLowerCase() === '#ff9800', JSON.stringify(a2));

await page.evaluate(() => { const i = document.querySelector('input[aria-label="Rising candle colour"]'); i.value = '#ff00aa'; i.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(500);
const a3 = await app();
check('custom rising colour applies to the chart', String(a3.up).toLowerCase() === '#ff00aa' && String(a3.down).toLowerCase() === '#ff9800', JSON.stringify(a3));
check('no preset is highlighted and "Custom" is shown', (await page.$$eval('.scheme[aria-pressed=true]', (e) => e.length)) === 0 && (await page.$eval('[data-testid=appearance]', (e) => /Custom/.test(e.innerText))));

for (const [mode, v, h] of [['none', false, false], ['horz', false, true], ['vert', true, false], ['both', true, true]]) {
  await page.click(`[data-grid=${mode}]`);
  await sleep(350);
  const g = await app();
  check(`grid "${mode}" → vertical ${v}, horizontal ${h}`, g.vert === v && g.horz === h, JSON.stringify(g));
}
await page.click('[data-grid=horz]');
await sleep(400);

const w1 = await stored();
check('choices are saved in the workspace', w1.appearance?.up === '#ff00aa' && w1.appearance?.down === '#ff9800' && w1.appearance?.grid === 'horz', JSON.stringify(w1.appearance));
await page.screenshot({ path: path.join(out, 'cs-appearance.png') });

await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
await waitBars();
const a4 = await app();
check('after a reload the colours and grid are still applied', String(a4.up).toLowerCase() === '#ff00aa' && a4.vert === false && a4.horz === true && (await rootVar('--up')) === '#ff00aa', JSON.stringify(a4));

await openSettingsTab();
await page.click('[data-scheme=default]');
await page.click('[data-grid=both]');
await sleep(500);
const a5 = await app();
check('Default preset + both grids restore the theme (no override left)', (await rootVar('--up')) === '' && (await rootVar('--down')) === '' && a5.vert && a5.horz, `${await rootVar('--up')} ${JSON.stringify(a5)}`);

// a custom colour must survive the light/dark switch
await page.click('[data-scheme=classic]');
await clickText('.seg button', 'Light');
await sleep(500);
const a6 = await app();
check('Classic colours stay when the theme switches to light', String(a6.up).toLowerCase() === '#089981', JSON.stringify(a6));
await clickText('.seg button', 'Dark');
await page.click('[data-scheme=default]');
await sleep(300);

// reset button
await page.click('[data-scheme=cb]');
await sleep(300);
await clickText('.btn.danger', 'Reset layout');
await sleep(700);
check('"Reset layout, watchlists & colours" puts the colours back', (await rootVar('--up')) === '' && (await stored()).appearance?.up === null, `${await rootVar('--up')}`);

// ------------------------------------------------------------------ B. right-click menu
console.log('\n— B. right-click chart menu —');
// the reset went back to the stock layout (a live crypto symbol the sandbox cannot reach) — re-seed the simulated one
await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
await waitBars();
await page.evaluate(() => { document.querySelector('.side .tabs button[aria-label="Close panel"]')?.click(); });
await sleep(400);
const rc = await rightClick(0.5, 0.4);
const menuOpen = await page.$('[data-testid=chart-menu]');
check('right-click opens the chart menu', !!menuOpen);
const pos = await page.evaluate(() => { const r = document.querySelector('.popover').getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, vw: innerWidth, vh: innerHeight }; });
check('menu opens at the pointer and stays on screen', Math.abs(pos.l - rc.x) < 4 && Math.abs(pos.t - rc.y) < 12 && pos.r <= pos.vw && pos.b <= pos.vh, JSON.stringify({ pos, rc: { x: rc.x, y: rc.y } }));
const priceTxt = await page.$eval('[data-testid=chart-menu] .menu-title', (e) => e.textContent.replace('Price', '').trim());
const price = Number(priceTxt);
const yOfPrice = await page.evaluate((p) => window.__zt.priceY(p), price);
check('menu shows the price under the pointer', Number.isFinite(price) && price > 0 && Math.abs(yOfPrice - (rc.y - rc.b.y)) < 2.5, `price ${priceTxt}, y ${yOfPrice} vs ${rc.y - rc.b.y}`);
for (const t of ['Add alert at', 'Copy price', 'Compare symbol', 'Fit all data', 'Jump to latest', 'Save screenshot', 'Colours']) check(`menu has "${t}"`, await hasMenuItem(t));
check('no "Remove comparison" without a comparison', !(await hasMenuItem('Remove comparison')));

await menuItem('Copy price');
await sleep(300);
const clip = await page.evaluate(() => navigator.clipboard.readText().catch((e) => 'ERR ' + e.message));
check('Copy price puts the price on the clipboard', clip === priceTxt, `clipboard "${clip}" vs "${priceTxt}"`);
check('…and says so', /Copied/.test(await toasts()), await toasts());
check('menu closes after a choice', !(await page.$('[data-testid=chart-menu] .menu-item')) || !(await page.$eval('.popover', (e) => e.getBoundingClientRect().width > 0).catch(() => false)));

await rightClick(0.3, 0.6);
await menuItem('Add alert at');
await sleep(400);
const lvl = await page.$eval('.dialog input[type=number]', (e) => Number(e.value)).catch(() => NaN);
check('"Add alert at…" opens the alert dialog with that price filled in', Number.isFinite(lvl) && lvl > 0, `level ${lvl}`);
await page.keyboard.press('Escape');
await sleep(300);

await rightClick(0.6, 0.5);
await closeMenus();
check('Escape closes the menu', !(await page.$('[data-testid=chart-menu] .menu-item')) || (await page.$$eval('.popover', (e) => e.every((p) => p.getBoundingClientRect().width === 0 || getComputedStyle(p).visibility === 'hidden'))));

await page.evaluate(() => window.__zt.showLastBars(30));
await sleep(300);
const r0 = await page.evaluate(() => window.__zt.coord(0).range);
await rightClick(0.5, 0.5);
await menuItem('Fit all data');
await sleep(500);
const r1 = await page.evaluate(() => window.__zt.coord(0).range);
check('Fit all data zooms out to every bar', r1.to - r1.from > r0.to - r0.from + 20, `${r0.to - r0.from} → ${r1.to - r1.from}`);

await rightClick(0.5, 0.5);
await menuItem('Colours');
await sleep(300);
check('"Colours & grid…" opens Settings', await page.evaluate(() => /Settings/.test(document.querySelector('.side .tabs button.on')?.textContent ?? '')));
await page.evaluate(() => { document.querySelector('.side .tabs button[aria-label="Close panel"]')?.click(); });
await sleep(300);

await page.screenshot({ path: path.join(out, 'cs-menu.png') });
await rightClick(0.55, 0.45);
await page.screenshot({ path: path.join(out, 'cs-contextmenu.png') });
await closeMenus();

// ------------------------------------------------------------------ C. compare symbol
console.log('\n— C. compare symbol —');
check('no compare chip at first', (await chip()) === null && (await cmp()) === null);
check('price scale is Regular at first', (await app()).mode === 0);
await page.click('[data-testid=compare-btn]');
await sleep(300);
check('Compare button opens the symbol search titled for comparing', await page.evaluate(() => /Compare with another symbol/.test(document.querySelector('.dialog')?.getAttribute('aria-label') ?? '')));
await pickSymbol('INDEX', 'INDEX');
check('picking a symbol closes the dialog and says what happens', !(await page.$('.dialog')) && /Comparing with INDEX/.test(await toasts()), await toasts());
check('a compare chip appears with a % change', !!(await waitCompareOk()), JSON.stringify(await chip()));
// the first draw can be one bar off until the chart has settled its left edge (a re-draw follows within ~120 ms): wait for the rebase to land
await until(async () => { const c = await cmp(); return c && c.cmpAtFv !== null && Math.abs(c.cmpAtFv - c.mainBase) / c.mainBase < 1e-9; }, 3000);
const c1 = await cmp();
const ch = await chip();
check('chip names the symbol and shows a signed percentage', /INDEX/.test(ch?.text ?? '') && /[+-]\d+\.\d\d%/.test(ch?.text ?? ''), ch?.text);
check('price scale switched to Percentage', c1?.mode === 2, JSON.stringify(c1));
check('compare line has data and starts where the main series starts (same 0 % base)', c1.points > 50 && c1.cmpAtFv !== null && Math.abs(c1.cmpAtFv - c1.mainBase) / c1.mainBase < 1e-9, JSON.stringify(c1));
check('the compare line really is on a different price level (INDEX ≈ 22000 vs DEMO ≈ 1000) — rebased, not raw', c1.mainBase < 5000, JSON.stringify(c1));

// the chip is interactive (✕), so a right-click on it must not open the chart menu; the transparent legend text around it does
const chipBox = await page.$eval('[data-testid=compare-chip]', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + 6, y: r.y + r.height / 2 }; });
await page.mouse.click(chipBox.x, chipBox.y, { button: 'right' });
await sleep(250);
check('right-click on the compare chip leaves the chart menu closed', !(await page.$('[data-testid=chart-menu] .menu-item')));
await closeMenus();
await page.click('.ibtn[aria-label="Chart settings"]');
await sleep(250);
const regOff = await page.evaluate(() => { const g = (t) => [...document.querySelectorAll('.menu-item')].find((e) => e.innerText.trim().startsWith(t)); return { reg: g('Regular')?.disabled, log: g('Logarithmic')?.disabled, pct: g('Percentage')?.className.includes('on') }; });
check('while comparing: Regular and Logarithmic are disabled, Percentage is on', regOff.reg === true && regOff.log === true && regOff.pct === true, JSON.stringify(regOff));
check('settings menu offers "Remove comparison"', await hasMenuItem('Remove comparison'));
await closeMenus();

// the left edge moves → the 0 % base moves with it
await page.evaluate(() => window.__zt.showLastBars(40));
const moved = await until(async () => { const c = await cmp(); return c && c.fv > c1.fv + 5 && c.cmpAtFv !== null && Math.abs(c.cmpAtFv - c.mainBase) / c.mainBase < 1e-9; }, 6000);
check('scrolling / zooming re-bases the compare line to the new left edge', !!moved, JSON.stringify(await cmp()));
await page.evaluate(() => window.__zt.showLastBars(300));
await sleep(500);

// interval change → compare follows
await clickText('.interval-row .pill', '15m');
await sleep(500);
check('after the interval changes the compare line reloads for the new interval', !!(await waitCompareOk()), JSON.stringify(await chip()));
check('…and the scale is still Percentage', (await cmp())?.mode === 2);

// chart type change rebuilds the main series → compare must come back
for (const type of ['Line', 'Heikin Ashi', 'Candles']) {
  await page.click('.pill[title="Chart type"]');
  await sleep(200);
  await menuItem(type);
  await sleep(600);
  const ok = await until(async () => { const c = await cmp(); return c && c.points > 10 && c.state === 'ok' && c.cmpAtFv !== null && Math.abs(c.cmpAtFv - c.mainBase) / c.mainBase < 1e-9; }, 8000);
  check(`chart type "${type}": compare line is still drawn and aligned`, !!ok, JSON.stringify(await cmp()));
}

// comparing a chart with itself is refused
await page.click('[data-testid=compare-btn]');
await sleep(250);
await pickSymbol('DEMO', 'DEMO');
check('picking the chart\'s own symbol is refused with a message', /own symbol/.test(await toasts()) && !!(await page.$('.dialog')), await toasts());
await page.keyboard.press('Escape');
await sleep(250);
check('…and the existing comparison is unchanged', /INDEX/.test((await chip())?.text ?? ''));

// change the comparison through the right-click menu
await rightClick(0.5, 0.5);
check('right-click menu now offers "Remove comparison"', await hasMenuItem('Remove comparison'));
await menuItem('Compare symbol');
await sleep(300);
await pickSymbol('VOLATILE', 'VOLATILE');
check('Compare symbol… from the right-click menu swaps the comparison', !!(await until(async () => /VOLATILE/.test((await chip())?.text ?? '') && (await chip())?.state === 'ok', 12000)), JSON.stringify(await chip()));
await page.screenshot({ path: path.join(out, 'cs-compare.png') });

const w2 = await stored();
check('the comparison is saved with the panel', w2.panels[0].compare === 'SIM:VOLATILE', JSON.stringify(w2.panels[0]));
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
check('after a reload the comparison comes back', !!(await waitCompareOk()) && /VOLATILE/.test((await chip())?.text ?? ''), JSON.stringify(await chip()));

// footprint: not drawn, says why, scale goes back to the user's own choice
await page.click('.pill[title="Chart type"]');
await sleep(200);
await menuItem('Footprint');
const hidden = await until(async () => (await chip())?.state === 'hidden', 6000);
check('Footprint charts hide the compare line and say so', !!hidden && /footprint/i.test((await chip())?.text ?? ''), JSON.stringify(await chip()));
check('…and the scale returns to Regular', (await app()).mode === 0, JSON.stringify(await app()));
await page.click('.pill[title="Chart type"]');
await sleep(200);
await menuItem('Candles');
check('back on candles the compare line returns', !!(await waitCompareOk()) && (await app()).mode === 2, JSON.stringify(await cmp()));

// remove via the chip, then via the menu
await page.click('[data-testid=compare-chip] .x');
await sleep(500);
check('✕ on the chip removes the comparison', (await chip()) === null && (await cmp()) === null);
check('…the scale goes back to Regular', (await app()).mode === 0, JSON.stringify(await app()));
check('…and it is gone from the saved workspace', (await stored()).panels[0].compare === undefined);

await page.click('[data-testid=compare-btn]');
await sleep(250);
await pickSymbol('INDEX', 'INDEX');
await waitCompareOk();
await rightClick(0.5, 0.5);
await menuItem('Remove comparison');
await sleep(500);
check('"Remove comparison" in the right-click menu works too', (await chip()) === null && (await app()).mode === 0);

// the user's own Percentage / Log choice is respected after a comparison ends
await page.click('.ibtn[aria-label="Chart settings"]');
await sleep(200);
await menuItem('Logarithmic');
await sleep(400);
check('Logarithmic scale can be chosen when not comparing', (await app()).mode === 1);
await page.click('[data-testid=compare-btn]');
await sleep(250);
await pickSymbol('INDEX', 'INDEX');
await waitCompareOk();
check('comparing forces Percentage…', (await app()).mode === 2);
await page.click('[data-testid=compare-chip] .x');
await sleep(500);
check('…and removing it brings Logarithmic back', (await app()).mode === 1, JSON.stringify(await app()));

// ------------------------------------------------------------------ D. phone
console.log('\n— D. phone —');
const phone = await browser.newPage();
await phone.emulate(KnownDevices['iPhone 13']);
await phone.evaluateOnNewDocument((w) => { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); }, workspace);
phone.on('pageerror', (e) => errors.push('phone pageerror: ' + e.message));
await phone.goto(URL0, { waitUntil: 'load' });
await phone.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
await sleep(1500);
check('phone: no sideways scrolling', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), await phone.evaluate(() => `${document.documentElement.scrollWidth} > ${innerWidth}`));
// the phone now opens on the WATCHLIST (full page); the Chart tab shows the chart
check('phone: the app opens on the watchlist', await phone.evaluate(() => { const e = document.querySelector('.side'); const r = e?.getBoundingClientRect(); return !!r && r.width > 300 && r.height > 300 && !!document.querySelector('.wl-title'); }));
await phone.evaluate(() => [...document.querySelectorAll('.bottom-nav button')].find((b) => /Chart/.test(b.innerText))?.click());
await sleep(400);
await phone.click('.ibtn[aria-label="Chart settings"]');
await sleep(300);
const pm = await phone.evaluate(() => { const items = [...document.querySelectorAll('.menu-item')]; const c = items.find((e) => e.innerText.includes('Compare symbol')); const r = document.querySelector('.popover')?.getBoundingClientRect(); return { has: !!c, inside: !!r && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, vw: innerWidth }; });
check('phone: the chart settings menu has "Compare symbol…" and fits the screen', pm.has && pm.inside, JSON.stringify(pm));
await phone.evaluate(() => [...document.querySelectorAll('.menu-item')].find((e) => e.innerText.includes('Compare symbol')).click());
await sleep(300);
await phone.waitForSelector('.search input', { timeout: 5000 });
await phone.type('.search input', 'INDEX');
await phone.waitForFunction(() => [...document.querySelectorAll('.list .row-item .t')].some((e) => e.textContent.trim() === 'INDEX'), { timeout: 8000 });
await phone.evaluate(() => [...document.querySelectorAll('.list .row-item')].find((r) => r.querySelector('.t')?.textContent.trim() === 'INDEX').click());
const phoneChip = await until(async () => phone.evaluate(() => document.querySelector('[data-testid=compare-chip]')?.dataset.state === 'ok'), 15000);
check('phone: comparing works', !!phoneChip);
check('phone: the chip fits inside the screen', await phone.evaluate(() => { const r = document.querySelector('[data-testid=compare-chip]')?.getBoundingClientRect(); return !!r && r.left >= 0 && r.right <= innerWidth; }));
await phone.screenshot({ path: path.join(out, 'cs-phone.png') });
await phone.close();

check('no unexpected console or page errors', errors.length === 0, errors.slice(0, 4).join(' | '));
const bad = results.filter((x) => !x).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
