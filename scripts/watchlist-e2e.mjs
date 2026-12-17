// Browser test of the watchlist: migration from the old single list, add/remove, reorder (menu, keyboard, drag), flags, sort, sections
// (add/collapse/rename/move/delete), several lists (new/rename/switch/copy/delete), text import/export, limits, persistence, narrow screens.
// Runs against the built app on a plain static server — the symbols need no feed (rows without a price just show the ticker), SIM:DEMO ticks.
// Usage: npm run build && node scripts/watchlist-e2e.mjs [outDir]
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
const PORT = 4181;
await new Promise((r) => server.listen(PORT, r));

// an OLD save: one plain `watchlist` array — it must come up as the first list
const LEGACY = ['NSE:RELIANCE', 'NSE:TCS', 'NSE:INFY', 'BINANCE:BTCUSDT', 'SIM:DEMO'];
const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'SIM:DEMO', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: LEGACY, magnet: 'off' };

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
// expected on a plain static server: no hub (/api/in/* → 404) and outside hosts blocked by the sandbox network
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|ERR_NAME|Failed to load resource|binance\.(com|vision).*(ERR_|failed)|Establishing a tunnel/.test(m.text())) errors.push('console: ' + m.text()); });
await page.evaluateOnNewDocument((w) => { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); } }, workspace);

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  — ' + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canon = (x) => (Array.isArray(x) || x === null || typeof x !== 'object' ? x : Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])));
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b)); // object key order does not matter, array order does

const order = () => page.evaluate(() => [...document.querySelectorAll('.wl-wrap')].map((e) => e.dataset.wlId ?? '#' + e.dataset.wlSec));
const flags = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.wl-wrap[data-wl-id]')].map((e) => [e.dataset.wlId, e.querySelector('.flag-dot')?.dataset.flag ?? null]).filter(([, f]) => f)));
const title = () => page.$eval('.wl-name', (e) => e.textContent.trim());
const count = () => page.$eval('.wl-count', (e) => e.textContent.trim());
const toastText = () => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.innerText.replace(/\s+/g, ' ')).join(' | '));
const stored = async () => { await sleep(700); return page.evaluate(() => JSON.parse(localStorage.getItem('zt.workspace.v1'))); };
const sel = (key) => (key.startsWith('#') ? `[data-wl-sec="${key.slice(1)}"]` : `[data-wl-id="${key}"]`);
const clickMenu = async (text) => {
  const ok = await page.evaluate((t) => { const el = [...document.querySelectorAll('.menu-item')].find((e) => e.innerText.replace(/\s+/g, ' ').trim().startsWith(t)); if (!el) return false; el.click(); return true; }, text);
  await sleep(150);
  return ok;
};
const menuHas = (text) => page.evaluate((t) => [...document.querySelectorAll('.menu-item')].some((e) => e.innerText.replace(/\s+/g, ' ').trim().startsWith(t)), text);
const openListMenu = async () => { await page.click('.wl-title'); await sleep(150); };
const openRowMenu = async (key) => { await page.hover(sel(key)); await page.click(sel(key) + ' > .more'); await sleep(150); };
const closeMenus = async () => { await page.keyboard.press('Escape'); await sleep(100); };
const typeInto = async (css, text) => { await page.focus(css); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await page.type(css, text); };
const setValue = (css, text) => page.evaluate((c, t) => { const el = document.querySelector(c); el.value = t; el.dispatchEvent(new Event('input', { bubbles: true })); }, css, text);
const drag = async (fromKey, toKey, finish = true) => {
  const g = await (await page.$(sel(fromKey) + ' > .grip')).boundingBox();
  const t = await (await page.$(sel(toKey))).boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, (g.y + t.y + t.height / 2) / 2, { steps: 4 });
  await page.mouse.move(g.x + g.width / 2, t.y + t.height / 2, { steps: 6 });
  await sleep(120);
  const mid = await page.evaluate(() => ({ dragging: !!document.querySelector('.wl-wrap.dragging'), indicator: !!document.querySelector('.wl-wrap.drop-above, .wl-wrap.drop-below') }));
  if (finish) { await page.mouse.up(); await sleep(200); }
  return mid;
};
const shot = async (name) => { const el = await page.$('aside.side'); if (el) await el.screenshot({ path: path.join(out, name) }); };
const addViaSearch = async (q, ticker = q.toUpperCase()) => {
  await page.click('button[aria-label="Add symbol"]');
  await page.waitForSelector('.search input', { timeout: 5000 });
  await page.type('.search input', q);
  // results replace the watchlist rows after a short delay: wait for the row we want, not just any row
  await page.waitForFunction((t) => [...document.querySelectorAll('.list .row-item .t')].some((e) => e.textContent.trim() === t), { timeout: 8000 }, ticker);
  await page.evaluate((t) => [...document.querySelectorAll('.list .row-item')].find((r) => r.querySelector('.t')?.textContent.trim() === t).click(), ticker);
  await page.waitForFunction(() => !document.querySelector('.search'), { timeout: 4000 }).catch(() => {});
  await sleep(200);
};

