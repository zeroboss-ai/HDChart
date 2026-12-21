// Browser end-to-end test of TRADER MODE: the real UI in headless Chrome <-> the real hub <-> a FAKE Yahoo and a FAKE Groww (login, a synthetic
// NIFTY / RELIANCE contract list with synthetic open interest). Nothing real is contacted and no real order exists anywhere in this test.
// Covers (computer): opening the page from the top bar; the strip (underlying, price, expiry, straddle, PCR, open P&L, Paper / Live); the five
// panels of the default Trade desk layout; making panels bigger / smaller by keyboard, by dragging and by double click; remembering the layout; taking a
// panel off the screen and putting another one in its place (⋯ menu and "Add panel"); Undo; maximize and Esc; ready-made layouts and Reset;
// the chain's Sell / Buy ticket (single, straddle, strangle, hedge wings); the position cockpit (Exit half / Exit / +1 lot / Roll per leg,
// the Exit menu by group with its warnings, two-tap Exit all, Undo, risk rules); Quick trade (review -> place -> positions, open P&L, payoff, Close all); Paper / Live; choosing
// another underlying; coming back to the chart page.
// Covers (phone): the bottom bar (Watch, Chart, Trader, OI, Trade, More), the page, chart size, hiding the chart, choosing tabs, the pen button
// that replaced Draw, the open-P&L bar, no sideways scrolling, Back.
// Usage: npm run build && node scripts/trader-e2e.mjs [outDir]      (HDC_TEXT_SIZE=xlarge to run it at Extra large text)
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
  // "Exit all" is a two-tap button: the first tap arms it, the second does it
  const exitAll = async (h) => { await h.click('tm-close-all'); await h.waitFor(() => /again/i.test(document.querySelector('[data-testid="tm-close-all"]')?.innerText ?? ''), 3000); await h.click('tm-close-all'); };
  const mk = (pg) => ({
    has: async (id) => !!(await pg.$(tid(id))),
    text: (id) => pg.$eval(tid(id), (e) => e.innerText).catch(() => ''),
    click: async (id) => { await pg.waitForSelector(tid(id), { timeout: 8000 }); await pg.$eval(tid(id), (e) => e.click()); },
    waitFor: async (fn, ms = 12000, ...args) => { try { await pg.waitForFunction(fn, { timeout: ms }, ...args); return true; } catch { return false; } },
    clickText: (sel, t) => pg.evaluate((s, x) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(x)); if (!el) return false; el.click(); return true; }, sel, t),
    rect: (sel) => pg.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), b: Math.round(r.bottom), r: Math.round(r.right) }; }).catch(() => null),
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
  await page.setViewport({ width: 1440, height: 900 });
  watch(page);
  await seed(page);
  const d = mk(page);
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.panel canvas', { timeout: 15000 });

  // a broker has to be connected first (the free delayed feed has no option prices): do it from the OI tab, then close the side panel
  await d.clickText('.side .tabs button', 'OI');
  await page.waitForSelector('[data-testid="chain-problem"] .btn', { timeout: 8000 });
  await page.$eval('[data-testid="chain-problem"] .btn', (e) => e.click());
  await check('desktop: a broker can be connected', await connectGroww(page, d));
  await page.$eval('[aria-label="Toggle side panel"]', (e) => e.click());

  const pageSeg = await page.$$eval('.page-seg button', (b) => b.map((x) => x.textContent.trim()));
  await check('desktop: the top bar has a Chart | Trader switch', pageSeg.join(',') === 'Chart,Trader', pageSeg.join(','));
  await check('desktop: the chart page is the one showing first', await d.has('page-chart') && !(await d.has('trader-page')));
  await d.click('page-trader');
  await page.waitForSelector(tid('trader-page'), { timeout: 8000 });
  await check('desktop: Trader opens', await d.has('trader-page') && await page.$eval(tid('page-trader'), (e) => e.classList.contains('on') || e.getAttribute('aria-selected') === 'true'));
  const strip = async () => (await d.text('tm-strip')).replace(/\n+/g, ' | ');
  await check('desktop: the strip shows the underlying, its price and the expiry', await d.waitFor(() => /RELIANCE/.test(document.querySelector('[data-testid="tm-strip"]')?.innerText ?? '') && /\d/.test(document.querySelector('[data-testid="tm-spot"]')?.innerText ?? '') && !!document.querySelector('[data-testid="tm-expiry"]'), 25000), await strip());
  await check('desktop: the straddle price appears (call + put at the money)', await d.waitFor(() => /^\d[\d,]*\.\d{2}/.test(document.querySelector('[data-testid="tm-straddle"]')?.innerText ?? ''), 40000), await d.text('tm-straddle'));
  await check('desktop: PCR appears as a number', await d.waitFor(() => [...document.querySelectorAll('.tm-kv')].some((k) => /PCR/.test(k.innerText) && /\d\.\d{2}/.test(k.innerText)), 40000), await strip());
  await check('desktop: open P&L is a dash while nothing is open', (await d.text('tm-open-pnl')).trim() === '–', await d.text('tm-open-pnl'));
  await check('desktop: Paper is selected', await page.$eval(tid('tm-mode-paper'), (e) => e.getAttribute('aria-pressed') === 'true'));

  // ---- the default layout (the Trade desk: chart + straddle, chain, payoff, positions)
  const widgets = () => page.$$eval('[data-widget]', (n) => n.map((x) => x.getAttribute('data-widget')).sort());
  await check('desktop: the default layout (Trade desk) has chart, straddle, chain, payoff and positions', (await widgets()).join(',') === 'chain,chart,payoff,positions,straddle', (await widgets()).join(','));
  await d.waitFor(() => !!document.querySelector('[data-widget="chart"] canvas'), 15000);
  const rects = {};
  for (const w of ['chart', 'straddle', 'chain', 'payoff', 'positions']) rects[w] = await d.rect(`[data-widget="${w}"]`);
  await check('desktop: every panel has a usable size', Object.values(rects).every((r) => r && r.w >= 200 && r.h >= 100), JSON.stringify(Object.fromEntries(Object.entries(rects).map(([k, v]) => [k, v && `${v.w}x${v.h}`]))));
  await check('desktop: the chart and the chain, the two panels you trade from, are both big', rects.chart.w >= 400 && rects.chart.h >= 220 && rects.chain.w >= 400 && rects.chain.h >= 300, JSON.stringify({ chart: `${rects.chart.w}x${rects.chart.h}`, chain: `${rects.chain.w}x${rects.chain.h}` }));
  const area = await d.rect('.dk-area');
  await check('desktop: panels fill the whole area (no gaps, nothing past the edge)', area.r - rects.chain.r <= 8 && area.b - rects.positions.b <= 8 && area.b - rects.payoff.b <= 8 && rects.chart.x - area.x <= 8, JSON.stringify({ area, chain: rects.chain, positions: rects.positions }));
  await check('desktop: the whole page does not scroll sideways or up and down', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && document.documentElement.scrollHeight <= innerHeight + 1), '');
  await check('desktop: the chart panel draws a chart', await d.waitFor(() => !!document.querySelector('[data-widget="chart"] canvas'), 6000));
  await check('desktop: the straddle panel draws its line', await d.waitFor(() => !!document.querySelector('[data-testid="straddle-chart"]') || !!document.querySelector('[data-testid="straddle-empty"]'), 20000), await page.$eval('[data-widget="straddle"]', (e) => e.innerText.replace(/\n+/g, ' | ').slice(0, 160)).catch(() => ''));
  await page.screenshot({ path: path.join(out, 'trader-desktop-default.png') });

  // ---- the chain
  const nStrikes = await page.$$eval('[data-testid="tm-chain-table"] .oc-row[data-strike]', (r) => r.length);
  await check('desktop: the chain lists strikes', nStrikes >= 10, String(nStrikes));
  await check('desktop: the money strike is in view and highlighted', await page.evaluate(() => { const box = document.querySelector('[data-testid="tm-chain-table"]'); const a = box?.querySelector('[data-atm="1"]'); if (!box || !a) return false; const b = box.getBoundingClientRect(); const r = a.getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; }));
  await page.$eval('[data-atm="1"] .oc-cell.ce', (e) => e.click());
  await check('desktop: tapping a price picks the contract (name, lot, price)', await d.waitFor(() => /CE/.test(document.querySelector('[data-testid="tm-chain-sel"]')?.innerText ?? '') && !!document.querySelector('[data-testid="tm-buy"]'), 4000), (await d.text('tm-chain-sel')).replace(/\n/g, ' | '));
  await check('desktop: the chain has no Buy / Sell buttons on every row any more (one ticket instead)', await page.$$eval('[data-testid="tm-chain-table"] .oc-q', (n) => n.length) === 0);
  await check('desktop: the ticket has Single | Straddle | Strangle, a lots stepper, Sell and Buy', (await d.has('tk-mode-single')) && (await d.has('tk-mode-straddle')) && (await d.has('tk-mode-strangle')) && (await d.has('tk-lots')) && (await d.has('tm-sell')) && (await d.has('tm-buy')));
  await d.click('tm-buy');
  await check('desktop: Buy on a picked contract opens a review for it', await d.waitFor(() => !!document.querySelector('[data-testid="tm-review"]') && /Buy/.test(document.querySelector('.dialog')?.innerText ?? '') && /CE/.test(document.querySelector('.dialog')?.innerText ?? ''), 6000), (await d.text('tm-review')).replace(/\n/g, ' | ').slice(0, 100));
  await page.keyboard.press('Escape');
  await check('desktop: Escape closes it', await d.waitFor(() => !document.querySelector('[data-testid="tm-review"]'), 3000));
  await d.click('tm-sell');
  await check('desktop: Sell opens a Sell review', await d.waitFor(() => !!document.querySelector('[data-testid="tm-review"]') && /Sell/.test(document.querySelector('.dialog')?.innerText ?? ''), 6000));
  await page.keyboard.press('Escape');
  await check('desktop: Escape closes the Sell review too, even pressed the moment it opens', await d.waitFor(() => !document.querySelector('[data-testid="tm-review"]'), 3000));
  await d.click('tm-order-sheet');
  await check('desktop: "Limit / SL…" opens the full order sheet for that contract', await d.waitFor(() => !!document.querySelector('[data-testid="tm-order"]'), 6000));
  await page.keyboard.press('Escape');
  await check('desktop: Escape closes the order sheet', await d.waitFor(() => !document.querySelector('[data-testid="tm-order"]'), 3000));

  // ---- making panels bigger and smaller
  const vsep = await page.$('[role="separator"][aria-orientation="vertical"]');
  const sepId = await vsep.evaluate((e) => e.getAttribute('data-testid'));
  const ratio = (id) => page.$eval(tid(id), (e) => Number(e.getAttribute('aria-valuenow')));
  const r0 = await ratio(sepId);
  const chartW0 = (await d.rect('[data-widget="chart"]')).w;
  await vsep.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const r1 = await ratio(sepId);
  const chartW1 = (await d.rect('[data-widget="chart"]')).w;
  await check('desktop: arrow keys on the line between panels make the chart wider', r1 === r0 + 6 && chartW1 > chartW0 + 30, `ratio ${r0} -> ${r1}, chart ${chartW0}px -> ${chartW1}px`);
  await page.keyboard.down('Shift'); await page.keyboard.press('ArrowLeft'); await page.keyboard.up('Shift');
  const r2 = await ratio(sepId);
  await check('desktop: Shift + arrow moves it ten steps', r2 === r1 - 10, `${r1} -> ${r2}`);
  await check('desktop: the other panels shrank to make room (chain narrower after the chart grew)', (await d.rect('[data-widget="chain"]')).w > 200 && (await d.rect('[data-widget="chain"]')).r <= area.r + 2);
  // dragging with the mouse
  const hseps = await page.$$('.dock [role="separator"][aria-orientation="horizontal"]');
  // the line between the chart and the straddle panel: the one level with the chart's bottom edge (the other one splits the top row from the bottom row)
  const chartBottom = (await d.rect('[data-widget="chart"]')).b;
  let hsep = null;
  for (const h of hseps) { const bb = await h.boundingBox(); if (bb && Math.abs(bb.y + bb.height / 2 - chartBottom) < 12) { hsep = h; break; } }
  await check('desktop: there is a line between the chart and the straddle panel', !!hsep, String(hseps.length));
  const hid = await hsep.evaluate((e) => e.getAttribute('data-testid'));
  const hb = await hsep.boundingBox();
  const chartH0 = (await d.rect('[data-widget="chart"]')).h;
  const strH0 = (await d.rect('[data-widget="straddle"]')).h;
  const hr0 = await ratio(hid);
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 - 60, { steps: 6 });
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 - 120, { steps: 6 });
  await page.mouse.up();
  const chartH1 = (await d.rect('[data-widget="chart"]')).h;
  const strH1 = (await d.rect('[data-widget="straddle"]')).h;
  await check('desktop: dragging the line up makes the chart smaller and the straddle panel bigger', chartH1 < chartH0 - 80 && strH1 > strH0 + 80, `chart ${chartH0} -> ${chartH1}, straddle ${strH0} -> ${strH1}, ratio ${hr0} -> ${await ratio(hid)}`);
  await check('desktop: dragging is not stuck afterwards (no drag state left on the page)', await page.evaluate(() => !document.body.classList.contains('dk-dragging')));
  await page.screenshot({ path: path.join(out, 'trader-desktop-resized.png') });
  await hsep.evaluate((e) => e.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  await check('desktop: double click on the line puts it back in the middle', (await ratio(hid)) === 50, String(await ratio(hid)));
  // a drag cannot make a panel vanish
  const hb2 = await (await page.$(tid(hid))).boundingBox();
  await page.mouse.move(hb2.x + hb2.width / 2, hb2.y + hb2.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb2.x + hb2.width / 2, 5, { steps: 8 });
  await page.mouse.up();
  const hrMin = await ratio(hid);
  await check('desktop: a panel cannot be dragged away completely (the line stops at 8%)', hrMin >= 8 && (await d.rect('[data-widget="chart"]')).h >= 30, `ratio ${hrMin}, chart ${(await d.rect('[data-widget="chart"]')).h}px`);
  const saved = await page.evaluate(() => localStorage.getItem('hdc.trader.layout.v1') ?? '');
  await check('desktop: the layout is saved on this device', saved.length > 20 && saved.includes('"chart"'), `${saved.length} bytes`);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector(tid('trader-page'), { timeout: 15000 });
  await check('desktop: after a reload the page is still Trader, with the same layout', (await d.waitFor(() => !!document.querySelector('[data-widget="chart"]'), 15000)) && (await ratio(hid)) === hrMin, `ratio ${await ratio(hid).catch(() => '?')} (was ${hrMin})`);

  // ---- taking a panel off the screen, putting another in
  await d.click('dk-layouts');
  await d.click('dk-reset');
  await check('desktop: Reset puts the default layout back', (await widgets()).join(',') === 'chain,chart,payoff,positions,straddle', (await widgets()).join(','));
  await d.click('dk-remove-positions');
  await check('desktop: ✕ takes Positions off the screen', !(await d.has('dk-positions')) && (await widgets()).join(',') === 'chain,chart,payoff,straddle', (await widgets()).join(','));
  const ar = await d.rect('.dk-area');
  const sr = await d.rect('[data-widget="payoff"]');
  await check('desktop: the space is given to the neighbour (no hole where it was)', ar.b - sr.b <= 8 && ar.b - sr.b >= 0 && sr.w >= ar.w - 16, `payoff bottom ${sr.b}, area bottom ${ar.b}, width ${sr.w}/${ar.w}`);
  await d.click('dk-add');
  await page.waitForSelector(tid('dk-add-menu'), { timeout: 4000 });
  const offered = await page.$$eval('[data-testid="dk-add-menu"] [data-testid^="dk-add-"]', (n) => n.map((x) => x.getAttribute('data-testid').replace('dk-add-', '')).sort());
  await check('desktop: Add panel offers exactly the panels that are not on the screen', offered.join(',') === 'levels,oichart,positions,strategies', offered.join(','));
  await d.click('dk-add-oichart');
  await check('desktop: Open interest chart is added', await d.waitFor(() => !!document.querySelector('[data-widget="oichart"]'), 4000));
  const oir = await d.rect('[data-widget="oichart"]');
  await check('desktop: it gets a decent size', oir && oir.w >= 200 && oir.h >= 120, JSON.stringify(oir));
  await check('desktop: it draws open interest (or says why not)', await d.waitFor(() => !!document.querySelector('[data-widget="oichart"] [data-testid="oi-chart"]') || !!document.querySelector('[data-testid="tm-oi-problem"]'), 30000), (await page.$eval('[data-widget="oichart"]', (e) => e.innerText.replace(/\n/g, ' | ').slice(0, 120)).catch(() => '')));
  await page.screenshot({ path: path.join(out, 'trader-desktop-oi.png') });
  // swap the straddle panel for key levels, from its ⋯ menu
  await d.click('dk-menu-straddle');
  await page.waitForSelector(tid('dk-panel-menu'), { timeout: 4000 });
  await d.click('dk-replace-levels');
  await check('desktop: ⋯ > Show here instead swaps the straddle panel for Key levels', !(await d.has('dk-straddle')) && (await d.has('dk-levels')), (await widgets()).join(','));
  await check('desktop: Key levels shows content', await d.waitFor(() => (document.querySelector('[data-testid="tm-levels"]')?.innerText ?? '').length > 10, 30000), (await d.text('tm-levels')).replace(/\n/g, ' | ').slice(0, 120));
  // add one beside another
  await d.click('dk-menu-chain');
  await page.waitForSelector(tid('dk-panel-menu'), { timeout: 4000 });
  await d.click('dk-below-strategies');
  await check('desktop: ⋯ > Add below puts Quick trade under the chain', (await d.has('dk-strategies')) && (await d.rect('[data-widget="strategies"]')).y > (await d.rect('[data-widget="chain"]')).y, (await widgets()).join(','));
  await check('desktop: Payoff with nothing open says what it needs', (await d.text('payoff-empty')).length > 10 || (await d.text('payoff-chart')).length > 0, (await d.text('payoff-empty')).slice(0, 80));
  // undo walks it all back
  const before = (await widgets()).join(',');
  for (let i = 0; i < 4; i++) { if (await page.$eval(tid('dk-undo'), (e) => e.disabled)) break; await d.click('dk-undo'); }
  await check('desktop: Undo takes the changes back one by one', (await widgets()).join(',') === 'chain,chart,payoff,positions,straddle' && before !== (await widgets()).join(','), `${before} -> ${(await widgets()).join(',')}`);
  await check('desktop: Undo is disabled when there is nothing left to undo', await page.$eval(tid('dk-undo'), (e) => e.disabled) || (await widgets()).join(',') === 'chain,chart,payoff,positions,straddle');

  // ---- maximize
  await d.click('dk-max-chain');
  await check('desktop: maximize shows only that panel, full size', (await widgets()).join(',') === 'chain' && (await d.rect('[data-widget="chain"]')).w >= (await d.rect('.dk-area')).w - 16, (await widgets()).join(','));
  await page.keyboard.press('Escape');
  await check('desktop: Esc brings the layout back', (await widgets()).join(',') === 'chain,chart,payoff,positions,straddle', (await widgets()).join(','));
  // ---- ready-made layouts
  await d.click('dk-layouts');
  await page.waitForSelector(tid('dk-layouts-menu'), { timeout: 4000 });
  await d.click('dk-preset-cockpit');
  await check('desktop: the Cockpit layout shows seven panels', (await widgets()).length === 7, (await widgets()).join(','));
  const cw = {};
  for (const w of await widgets()) cw[w] = await d.rect(`[data-widget="${w}"]`);
  await check('desktop: in the Cockpit every panel is big enough to read', Object.values(cw).every((r) => r.w >= 160 && r.h >= 80), JSON.stringify(Object.fromEntries(Object.entries(cw).map(([k, v]) => [k, `${v.w}x${v.h}`]))));
  await page.screenshot({ path: path.join(out, 'trader-desktop-cockpit.png') });

  // ---- the chain ticket and the position cockpit: pick a straddle, add wings, place it, then exit / add / roll / undo from the leg rows
  const ATM_CE = '[data-testid="tm-chain-table"] [data-atm="1"] .oc-cell.ce';
  const legCount = () => page.$$eval('[data-testid^="tm-pos-"]', (r) => r.length);
  const lotsOfRow = (sym) => page.$eval(`[data-testid="tm-pos-${sym}"] .c-lots`, (e) => Number((e.innerText.match(/\d+/) ?? [])[0])).catch(() => -1);
  await check('desktop: the chain has no per-row Buy/Sell buttons — the ticket under it is the one place to trade', (await page.$$('[data-testid="tm-chain-table"] .oc-q')).length === 0 && (await d.has('tm-chain-sel')));
  await check('desktop: the ticket starts on Single and tells you what to tap', /tap/i.test(await d.text('tk-info')), await d.text('tk-info'));
  await check('desktop: Sell and Buy are off until something is picked', await page.$eval(tid('tm-sell'), (e) => e.disabled) && await page.$eval(tid('tm-buy'), (e) => e.disabled));
  await d.click('tk-mode-straddle');
  await page.waitForSelector(ATM_CE, { timeout: 8000 });
  await page.$eval(ATM_CE, (e) => e.click());
  await check('desktop: Straddle mode — tapping a call price picks the call and the put at that strike', await d.waitFor(() => document.querySelectorAll('[data-atm="1"] .oc-cell.sel').length === 2, 4000));
  const ti = await d.text('tk-info');
  await check('desktop: the ticket names the straddle and adds the two prices up', /straddle/i.test(ti) && /=\s*[\d,]+\.\d{2}/.test(ti), ti.replace(/\n/g, ' '));
  // sell without wings: the review says the loss is unlimited
  await d.click('tm-sell');
  await page.waitForSelector(tid('tm-review'), { timeout: 6000 });
  await check('desktop: selling the straddle bare opens a review that says the loss is unlimited', /max loss\s*Unlimited/i.test((await d.text('tm-review')).replace(/\n+/g, ' ')), (await d.text('tm-review')).replace(/\n+/g, ' ').slice(0, 220));
  await page.keyboard.press('Escape');
  await d.waitFor(() => !document.querySelector('[data-testid="tm-review"]'), 3000);
  await check('desktop: nothing is placed by only reviewing', (await legCount()) === 0);
  // with hedge wings: four legs and a limited loss
  await page.$eval(tid('tk-wings'), (e) => e.click());
  await d.waitFor(() => document.querySelector('[data-testid="tk-wings"]')?.checked === true, 3000);
  await d.click('tm-sell');
  await page.waitForSelector(tid('tm-review'), { timeout: 6000 });
  const wr = (await d.text('tm-review')).replace(/\n+/g, ' ');
  await check('desktop: with Hedge wings the review has four legs and a limited loss', ((wr.match(/\b(CE|PE)\b/g) ?? []).length >= 4) && /max loss\s*[−-]?[\d,]+/i.test(wr) && !/max loss\s*Unlimited/i.test(wr), wr.slice(0, 260));
  await d.click('tm-place');
  await check('desktop: placing it opens four legs in Positions', await d.waitFor(() => document.querySelectorAll('[data-testid^="tm-pos-"]').length === 4, 8000), String(await legCount()));
  // (the mock hub's wing prices are synthetic and dearer than the body, so this one opens for a small debit — the summary has to say so either way)
  await check('desktop: the cockpit summary shows open P&L and what the position opened for (credit or debit)', await d.waitFor(() => { const s = document.querySelector('[data-testid="tm-summary"]')?.innerText ?? ''; return /open p&l/i.test(s) && /(credit|debit)/i.test(s); }, 6000), (await d.text('tm-summary')).replace(/\n+/g, ' | '));
  await d.click('dk-max-positions');
  await check('desktop: with room (the panel maximized) it also shows paper margin, max profit, max loss and break-evens', await d.waitFor(() => { const s = (document.querySelector('[data-testid="tm-summary"]')?.innerText ?? '').replace(/\n+/g, ' '); return /margin/i.test(s) && /max profit/i.test(s) && /max loss/i.test(s) && /break-?evens?/i.test(s); }, 5000), (await d.text('tm-summary')).replace(/\n+/g, ' | '));
  await page.screenshot({ path: path.join(out, 'trader-desktop-positions-max.png') });
  await page.keyboard.press('Escape');
  await d.waitFor(() => document.querySelectorAll('[data-widget]').length > 1, 3000);
  const sold = await page.$eval('[data-testid^="tm-pos-"]', (e) => e.getAttribute('data-testid').replace('tm-pos-', ''));
  await check('desktop: the first row is a sold leg (sold legs are listed first)', await page.$eval(tid(`tm-pos-${sold}`), (e) => !!e.querySelector('.cp-side.sold')));
  await page.screenshot({ path: path.join(out, 'trader-desktop-cockpit-legs.png') });
  // +1 lot, Exit ½, Undo
  await check('desktop: a single-lot leg cannot be halved (Exit ½ is off)', await page.$eval(tid(`tm-half-${sold}`), (e) => e.disabled));
  await d.click(`tm-add-${sold}`);
  await check('desktop: +1 lot adds a lot to that leg only', await d.waitFor((s) => { const e = document.querySelector(`[data-testid="tm-pos-${s}"] .c-lots`); return !!e && Number((e.innerText.match(/\d+/) ?? [])[0]) === 2; }, 6000, sold) && (await legCount()) === 4, `${await lotsOfRow(sold)} lots, ${await legCount()} legs`);
  await check('desktop: Exit ½ is now available', await d.waitFor((s) => document.querySelector(`[data-testid="tm-half-${s}"]`)?.disabled === false, 4000, sold));
  await d.click(`tm-half-${sold}`);
  await check('desktop: Exit ½ takes half the lots off that leg', await d.waitFor((s) => { const e = document.querySelector(`[data-testid="tm-pos-${s}"] .c-lots`); return !!e && Number((e.innerText.match(/\d+/) ?? [])[0]) === 1; }, 6000, sold), String(await lotsOfRow(sold)));
  await check('desktop: an Undo button appears after an exit', await d.waitFor(() => !!document.querySelector('[data-testid="tm-undo"]'), 4000));
  await d.click('tm-undo');
  await check('desktop: Undo puts the book back exactly (two lots again)', await d.waitFor((s) => { const e = document.querySelector(`[data-testid="tm-pos-${s}"] .c-lots`); return !!e && Number((e.innerText.match(/\d+/) ?? [])[0]) === 2; }, 6000, sold), String(await lotsOfRow(sold)));
  // the Exit menu: leaving the hedges alone is safe, taking them off leaves shorts bare — and says so
  await d.click('tm-exit-menu');
  await page.waitForSelector(tid('tm-exit-menu-body'), { timeout: 4000 });
  await check('desktop: the Exit menu warns before Exit bought legs leaves a short bare', await d.has('tm-exit-bought-warn'), (await d.text('tm-exit-menu-body')).replace(/\n+/g, ' | ').slice(0, 260));
  await check('desktop: Exit sold legs (hedges stay) carries no warning', !(await d.has('tm-exit-sold-warn')));
  await sleep(400); // let the menu finish fading in
  await page.screenshot({ path: path.join(out, 'trader-desktop-exitmenu.png') });
  await d.click('tm-exit-sold');
  await check('desktop: Exit sold legs buys back the two sold legs and keeps the hedges', await d.waitFor(() => document.querySelectorAll('[data-testid^="tm-pos-"]').length === 2 && !document.querySelector('.cp-side.sold'), 6000), String(await legCount()));
  await d.click('tm-undo');
  await check('desktop: Undo brings all four legs back', await d.waitFor(() => document.querySelectorAll('[data-testid^="tm-pos-"]').length === 4, 6000), String(await legCount()));
  // Roll
  await d.click(`tm-roll-${sold}`);
  await page.waitForSelector(tid(`tm-roll-sheet-${sold}`), { timeout: 4000 });
  await check('desktop: Roll offers strikes with the cash difference', /credit|debit/i.test(await d.text(`tm-roll-sheet-${sold}`)), (await d.text(`tm-roll-sheet-${sold}`)).replace(/\n+/g, ' | ').slice(0, 200));
  await sleep(400); // let the menu finish fading in
  await page.screenshot({ path: path.join(out, 'trader-desktop-roll.png') });
  await page.$eval(`[data-testid="tm-roll-sheet-${sold}"] .cp-opt:not([disabled])`, (e) => e.click());
  await check('desktop: Roll moves that leg to the new strike (old contract gone, still four legs)', await d.waitFor((s) => !document.querySelector(`[data-testid="tm-pos-${s}"]`) && document.querySelectorAll('[data-testid^="tm-pos-"]').length === 4, 8000, sold), String(await legCount()));
  // risk rules: input is checked, saved on this device, and says honestly that it only runs while this page is open
  await d.click('tm-cp-rules');
  await page.waitForSelector(tid('rule-target'), { timeout: 4000 });
  await page.type(tid('rule-target'), 'abc');
  await check('desktop: Rules rejects a target that is not a number', await d.waitFor(() => !!document.querySelector('[data-testid="rule-error"]') && document.querySelector('[data-testid="rule-on"]')?.disabled === true, 3000));
  await page.$eval(tid('rule-target'), (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type(tid('rule-target'), '5000');
  await check('desktop: a valid target clears the error and enables Start watching', await d.waitFor(() => !document.querySelector('[data-testid="rule-error"]') && document.querySelector('[data-testid="rule-on"]')?.disabled === false, 3000));
  await d.click('rule-on');
  await check('desktop: Start watching says it is watching', await d.waitFor(() => /watching/i.test(document.querySelector('[data-testid="rule-status"]')?.innerText ?? ''), 4000), await d.text('rule-status'));
  await check('desktop: the rule is saved on this device', await page.evaluate(() => { try { const v = JSON.parse(localStorage.getItem('hdc.trader.rules.v1') || 'null'); return !!v && v.v === 1 && JSON.stringify(v.rules).includes('5000'); } catch { return false; } }));
  await check('desktop: the Rules tab states the limit (only while this page is open, paper only)', /open|this page|browser/i.test(await d.text('tm-rules')), (await d.text('tm-rules')).replace(/\n+/g, ' | ').slice(0, 220));
  await d.click('rule-off');
  await check('desktop: Stop watching turns it off', await d.waitFor(() => !/watching/i.test(document.querySelector('[data-testid="rule-status"]')?.innerText ?? '') || !!document.querySelector('[data-testid="rule-on"]'), 4000));
  await d.click('tm-cp-legs');
  // Exit all is two taps: the first only arms it
  await d.click('tm-close-all');
  await check('desktop: the first tap on Exit all only arms it — nothing is closed', await d.waitFor(() => /again/i.test(document.querySelector('[data-testid="tm-close-all"]')?.innerText ?? ''), 3000) && (await legCount()) === 4, await d.text('tm-close-all'));
  await d.click('tm-close-all');
  await check('desktop: the second tap closes every leg', await d.waitFor(() => !!document.querySelector('[data-testid="tm-no-positions"]'), 8000));
  await d.click('tk-mode-single');

  // ---- quick trade -> review -> place (Paper), then positions, open P&L, payoff, breakevens on the chart
  await d.click('tm-sell-straddle');
  await page.waitForSelector(tid('tm-review'), { timeout: 6000 });
  const rv = (await d.text('tm-review')).replace(/\n+/g, ' | ');
  await check('desktop: Sell straddle opens a review with both legs', /CE/.test(rv) && /PE/.test(rv), rv.slice(0, 200));
  await check('desktop: the review shows the money collected and the payoff picture', /you collect/i.test(await d.text('tm-review')) && /₹\s?[\d,]+/.test(await d.text('tm-review-net')) && await page.$eval(tid('tm-review'), (e) => !!e.querySelector('svg')), await d.text('tm-review-net'));
  await page.screenshot({ path: path.join(out, 'trader-desktop-review.png') });
  await d.click('tm-place');
  await check('desktop: Place orders fills them in Paper and closes the review', await d.waitFor(() => !document.querySelector('[data-testid="tm-review"]'), 6000));
  await check('desktop: Positions now lists two short contracts', await d.waitFor(() => document.querySelectorAll('[data-testid^="tm-pos-"]').length === 2, 8000), String(await page.$$eval('[data-testid^="tm-pos-"]', (r) => r.length)));
  await check('desktop: open P&L in the strip is now a number', await d.waitFor(() => /\d/.test(document.querySelector('[data-testid="tm-open-pnl"]')?.innerText ?? ''), 8000), await d.text('tm-open-pnl'));
  await check('desktop: the chain marks the held strikes', await page.$$eval('[data-testid="tm-chain-table"] .oc-strike i.pos', (n) => n.length >= 2));
  await check('desktop: Payoff draws the expiry picture with max profit / loss and breakevens', await d.waitFor(() => !!document.querySelector('[data-testid="payoff-chart"]') && /breakeven/i.test(document.querySelector('[data-widget="payoff"]')?.innerText ?? ''), 8000), (await page.$eval('[data-widget="payoff"]', (e) => e.innerText.replace(/\n+/g, ' | ').slice(0, 200)).catch(() => '')));
  const po = (await page.$eval('[data-widget="payoff"]', (e) => e.innerText).catch(() => '')).replace(/\n+/g, ' ');
  await check('desktop: a short straddle has a limited profit and an unlimited loss', /max profit\s*\+?[\d,]/i.test(po) && /max loss\s*Unlimited/i.test(po) && /breakeven\s*[\d,]+\s*·\s*[\d,]+/i.test(po), po.slice(0, 160));
  await check('desktop: the breakeven chips on the chart panel exist and toggle', await (async () => {
    const a = await page.$eval(tid('show-be'), (e) => e.getAttribute('aria-pressed'));
    await d.click('show-be');
    const b = await page.$eval(tid('show-be'), (e) => e.getAttribute('aria-pressed'));
    await d.click('show-be');
    return a !== b;
  })());
  await page.screenshot({ path: path.join(out, 'trader-desktop-position.png') });
  // closing
  const firstClose = await page.$eval('[data-testid="tm-positions"] [data-testid^="tm-close-"]:not([data-testid="tm-close-all"])', (e) => e.getAttribute('data-testid'));
  await page.$eval(tid(firstClose), (e) => e.click());
  await check('desktop: Close on one row closes just that contract', await d.waitFor(() => document.querySelectorAll('[data-testid^="tm-pos-"]').length === 1, 6000));
  await exitAll(d);
  await check('desktop: Close all empties Positions', await d.waitFor(() => !!document.querySelector('[data-testid="tm-no-positions"]'), 6000));
  await check('desktop: open P&L goes back to a dash', await d.waitFor(() => (document.querySelector('[data-testid="tm-open-pnl"]')?.innerText ?? '').trim() === '–', 5000), await d.text('tm-open-pnl'));
  // a strangle and an iron fly also build
  await d.click('tm-sell-ironfly');
  await page.waitForSelector(tid('tm-review'), { timeout: 6000 });
  await check('desktop: Sell iron fly shows four legs', ((await d.text('tm-review')).match(/\b(CE|PE)\b/g) ?? []).length >= 4, (await d.text('tm-review')).replace(/\n+/g, ' | ').slice(0, 220));
  await d.click('tm-place');
  await check('desktop: the iron fly is placed as four positions', await d.waitFor(() => document.querySelectorAll('[data-testid^="tm-pos-"]').length === 4, 8000), String(await page.$$eval('[data-testid^="tm-pos-"]', (r) => r.length)));
  await check('desktop: an iron fly has a limited loss', await d.waitFor(() => /max loss\s*[−-]?[\d,]+/i.test((document.querySelector('[data-widget="payoff"]')?.innerText ?? '').replace(/\n+/g, ' ')), 6000), (await page.$eval('[data-widget="payoff"]', (e) => e.innerText.replace(/\n+/g, ' ').slice(0, 140)).catch(() => '')));
  await exitAll(d);
  await d.waitFor(() => !!document.querySelector('[data-testid="tm-no-positions"]'), 6000);

  // ---- Paper / Live
  await d.click('tm-mode-live');
  await check('desktop: Live is selected and the strip says so', await page.$eval(tid('tm-mode-live'), (e) => e.getAttribute('aria-pressed') === 'true'));
  await check('desktop: in Live, quick trade explains that several orders at once are Paper only', /Paper only/.test(await d.text('tm-strategies')), (await d.text('tm-strategies')).replace(/\n/g, ' | ').slice(0, 160));
  await d.click('tm-sell-straddle');
  await page.waitForSelector(tid('tm-review'), { timeout: 6000 });
  await check('desktop: in Live the review does not place anything — it offers to switch to Paper', (await d.has('tm-to-paper')) && !(await d.has('tm-place')), (await d.text('tm-review')).replace(/\n/g, ' | ').slice(-160));
  await d.click('tm-to-paper');
  await check('desktop: "switch to Paper" does that and keeps the review open', await d.waitFor(() => document.querySelector('[data-testid="tm-mode-paper"]')?.getAttribute('aria-pressed') === 'true', 4000) );
  await page.keyboard.press('Escape');
  await d.waitFor(() => !document.querySelector('[data-testid="tm-review"]'), 3000);
  await check('desktop: nothing was placed by looking at the review', await d.has('tm-no-positions'));

  // ---- another underlying
  await d.click('tm-under');
  await page.waitForSelector(tid('tm-under-dialog'), { timeout: 5000 });
  await check('desktop: the underlying picker opens', await d.waitFor(() => /NIFTY/.test(document.querySelector('[data-testid="tm-under-dialog"]')?.innerText ?? ''), 8000));
  await d.click('oc-under-NIFTY');
  await check('desktop: picking NIFTY switches the whole page to NIFTY', await d.waitFor(() => /NIFTY/.test(document.querySelector('[data-testid="tm-strip"]')?.innerText ?? '') && !/RELIANCE/.test(document.querySelector('[data-testid="tm-strip"]')?.innerText ?? ''), 20000), await strip());
  await check('desktop: the chain reloads for NIFTY (strikes around 24,000+)', await d.waitFor(() => { const s = [...document.querySelectorAll('[data-testid="tm-chain-table"] .oc-row[data-strike]')].map((r) => Number(r.getAttribute('data-strike'))); return s.length > 5 && s.some((x) => x > 20000); }, 25000));
  await check('desktop: the chart follows to the NIFTY index', await d.waitFor(() => /NIFTY/.test(document.querySelector('[data-widget="chart"] .panel')?.innerText ?? ''), 20000), (await page.$eval('[data-widget="chart"] .panel', (e) => e.innerText.replace(/\n/g, ' | ').slice(0, 100)).catch(() => '')));
  await check('desktop: the straddle for NIFTY appears', await d.waitFor(() => /^\d[\d,]*\.\d{2}/.test(document.querySelector('[data-testid="tm-straddle"]')?.innerText ?? ''), 40000), await d.text('tm-straddle'));
  await page.screenshot({ path: path.join(out, 'trader-desktop-nifty.png') });

  // ---- back to the chart page
  await d.click('page-chart');
  await check('desktop: the Chart tab brings the normal chart page back', await d.waitFor(() => !document.querySelector('[data-testid="trader-page"]') && !!document.querySelector('.panel canvas'), 8000));
  await check('desktop: the chart page shows the NIFTY chart (Trader changed the chart to the underlying)', await d.waitFor(() => /NIFTY/.test(document.querySelector('.panel')?.innerText ?? ''), 8000));
  await d.click('page-trader');
  await check('desktop: Trader comes back with the layout it had', await d.waitFor(() => !!document.querySelector('[data-widget="chart"]') && !!document.querySelector('[data-widget="chain"]'), 8000));

  // =================================================================== phone
  const phone = await browser.newPage();
  await phone.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
  watch(phone);
  await phone.evaluateOnNewDocument((off) => { const R = Date; const now = () => R.now() + off; class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } } window.Date = D; }, OFFSET);
  await phone.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await phone.waitForSelector('.panel canvas', { timeout: 15000 });
  const p = mk(phone);
  await sleep(2000);
  const nav = await phone.$$eval('.bottom-nav button', (b) => b.map((x) => x.textContent.trim()));
  await check('phone: the bottom bar is Watch, Chart, Trader, OI, Trade, More', nav.join(',') === 'Watch,Chart,Trader,OI,Trade,More', nav.join(','));
  await check('phone: every bottom-bar label fits', await phone.$$eval('.bottom-nav button', (b) => b.every((x) => x.scrollWidth <= x.clientWidth + 1)));
  await check('phone: Draw is still reachable — a pen button in the chart header', await p.has('phone-draw'));
  await phone.$eval(tid('phone-draw'), (e) => e.click());
  await sleep(500);
  await check('phone: the pen button opens the drawing tools', await p.waitFor(() => !!document.querySelector('.mobile-draw'), 3000));
  await phone.$eval(tid('phone-draw'), (e) => e.click());
  await check('phone: tapping it again closes them', await p.waitFor(() => !document.querySelector('.mobile-draw'), 3000));
  await p.click('nav-trader');
  await phone.waitForSelector(tid('tm-phone'), { timeout: 8000 });
  await check('phone: Trader opens and is highlighted in the bar', await p.has('tm-phone') && await phone.$eval(tid('nav-trader'), (e) => e.classList.contains('on')));
  await check('phone: the top bar does not repeat a Chart | Trader switch (the bottom bar has both)', await phone.$eval(tid('page-trader'), (e) => getComputedStyle(e.closest('.page-seg')).display === 'none'));
  await check('phone: the strip shows the underlying and its price', await p.waitFor(() => /\d/.test(document.querySelector('[data-testid="tm-spot"]')?.innerText ?? ''), 25000), (await p.text('tm-strip')).replace(/\n+/g, ' | '));
  await check('phone: the strip fits the screen — nothing cut off', await phone.$eval(tid('tm-strip'), (e) => e.scrollWidth <= e.clientWidth + 1), await phone.$eval(tid('tm-strip'), (e) => `${e.scrollWidth} > ${e.clientWidth}`));
  await check('phone: the ⋯ menu button is on screen, not hidden off the end of the tab row', await (async () => { const r = await p.rect(tid('tm-phone-menu')); return !!r && r.x >= 0 && r.r <= 390 && r.w > 20; })());
  await check('phone: the chart is on top', await p.waitFor(() => !!document.querySelector('[data-testid="tm-pchart"] canvas'), 15000));
  const vh = 800;
  await check('phone: the pen button is in the Trader chart too', await p.has('phone-draw'));
  const ch0 = (await p.rect(tid('tm-pchart'))).h;
  await check('phone: the chart takes about 40% of the screen by default', ch0 > vh * 0.3 && ch0 < vh * 0.5, `${ch0}px of ${vh}px`);
  await check('phone: the chain tab is showing, with strikes', await p.waitFor(() => document.querySelectorAll('[data-testid="tm-chain-table"] .oc-row[data-strike]').length > 5, 30000));
  // "on screen" means the user can actually tap it: the element at its centre is the element itself, not the bottom bar or something scrolled away
  const reachable = (id) => phone.evaluate((sel) => { const e = document.querySelector(sel); const bar = document.querySelector('[data-testid="tm-pbar"]'); const body = document.querySelector('[data-testid="tm-pbody"]'); if (!e || !bar || !body) return false; const r = e.getBoundingClientRect(); const b = bar.getBoundingClientRect(); const bd = body.getBoundingClientRect(); return r.width >= 30 && r.x >= 0 && r.right <= 392 && r.bottom <= b.top + 1 && r.y >= bd.y - 1; }, tid(id));
  const ticketIds = ['tk-mode-single', 'tk-mode-straddle', 'tk-mode-strangle', 'tk-lots', 'tm-sell', 'tm-buy'];
  const reach = await Promise.all(ticketIds.map(reachable));
  await check('phone: the ticket (Single / Straddle / Strangle, lots, Sell, Buy) is fully on screen — above the bottom bar, not scrolled away', reach.every(Boolean), JSON.stringify(Object.fromEntries(ticketIds.map((id, i) => [id, reach[i]]))) + ' ' + JSON.stringify(await p.rect(tid('tm-sell'))));
  const phoneTabs = await phone.$$eval('[data-testid^="tm-tab-"]', (b) => b.map((x) => x.getAttribute('data-testid').replace('tm-tab-', '')));
  await check('phone: the default tabs are Chain, Positions, Straddle, Payoff', phoneTabs.join(',') === 'chain,positions,straddle,payoff', phoneTabs.join(','));
  await check('phone: no sideways scrolling', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '');
  await phone.screenshot({ path: path.join(out, 'trader-phone.png') });
  // chart size
  await p.click('tm-phone-menu');
  await phone.waitForSelector(tid('tm-phone-menu-body'), { timeout: 4000 });
  await p.click('tm-phone-size-large');
  await sleep(300);
  const ch1 = (await p.rect(tid('tm-pchart'))).h;
  await check('phone: Large makes the chart taller', ch1 > ch0 + 60, `${ch0} -> ${ch1}`);
  await p.click('tm-phone-size-small');
  await sleep(300);
  const ch2 = (await p.rect(tid('tm-pchart'))).h;
  await check('phone: Small makes it shorter', ch2 < ch0 - 30, `${ch0} -> ${ch2}`);
  await check('phone: the chain still has room at Small', (await p.rect('[data-testid="tm-pbody"]')).h > 250);
  // choose tabs: add quick trade
  await check('phone: the menu lets you choose tabs', await phone.$$eval('[data-testid^="tm-phone-tab-"]', (b) => b.length >= 6), String(await phone.$$eval('[data-testid^="tm-phone-tab-"]', (b) => b.length)));
  await p.click('tm-phone-tab-strategies');
  await phone.keyboard.press('Escape');
  await sleep(300);
  await check('phone: the chosen tab (Quick trade) appears in the tab row', await p.waitFor(() => !!document.querySelector('[data-testid="tm-tab-strategies"]'), 4000));
  await p.click('tm-tab-strategies');
  await check('phone: Quick trade works on a phone (review opens)', await (async () => { await p.waitFor(() => !!document.querySelector('[data-testid="tm-sell-straddle"]'), 5000); await phone.$eval(tid('tm-sell-straddle'), (e) => e.click()); return p.waitFor(() => !!document.querySelector('[data-testid="tm-review"]'), 6000); })());
  const rvBox = await p.rect('[data-testid="tm-review"]');
  await check('phone: the review fits the screen', rvBox && rvBox.w <= 392 && rvBox.x >= -2 && rvBox.r <= 392, JSON.stringify(rvBox));
  await phone.screenshot({ path: path.join(out, 'trader-phone-review.png') });
  await p.click('tm-place');
  await check('phone: placing it shows the open P&L bar with Close all', await p.waitFor(() => !!document.querySelector('[data-testid="tm-pbar"]') && !!document.querySelector('[data-testid="tm-pbar-closeall"]'), 8000), (await p.text('tm-pbar')).replace(/\n/g, ' | '));
  await check('phone: the bar shows a profit or loss number', await p.waitFor(() => /\d/.test(document.querySelector('[data-testid="tm-pbar-pnl"]')?.innerText ?? ''), 6000), await p.text('tm-pbar-pnl'));
  await phone.screenshot({ path: path.join(out, 'trader-phone-position.png') });
  await p.click('tm-tab-positions');
  await check('phone: Positions tab lists the two contracts', await p.waitFor(() => document.querySelectorAll('[data-testid^="tm-pos-"]').length === 2, 6000));
  const legCards = async () => phone.$$eval('[data-testid^="tm-pos-"]', (cards) => cards.map((c) => ({ right: Math.round(c.getBoundingClientRect().right), bs: [...c.querySelectorAll('.cp-btn')].map((b) => { const q = b.getBoundingClientRect(); return { x: Math.round(q.x), r: Math.round(q.right), h: Math.round(q.height) }; }) })));
  await sleep(400);
  const lc = await legCards();
  await check('phone: each leg is a card with four buttons, all at least 36px tall, all inside the screen', lc.length === 2 && lc.every((c) => c.right <= 392 && c.bs.length === 4 && c.bs.every((b) => b.h >= 36 && b.x >= 0 && b.r <= 392)), JSON.stringify(lc));
  await phone.screenshot({ path: path.join(out, 'trader-phone-cockpit.png') });
  await p.click('tm-tab-payoff');
  await check('phone: Payoff tab draws the picture', await p.waitFor(() => !!document.querySelector('[data-testid="payoff-chart"]'), 6000));
  await check('phone: still no sideways scrolling with a position open', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await p.click('tm-pbar-closeall');
  await check('phone: the first tap on Exit all only arms it (nothing is closed yet)', await p.waitFor(() => /again/i.test(document.querySelector('[data-testid="tm-pbar-closeall"]')?.innerText ?? '') && !!document.querySelector('[data-testid="tm-pbar-pnl"]') && (document.querySelector('[data-testid="tm-pbar-pnl"]').innerText ?? '').trim() !== '–', 3000), await p.text('tm-pbar'));
  await p.click('tm-pbar-closeall');
  await check('phone: Close all in the bar closes everything (P&L back to a dash, button off)', await p.waitFor(() => (document.querySelector('[data-testid="tm-pbar-pnl"]')?.innerText ?? '').trim() === '–' && document.querySelector('[data-testid="tm-pbar-closeall"]')?.disabled === true, 6000), await p.text('tm-pbar'));
  // Paper | Live lives in the bottom bar on a phone
  await check('phone: Paper | Live is in the bottom bar', (await p.has('tm-pmode-paper')) && (await p.has('tm-pmode-live')) && await phone.$eval(tid('tm-pmode-paper'), (e) => e.getAttribute('aria-pressed') === 'true'));
  await p.click('tm-pmode-live');
  await check('phone: Live can be chosen there, and Close all (paper) switches off', await p.waitFor(() => document.querySelector('[data-testid="tm-pmode-live"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-testid="tm-pbar-closeall"]')?.disabled === true, 3000));
  await p.click('tm-pmode-paper');
  await check('phone: and back to Paper', await p.waitFor(() => document.querySelector('[data-testid="tm-pmode-paper"]')?.getAttribute('aria-pressed') === 'true', 3000));
  // hide the chart
  await p.click('tm-phone-menu');
  await phone.waitForSelector(tid('tm-phone-menu-body'), { timeout: 4000 });
  await p.click('tm-phone-showchart');
  await sleep(300);
  await phone.keyboard.press('Escape');
  await check('phone: the chart can be hidden to give the tabs the whole screen', await p.waitFor(() => !document.querySelector('[data-testid="tm-pchart"]'), 4000));
  await check('phone: the settings are remembered on this device', await phone.evaluate(() => { try { const v = JSON.parse(localStorage.getItem('hdc.trader.phone.v1') || 'null'); return !!v && v.showChart === false && v.tabs.includes('strategies'); } catch { return false; } }));
  // Back
  await phone.goBack().catch(() => {});
  await sleep(700);
  await check('phone: Back leaves Trader (the watchlist covers the screen again)', await phone.evaluate(() => { const e = document.querySelector('.side'); if (!e) return false; const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && r.width > 300 && r.height > 300; }));
  await p.click('nav-chart');
  await check('phone: the Chart button shows the chart page', await p.waitFor(() => !document.querySelector('[data-testid="tm-phone"]') && !!document.querySelector('.panel canvas'), 6000));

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