try {
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.wl-wrap', { timeout: 15000 });
  await sleep(800);

  // ---- 1. the old save becomes the first list
  check('an old single-list save opens as one list named "Watchlist", in the same order', same(await order(), LEGACY) && (await title()) === 'Watchlist' && (await count()) === '5', JSON.stringify(await order()));
  check('every symbol row has a drag handle and an options button', await page.evaluate(() => [...document.querySelectorAll('.wl-wrap[data-wl-id]')].every((e) => e.querySelector('.grip') && e.querySelector('.more'))));

  // ---- 2. delete / add
  await page.hover(sel('NSE:TCS'));
  await page.click(sel('NSE:TCS') + ' > .x');
  await sleep(200);
  check('× removes a symbol', same(await order(), ['NSE:RELIANCE', 'NSE:INFY', 'BINANCE:BTCUSDT', 'SIM:DEMO']), JSON.stringify(await order()));
  let s = await stored();
  check('saving converts to the new format (lists, no old watchlist field)', Array.isArray(s.lists) && s.lists.length === 1 && s.watchlist === undefined && typeof s.activeList === 'string');
  await page.hover(sel('SIM:DEMO'));
  await page.click(sel('SIM:DEMO') + ' > .x');
  await sleep(200);
  await addViaSearch('demo');
  check('+ opens search; choosing a symbol adds it at the end', same(await order(), ['NSE:RELIANCE', 'NSE:INFY', 'BINANCE:BTCUSDT', 'SIM:DEMO']) && /Added to Watchlist/.test(await toastText()), (await toastText()) + ' ' + JSON.stringify(await order()));
  await addViaSearch('demo');
  check('choosing one that is already there does not add it twice and says so', (await order()).filter((x) => x === 'SIM:DEMO').length === 1 && /Already in Watchlist/.test(await toastText()), await toastText());

  // ---- 3. reorder from the options menu
  await openRowMenu('NSE:INFY');
  check('the options menu offers Move up / down / top / bottom, Flag, Remove', (await menuHas('Move up')) && (await menuHas('Move down')) && (await menuHas('Move to top')) && (await menuHas('Move to bottom')) && (await menuHas('Remove from list')));
  const adj = await page.evaluate(() => { const p = document.querySelector('.popover').getBoundingClientRect(); const m = document.querySelector('.wl-wrap[data-wl-id="NSE:INFY"] > .more').getBoundingClientRect(); return { below: p.top >= m.bottom - 1 && p.top <= m.bottom + 40, above: p.bottom <= m.top + 1 && p.bottom >= m.top - 40, overlapsX: p.left <= m.right + 1 && p.right >= m.left - 1, p: [Math.round(p.left), Math.round(p.top), Math.round(p.right), Math.round(p.bottom)], m: [Math.round(m.left), Math.round(m.top), Math.round(m.right), Math.round(m.bottom)] }; });
  check('a menu opens right next to the button that opened it (not somewhere else on the page)', (adj.below || adj.above) && adj.overlapsX, JSON.stringify(adj));
  await shot('watchlist-rowmenu.png');
  await clickMenu('Move up');
  check('Move up', same(await order(), ['NSE:INFY', 'NSE:RELIANCE', 'BINANCE:BTCUSDT', 'SIM:DEMO']), JSON.stringify(await order()));
  await openRowMenu('NSE:INFY'); await clickMenu('Move down');
  check('Move down', same(await order(), ['NSE:RELIANCE', 'NSE:INFY', 'BINANCE:BTCUSDT', 'SIM:DEMO']));
  await openRowMenu('BINANCE:BTCUSDT'); await clickMenu('Move to top');
  check('Move to top', same(await order(), ['BINANCE:BTCUSDT', 'NSE:RELIANCE', 'NSE:INFY', 'SIM:DEMO']));
  await openRowMenu('NSE:RELIANCE'); await clickMenu('Move to bottom');
  check('Move to bottom', same(await order(), ['BINANCE:BTCUSDT', 'NSE:INFY', 'SIM:DEMO', 'NSE:RELIANCE']));

  // ---- 4. keyboard
  await page.focus(sel('NSE:INFY') + ' .wl-row');
  await page.keyboard.down('Alt'); await page.keyboard.press('ArrowUp'); await page.keyboard.up('Alt');
  await sleep(200);
  check('Alt + ↑ moves the focused row up', same(await order(), ['NSE:INFY', 'BINANCE:BTCUSDT', 'SIM:DEMO', 'NSE:RELIANCE']), JSON.stringify(await order()));
  check('…and keeps the keyboard focus on that row', await page.evaluate(() => document.activeElement?.closest('.wl-wrap')?.dataset.wlId === 'NSE:INFY'));
  await page.keyboard.down('Alt'); await page.keyboard.press('ArrowDown'); await page.keyboard.up('Alt');
  await sleep(200);
  check('Alt + ↓ moves it back down', same(await order(), ['BINANCE:BTCUSDT', 'NSE:INFY', 'SIM:DEMO', 'NSE:RELIANCE']));

  // ---- 5. drag and drop
  let mid = await drag('BINANCE:BTCUSDT', 'NSE:RELIANCE');
  check('while dragging, the row is dimmed and a drop line shows', mid.dragging && mid.indicator, JSON.stringify(mid));
  check('dragging a row down onto another moves it there', same(await order(), ['NSE:INFY', 'SIM:DEMO', 'NSE:RELIANCE', 'BINANCE:BTCUSDT']), JSON.stringify(await order()));
  await drag('NSE:RELIANCE', 'NSE:INFY');
  check('dragging a row up moves it above', same(await order(), ['NSE:RELIANCE', 'NSE:INFY', 'SIM:DEMO', 'BINANCE:BTCUSDT']), JSON.stringify(await order()));
  await page.hover(sel('NSE:INFY'));
  const g = await (await page.$(sel('NSE:INFY') + ' > .grip')).boundingBox();
  await page.mouse.move(g.x + 5, g.y + 5); await page.mouse.down(); await page.mouse.up();
  await sleep(150);
  check('pressing the handle without moving changes nothing', same(await order(), ['NSE:RELIANCE', 'NSE:INFY', 'SIM:DEMO', 'BINANCE:BTCUSDT']) && !(await page.$('.wl-wrap.dragging')));

  // ---- 6. flags
  await openRowMenu('NSE:INFY');
  await page.click('.flag-pick[data-flag="red"]');
  await sleep(200);
  check('a flag colour shows as a dot on the row', same(await flags(), { 'NSE:INFY': 'red' }), JSON.stringify(await flags()));
  await openRowMenu('NSE:INFY');
  check('the chosen colour is marked in the menu', await page.$eval('.flag-pick[data-flag="red"]', (e) => e.classList.contains('on')));
  await page.click('.flag-pick[data-flag="red"]');
  await sleep(200);
  check('choosing the same colour again clears it', same(await flags(), {}));
  await openRowMenu('BINANCE:BTCUSDT'); await page.click('.flag-pick[data-flag="red"]'); await sleep(150);
  await openRowMenu('SIM:DEMO'); await page.click('.flag-pick[data-flag="blue"]'); await sleep(150);
  check('several flags at once', same(await flags(), { 'BINANCE:BTCUSDT': 'red', 'SIM:DEMO': 'blue' }), JSON.stringify(await flags()) + ' ' + JSON.stringify(await order()));
  await openRowMenu('SIM:DEMO'); await page.click('.flag-pick.none'); await sleep(150);
  await openRowMenu('SIM:DEMO'); await page.click('.flag-pick[data-flag="blue"]'); await sleep(150);

  // ---- 7. sort
  await openListMenu(); await clickMenu('Symbol A');
  check('Sort Symbol A → Z (by ticker)', same(await order(), ['BINANCE:BTCUSDT', 'SIM:DEMO', 'NSE:INFY', 'NSE:RELIANCE']), JSON.stringify(await order()));
  await openListMenu(); await clickMenu('Symbol Z');
  check('Sort Symbol Z → A', same(await order(), ['NSE:RELIANCE', 'NSE:INFY', 'SIM:DEMO', 'BINANCE:BTCUSDT']), JSON.stringify(await order()));
  await openListMenu(); await clickMenu('Flagged first');
  check('Sort flagged first (red, then blue, then the rest)', same((await order()).slice(0, 2), ['BINANCE:BTCUSDT', 'SIM:DEMO']), JSON.stringify(await order()));
  await openListMenu(); await clickMenu('Change % high');
  const byChange = await order();
  check('Sort by change keeps every symbol (symbols with a price first)', byChange.length === 4 && byChange[0] === 'SIM:DEMO', JSON.stringify(byChange));
  await openListMenu(); await clickMenu('Symbol A'); // → BTC, DEMO, INFY, RELIANCE

  // ---- 8. persistence of order and flags
  const before = { order: await order(), flags: await flags() };
  await sleep(600);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.wl-wrap');
  await sleep(500);
  check('after a reload the order and the flags are exactly as left', same(await order(), before.order) && same(await flags(), before.flags), JSON.stringify(await order()) + JSON.stringify(await flags()));

  // ---- 9. sections
  await openListMenu(); await clickMenu('Add section');
  await page.waitForSelector('.wl-edit input');
  await page.type('.wl-edit input', 'Indices');
  await page.keyboard.press('Enter');
  await sleep(200);
  check('Add section appends a header', same((await order()).slice(-1), ['#Indices']) && !(await page.$('.wl-edit')), JSON.stringify(await order()));
  await openRowMenu('BINANCE:BTCUSDT'); await clickMenu('Move to bottom');
  check('a symbol moved below a header sits in that section', same((await order()).slice(-2), ['#Indices', 'BINANCE:BTCUSDT']), JSON.stringify(await order()));
  await page.click('button[aria-label="Collapse section Indices"]');
  await sleep(200);
  check('collapsing a section hides its symbols (and their price feeds)', !(await page.$(sel('BINANCE:BTCUSDT'))) && (await page.$eval('[aria-label="Expand section Indices"]', (e) => e.getAttribute('aria-expanded'))) === 'false');
  s = await stored();
  check('the collapsed state is saved', s.lists[0].items.some((i) => i.kind === 'sec' && i.collapsed === true));
  await page.reload({ waitUntil: 'load' }); await page.waitForSelector('.wl-wrap'); await sleep(400);
  check('…and survives a reload', !(await page.$(sel('BINANCE:BTCUSDT'))) && !!(await page.$('[aria-label="Expand section Indices"]')));
  await page.click('button[aria-label="Expand section Indices"]'); await sleep(200);
  check('expanding shows them again', !!(await page.$(sel('BINANCE:BTCUSDT'))));
  await openRowMenu('#Indices'); await clickMenu('Rename section');
  await page.waitForSelector('.wl-edit input');
  check('rename opens with the current name', (await page.$eval('.wl-edit input', (e) => e.value)) === 'Indices');
  await typeInto('.wl-edit input', 'Crypto');
  await page.keyboard.press('Enter'); await sleep(200);
  check('Rename section', same((await order()).slice(-2), ['#Crypto', 'BINANCE:BTCUSDT']), JSON.stringify(await order()));
  await openListMenu(); await clickMenu('Add section');
  await page.waitForSelector('.wl-edit input'); await page.type('.wl-edit input', 'Stocks'); await page.keyboard.press('Enter'); await sleep(200);
  await openRowMenu('#Stocks'); await clickMenu('Move section up');
  check('Move section up swaps whole sections', same((await order()).slice(-3), ['#Stocks', '#Crypto', 'BINANCE:BTCUSDT']), JSON.stringify(await order()));
  await openRowMenu('#Stocks'); await clickMenu('Move section down');
  check('Move section down', same((await order()).slice(-3), ['#Crypto', 'BINANCE:BTCUSDT', '#Stocks']), JSON.stringify(await order()));
  await drag('#Stocks', 'SIM:DEMO');
  check('a section header can be dragged too', (await order()).indexOf('#Stocks') < (await order()).indexOf('#Crypto'), JSON.stringify(await order()));
  await shot('watchlist-sections.png');
  await openRowMenu('#Stocks'); await clickMenu('Delete section');
  await openRowMenu('#Crypto'); await clickMenu('Delete section');
  check('deleting a section keeps its symbols', (await order()).length === 4 && !(await order()).some((x) => x.startsWith('#')), JSON.stringify(await order()));
  await openListMenu(); await clickMenu('Symbol A');

  // ---- 10. several lists
  const main = await order();
  await openListMenu(); await clickMenu('New list');
  await page.waitForSelector('.wl-edit input');
  await page.type('.wl-edit input', 'Tech');
  await page.keyboard.press('Enter'); await sleep(250);
  check('New list is created, empty, and shown at once', (await title()) === 'Tech' && (await order()).length === 0 && /empty/.test(await page.$eval('.wl .empty', (e) => e.textContent)), await title());
  await addViaSearch('demo');
  check('adding goes to the list being shown', same(await order(), ['SIM:DEMO']) && (await count()) === '1');
  await openListMenu();
  const menuLists = await page.evaluate(() => [...document.querySelectorAll('.menu-item')].slice(0, 2).map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  check('the list menu shows every list with its symbol count', same(menuLists, ['Watchlist 4', 'Tech 1']), JSON.stringify(menuLists));
  await clickMenu('Watchlist');
  check('switching lists shows that list', (await title()) === 'Watchlist' && same(await order(), main), JSON.stringify(await order()));
  await openRowMenu('NSE:INFY'); await clickMenu('Tech');
  check('Copy to list adds it to the other list and keeps it here', /Copied to Tech/.test(await toastText()) && (await order()).includes('NSE:INFY'), await toastText());
  await openListMenu(); await clickMenu('Tech');
  check('the copy is in the other list', same(await order(), ['SIM:DEMO', 'NSE:INFY']), JSON.stringify(await order()));
  await openListMenu(); await clickMenu('Rename list');
  await page.waitForSelector('.wl-edit input');
  await typeInto('.wl-edit input', 'Tech stocks');
  await page.keyboard.press('Enter'); await sleep(200);
  check('Rename list', (await title()) === 'Tech stocks');
  await shot('watchlist-lists.png');
  await openListMenu(); await clickMenu('Delete list');
  check('Delete list asks first, naming the list', /Delete “Tech stocks”/.test(await page.$eval('.wl-edit', (e) => e.innerText)));
  await page.evaluate(() => [...document.querySelectorAll('.wl-edit .btn')].find((b) => b.textContent.trim() === 'Cancel').click()); await sleep(150);
  check('Cancel keeps it', (await title()) === 'Tech stocks');
  await openListMenu(); await clickMenu('Delete list');
  await page.evaluate(() => [...document.querySelectorAll('.wl-edit .btn')].find((b) => b.textContent.trim() === 'Delete').click()); await sleep(250);
  check('Delete removes the list and falls back to the other one', (await title()) === 'Watchlist' && same(await order(), main), await title());
  await openListMenu();
  check('the last remaining list cannot be deleted (no Delete option)', !(await menuHas('Delete list')));
  await closeMenus();

  // ---- 11. import / export
  await openListMenu(); await clickMenu('Import / export');
  await page.waitForSelector('.wl-ie textarea');
  const exported = await page.$eval('.wl-ie textarea', (e) => e.value);
  check('export shows the list as text, comma-separated', main.every((id) => exported.includes(id)) && exported.includes(','), exported.replace(/\n/g, '|'));
  await setValue('.wl-ie textarea', 'NSE:WIPRO, nse:sbin\njunk, NASDAQ:AAPL');
  await page.evaluate(() => [...document.querySelectorAll('.wl-ie-actions .btn')].find((b) => b.textContent.trim() === 'As a new list').click());
  await sleep(300);
  check('"As a new list" makes a list from pasted text, skipping what it cannot use', (await title()) === 'Imported' && same(await order(), ['NSE:WIPRO', 'NSE:SBIN']), JSON.stringify(await order()));
  const t = await toastText();
  check('and tells you what was skipped', /2 added/.test(t) && /2 not recognised/.test(t) && /junk/.test(t), t);
  await openListMenu(); await clickMenu('Import / export');
  await page.waitForSelector('.wl-ie textarea');
  await setValue('.wl-ie textarea', '###Banks,NSE:HDFCBANK,NSE:WIPRO');
  await page.evaluate(() => [...document.querySelectorAll('.wl-ie-actions .btn')].find((b) => b.textContent.trim() === 'Add to this list').click());
  await sleep(300);
  check('"Add to this list" appends sections and symbols, without duplicating', same(await order(), ['NSE:WIPRO', 'NSE:SBIN', '#Banks', 'NSE:HDFCBANK']) && /1 already there/.test(await toastText()), JSON.stringify(await order()) + (await toastText()));
  await openListMenu(); await clickMenu('Import / export');
  await page.waitForSelector('.wl-ie textarea');
  check('export writes sections as ###Name', (await page.$eval('.wl-ie textarea', (e) => e.value)).includes('###Banks'));
  await page.evaluate(() => [...document.querySelectorAll('.wl-ie-actions .btn')].find((b) => b.textContent.trim() === 'Close').click());
  await sleep(150);

  // ---- 12. limits
  await openListMenu(); await clickMenu('Import / export');
  await page.waitForSelector('.wl-ie textarea');
  await setValue('.wl-ie textarea', Array.from({ length: 120 }, (_, i) => `NSE:SYM${i}`).join(','));
  await page.evaluate(() => [...document.querySelectorAll('.wl-ie-actions .btn')].find((b) => b.textContent.trim() === 'As a new list').click());
  await sleep(600);
  check('a list holds at most 100 symbols; the rest are reported', (await count()) === '100' && /20 over the 100-symbol limit/.test(await toastText()), (await count()) + ' ' + (await toastText()));
  await addViaSearch('demo');
  check('adding to a full list says it is full', /Watchlist is full/.test(await toastText()), await toastText());
  await shot('watchlist-full.png');

  // ---- 13. final persistence
  const names = async () => (await stored()).lists.map((l) => l.name);
  const lastActive = await title();
  await page.reload({ waitUntil: 'load' }); await page.waitForSelector('.wl-wrap'); await sleep(600);
  check('after a reload the lists, their names and the active list are kept', same(await names(), ['Watchlist', 'Imported', 'Imported']) && (await title()) === lastActive && (await count()) === '100', JSON.stringify(await names()) + ' ' + (await title()));

  // ---- 14. a phone: touch screen, narrow, no hover
  await page.emulate(KnownDevices['iPhone 13']);
  await page.reload({ waitUntil: 'load' });
  await sleep(800);
  const touch = await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches);
  const opened = await page.evaluate(() => { const b = [...document.querySelectorAll('.bottom-nav button')].find((x) => /watch/i.test(x.textContent)); if (!b) return false; b.click(); return true; });
  await sleep(500);
  check('emulated phone: touch screen, and the Watch tab opens the list', touch && opened && !!(await page.$('.wl-title')), JSON.stringify({ touch, opened }));
  const vis = await page.evaluate(() => { const w = document.querySelector('.wl-wrap[data-wl-id]'); if (!w) return null; const d = (q) => getComputedStyle(w.querySelector(q)).display; return { more: d('.more'), x: d('.x'), grip: parseFloat(getComputedStyle(w.querySelector('.grip')).opacity) }; });
  check('on touch the options button is always visible and the hover-only × is hidden', !!vis && vis.more !== 'none' && vis.x === 'none' && vis.grip >= 0.7, JSON.stringify(vis));
  const firstId = (await order())[0];
  await page.tap(sel(firstId) + ' > .more');
  await sleep(250);
  check('tapping options opens the menu with Remove (removal moves into it on touch)', await menuHas('Remove from list') && await menuHas('Move up'));
  const pr0 = await page.evaluate((id) => { const r = document.querySelector('.popover').getBoundingClientRect(); const m = document.querySelector(`[data-wl-id="${id}"] > .more`).getBoundingClientRect(); const vv = window.visualViewport; return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight, more: [Math.round(m.top), Math.round(m.bottom)], scrollY, vv: [vv.offsetTop, vv.pageTop, vv.height, vv.scale], docH: document.documentElement.scrollHeight, popH: r.height, pops: [...document.querySelectorAll('.popover')].map((p) => [p.getAttribute('style'), p.parentElement?.className, p.innerText.slice(0, 30).replace(/\n/g, '|')]), chain: (() => { const out = []; for (let e = document.querySelector('.popover').parentElement; e; e = e.parentElement) { const c = getComputedStyle(e); if (c.transform !== 'none' || c.filter !== 'none' || c.perspective !== 'none' || c.contain !== 'none' || c.willChange !== 'auto' || c.containerType !== 'normal') out.push(e.tagName + '.' + e.className + ' tf=' + c.transform + ' ct=' + c.containerType + ' contain=' + c.contain + ' wc=' + c.willChange); } return out; })() }; }, firstId);
  check('that menu fits on the screen', pr0.l >= 0 && pr0.r <= pr0.w && pr0.t >= 0 && pr0.b <= pr0.h, JSON.stringify(pr0));
  await page.screenshot({ path: path.join(out, 'watchlist-phone.png') });
  await closeMenus();
  await page.tap('.wl-title'); await sleep(250);
  check('on the phone the list menu opens and fits the screen too', await menuHas('New list') && await page.evaluate(() => { const r = document.querySelector('.popover').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }));
  await closeMenus();

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  results.push(false);
  console.log('FAIL  unexpected error:', e?.stack ?? e);
  await page.screenshot({ path: path.join(out, 'watchlist-error.png') }).catch(() => {});
} finally {
  await browser.close().catch(() => {});
  server.close();
  const bad = results.filter((r) => !r).length;
  console.log(`\n${results.length - bad}/${results.length} checks passed`);
  process.exit(bad ? 1 : 0);
}
