// Browser test: do the watchlist prices stay on screen and update IN PLACE (like TradingView), or do they blank out and come back slowly?
// Real UI in headless Chrome <-> real hub <-> FAKE Yahoo with a 250 ms answer time (synthetic prices), market hours simulated.
// It records EVERY painted frame: a price cell that showed a number and later shows "—" is a "blank-out".
//   1. first visit: how long until all rows have a price
//   2. desktop: Watch -> OI -> Watch, a symbol change in the chart and back: no blank-out
//   3. reload: the last prices are on screen at once (marked as not yet refreshed), then refresh in place
//   4. phone: watchlist -> chart -> Back, several times: no blank-out, nothing flickers
// Usage: npm run build && node scripts/watchlist-refresh-e2e.mjs [outDir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PORT = 8812;
const OFFSET = Date.UTC(2026, 10, 25, 5, 30) - Date.now(); // Wed 25 Nov 2026, 11:00 IST, then running forward in real time
const LIST = ['NSE:RELIANCE', 'NSE:TCS', 'NSE:INFY', 'NSE:HDFCBANK', 'NSE:SBIN', 'NSE:NIFTY', 'NSE:BANKNIFTY', 'BSE:SENSEX'];

const hub = spawn('npx', ['tsx', 'server/mock/runPersonal.ts'], {
  env: { ...process.env, PORT: String(PORT), DIST_DIR: 'dist', MOCK_POLL_MS: '300', MOCK_RELAXED: '1', MOCK_DELAYED: '1', MOCK_LATENCY_MS: '250', FAKE_NOW_OFFSET_MS: String(OFFSET), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${path.resolve('scripts/shift-clock.cjs')}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let hubLog = '';
hub.stdout.on('data', (d) => (hubLog += d));
hub.stderr.on('data', (d) => (hubLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
const note = (s) => console.log('      ' + s);

// runs in every page before the app: a frame-by-frame watcher of the watchlist's price cells + a clock shifted into market hours
const WATCHER = (w, off, keep) => {
  const R = Date; const now = () => R.now() + off;
  class D extends R { constructor(...a) { if (a.length === 0) super(now()); else super(...a); } static now() { return now(); } }
  window.Date = D;
  if (!location.protocol.startsWith('http')) return; // about:blank has no storage
  if (!keep && !sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  const t0 = performance.now();
  const W = (window.__wl = { t0, had: {}, blanks: [], firstNum: {}, staleAtFirst: {}, freshAt: {}, flips: 0, log: [] });
  const tick = () => {
    for (const el of document.querySelectorAll('.wl-wrap[data-wl-id]')) {
      const id = el.dataset.wlId;
      const px = el.querySelector('.px');
      if (!px) continue;
      const txt = px.textContent.trim();
      const num = /\d/.test(txt);
      if (num && W.firstNum[id] === undefined) { W.firstNum[id] = Math.round(performance.now() - t0); W.staleAtFirst[id] = px.classList.contains('stale'); }
      if (num && !px.classList.contains('stale') && W.freshAt[id] === undefined) W.freshAt[id] = Math.round(performance.now() - t0);
      if (num) W.had[id] = true;
      else if (W.had[id]) { W.blanks.push({ id, at: Math.round(performance.now() - t0) }); W.had[id] = false; W.flips++; }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

let browser;
try {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/in/session`); if ((await r.json()).personalLogin) break; } catch {}
    await sleep(250);
    if (i === 79) throw new Error('hub did not become ready\n' + hubLog);
  }
  const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: LIST, magnet: 'off' };
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const errors = [];
  const hook = (page) => {
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const u = m.location()?.url ?? '';
      if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/.test(m.text()) && u && !u.includes('127.0.0.1')) return;
      if (/\/api\/in\/fno\//.test(u) && /404/.test(m.text())) return; // the OI tab asks for a contract list; the free feed has none (expected)
      errors.push('console: ' + m.text() + (u ? ' @ ' + u : ''));
    });
  };
  const clickText = (page, sel, text) => page.evaluate((s, t) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t || e.textContent.trim().includes(t)); if (!el) return false; el.click(); return true; }, sel, text);
  const rows = (page) => page.evaluate(() => [...document.querySelectorAll('.wl-wrap[data-wl-id]')].map((e) => ({ id: e.dataset.wlId, px: e.querySelector('.px')?.textContent.trim() ?? '', stale: e.querySelector('.px')?.classList.contains('stale') ?? false, chg: e.querySelector('.chg')?.textContent.trim() ?? '' })));
  const numeric = (rs) => rs.filter((r) => /\d/.test(r.px)).length;
  const waitAll = async (page, ms = 40000) => { const t0 = Date.now(); for (;;) { const rs = await rows(page); if (rs.length >= LIST.length && numeric(rs) === rs.length) return Date.now() - t0; if (Date.now() - t0 > ms) return -1; await sleep(40); } };
  const blanks = (page) => page.evaluate(() => window.__wl.blanks);
  // what a row looks like: badge, symbol over name, price over "points  %", and how they are laid out
  const layoutOf = (page) => page.evaluate(() => [...document.querySelectorAll('.wl-wrap[data-wl-id]')].map((w) => {
    const r = (sel) => w.querySelector(sel)?.getBoundingClientRect();
    const row = r('.wl-row'); const px = r('.px'); const chg = r('.chg'); const ic = r('.wl-ic'); const sym = r('.sym'); const nm = r('.nm');
    return {
      id: w.dataset.wlId, badge: w.querySelector('.wl-ic')?.textContent.trim() ?? '', px: w.querySelector('.px')?.textContent.trim() ?? '', chg: w.querySelector('.chg')?.textContent.trim() ?? '',
      chgN: w.querySelector('.chg-n')?.textContent.trim() ?? '', chgP: w.querySelector('.chg-p')?.textContent.trim() ?? '',
      rowH: Math.round(row?.height ?? 0), icSize: Math.round(ic?.width ?? 0), symPx: parseFloat(getComputedStyle(w.querySelector('.sym')).fontSize),
      priceAboveChange: !!px && !!chg && px.bottom <= chg.top + 1, symAboveName: !!sym && !!nm && sym.bottom <= nm.top + 1,
      badgeLeftOfSym: !!ic && !!sym && ic.right <= sym.left + 1, symLeftOfPrice: !!sym && !!px && sym.right <= px.left + 1,
      rightAligned: !!px && !!chg && Math.abs(px.right - chg.right) <= 1, inside: !!row && !!px && !!chg && px.right <= row.right && chg.right <= row.right + 0.5,
    };
  }));
  const num = (t) => parseFloat(t.replace(/[,+]/g, '').replace('−', '-'));
  /** the points and the % must describe the same move: pct ≈ points / (price − points) */
  const consistent = (r) => { const P = num(r.px); const n = num(r.chgN); const p = num(r.chgP); if (![P, n, p].every(Number.isFinite)) return false; const want = (n / (P - n)) * 100; return Math.abs(want - p) < 0.02 + Math.abs(p) * 0.02 && (n === 0 || Math.sign(n) === Math.sign(p) || Math.abs(p) < 0.005); };

  // ================================================================ 1. first visit (desktop)
  console.log('\n— first visit (desktop) —');
  const page = await browser.newPage();
  hook(page);
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument(WATCHER, workspace, OFFSET);
  const tNav = Date.now();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.wl-wrap[data-wl-id]', { timeout: 15000 });
  const tAll1 = await waitAll(page);
  const first1 = await page.evaluate(() => window.__wl.firstNum);
  const times = Object.values(first1).sort((a, b) => a - b);
  note(`first price after ${times[0] ?? '-'} ms, all ${LIST.length} rows after ${times[times.length - 1] ?? '-'} ms (page start → painted)`);
  check('all watchlist rows get a price on a first visit', tAll1 >= 0, `${tAll1} ms`);
  check('…within a few seconds (the free feed answers in 250 ms here)', tAll1 >= 0 && Date.now() - tNav < 9000, `${Date.now() - tNav} ms in all`);
  const stage1 = await rows(page);
  check('prices carry a % change next to them', stage1.every((r) => /%/.test(r.chg)), JSON.stringify(stage1.map((r) => r.chg)));
  check('nothing is marked "not refreshed" once fresh prices are in', stage1.every((r) => !r.stale), JSON.stringify(stage1.filter((r) => r.stale).map((r) => r.id)));
  check('no price blanked out while the first prices arrived', (await blanks(page)).length === 0, JSON.stringify(await blanks(page)));
  const L1 = await layoutOf(page);
  check('desktop row: a round badge with the ticker\'s first letters', L1.length === LIST.length && L1.every((r) => /^[A-Z0-9]{1,2}$/.test(r.badge) && r.icSize >= 26), JSON.stringify(L1.map((r) => r.badge)));
  check('desktop row: symbol over name, price over change, badge · name · price left to right, nothing outside the row', L1.every((r) => r.priceAboveChange && r.symAboveName && r.badgeLeftOfSym && r.symLeftOfPrice && r.rightAligned && r.inside), JSON.stringify(L1.filter((r) => !(r.priceAboveChange && r.symAboveName && r.badgeLeftOfSym && r.symLeftOfPrice && r.rightAligned && r.inside)).map((r) => r.id)));
  check('desktop row: the change shows the POINTS and the %, e.g. "+2.69 +0.19%"', L1.every((r) => /^[+−]?[\d,]+\.\d+\s+[+−]?\d+\.\d{2}%$/.test(r.chg)), JSON.stringify(L1.map((r) => r.chg)));
  check('…and the points and the % describe the same move', L1.every(consistent), JSON.stringify(L1.filter((r) => !consistent(r)).map((r) => [r.px, r.chgN, r.chgP])));

  // ================================================================ 2. desktop: leave the watchlist and come back
  console.log('\n— desktop: Watch → OI → Watch, and a chart switch —');
  await sleep(1500);
  const before = await rows(page);
  for (let i = 0; i < 3; i++) {
    await clickText(page, '.side .tabs button', 'OI');
    await sleep(350);
    await clickText(page, '.side .tabs button', 'Watch');
    await sleep(120);
    const rs = await rows(page);
    check(`back on the watchlist (${i + 1}/3): every row already shows its price straight away`, rs.length === LIST.length && numeric(rs) === rs.length, JSON.stringify(rs.filter((r) => !/\d/.test(r.px)).map((r) => r.id)));
  }
  const afterPx = Object.fromEntries((await rows(page)).map((r) => [r.id, r.px]));
  check('the prices shown are the same ones as before leaving (not reset)', before.every((r) => /\d/.test(afterPx[r.id])));
  // open another symbol's chart from the watchlist and come back (desktop: the list stays in place)
  await page.click('.wl-wrap[data-wl-id="NSE:TCS"] .wl-row');
  await sleep(500);
  const rsC = await rows(page);
  check('clicking a symbol (chart changes) keeps every price in the list', numeric(rsC) === rsC.length);
  check('desktop: no price blanked out across tab switches and a chart switch', (await blanks(page)).length === 0, JSON.stringify(await blanks(page)));
  // hovering a row brings its buttons (options, remove): they must not cover the price or the change
  const hb = await page.evaluate(() => { const w = document.querySelector('.wl-wrap[data-wl-id="NSE:INFY"]'); const r = w.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(hb.x, hb.y);
  await sleep(250);
  const cover = await page.evaluate(() => {
    const w = document.querySelector('.wl-wrap[data-wl-id="NSE:INFY"]');
    const hit = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const px = w.querySelector('.px').getBoundingClientRect(); const chg = w.querySelector('.chg').getBoundingClientRect();
    const more = w.querySelector(':scope > .more'); const x = w.querySelector(':scope > .x');
    const vis = (e) => !!e && getComputedStyle(e).display !== 'none';
    const rects = [more, x].filter(vis).map((e) => e.getBoundingClientRect());
    return { buttons: rects.length, covers: rects.some((b) => hit(b, px) || hit(b, chg)) };
  });
  check('hovering a row shows its buttons without covering the price or the change', cover.buttons === 2 && !cover.covers, JSON.stringify(cover));
  await page.mouse.move(5, 5);
  await page.screenshot({ path: path.join(out, 'wl-refresh-desktop.png') });

  // ================================================================ 3. reload: last prices at once, then fresh ones in place
  console.log('\n— reload —');
  await sleep(2500); // the saved copy of the prices is written a moment after they arrive
  const saved = await page.evaluate(() => { try { return localStorage.getItem('hdc.quotes.v1'); } catch { return null; } });
  check('the last prices are saved on this device (so the next visit can show them at once)', !!saved && saved.length > 50, saved ? `${saved.length} bytes` : 'nothing saved');
  note(`saved quotes hold ${saved ? Object.keys(JSON.parse(saved).items ?? {}).length : 0} symbols; no login or key in it: ${saved ? !/key|token|secret|password/i.test(saved) : 'n/a'}`);
  // leave the app for longer than the hub keeps a symbol after its last viewer (5 s), so the hub has really forgotten these prices —
  // otherwise a quick reload would be served from the hub's own memory and would prove nothing about this device's saved copy
  await page.goto('about:blank');
  await sleep(6500);
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.wl-wrap[data-wl-id]', { timeout: 15000 });
  // sample early, every ~15 ms for the first 600 ms
  let earlyNumeric = 0; let earlyStale = 0; let sawAt = -1;
  const tR = Date.now();
  for (let i = 0; i < 40; i++) {
    const rs = await rows(page);
    const n = numeric(rs);
    if (n > earlyNumeric) { earlyNumeric = n; if (n === LIST.length && sawAt < 0) sawAt = Date.now() - tR; }
    earlyStale = Math.max(earlyStale, rs.filter((r) => r.stale && /\d/.test(r.px)).length);
    if (n === LIST.length && i > 8) break;
    await sleep(15);
  }
  const f2 = await page.evaluate(() => window.__wl.firstNum);
  const t2 = Object.values(f2).sort((a, b) => a - b);
  note(`after a reload: first price at ${t2[0] ?? '-'} ms, all rows at ${t2[t2.length - 1] ?? '-'} ms (page start → painted)`);
  check('after a reload the rows show their last prices within a moment (no waiting for the feed)', earlyNumeric === LIST.length, `${earlyNumeric}/${LIST.length}, ${sawAt} ms`);
  const staleFirst = await page.evaluate(() => window.__wl.staleAtFirst);
  const nStaleFirst = Object.values(staleFirst).filter(Boolean).length;
  note(`rows whose very first painted price was marked "not refreshed": ${nStaleFirst}/${LIST.length} (sampled: ${earlyStale})`);
  check('…and they are marked as "not refreshed yet" until a fresh price arrives', nStaleFirst === LIST.length, `${nStaleFirst} marked`);
  const tFresh = await (async () => { const t0 = Date.now(); for (;;) { const rs = await rows(page); if (rs.length === LIST.length && rs.every((r) => /\d/.test(r.px) && !r.stale)) return Date.now() - t0; if (Date.now() - t0 > 30000) return -1; await sleep(50); } })();
  const fa = await page.evaluate(() => Object.values(window.__wl.freshAt));
  const faMax = Math.max(...fa);
  note(`fresh prices replaced the saved ones in place, the last of ${fa.length} after ${faMax} ms (page start → painted)`);
  check('fresh prices replace the saved ones (the "not refreshed" mark goes away)', tFresh >= 0 && fa.length === LIST.length, `${tFresh} ms, ${fa.length} rows`);
  check('after the reload no price blanked out on the way', (await blanks(page)).length === 0, JSON.stringify(await blanks(page)));
  await page.close();

  // ================================================================ 3b. the feed never answers: the saved prices stay, marked, and nothing goes blank
  console.log('\n— the feed is unreachable —');
  const dead = await browser.newPage();
  hook(dead);
  await dead.setViewport({ width: 1280, height: 900 });
  await dead.evaluateOnNewDocument(WATCHER, workspace, OFFSET, true); // same browser profile: the saved prices are still there
  await dead.evaluateOnNewDocument(() => { window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} addEventListener() {} removeEventListener() {} }; });
  await dead.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await dead.waitForSelector('.wl-wrap[data-wl-id]', { timeout: 15000 });
  await sleep(3500);
  const rd = await rows(dead);
  check('with no live feed the rows still show their last prices', rd.length === LIST.length && numeric(rd) === LIST.length, JSON.stringify(rd.map((r) => r.px)));
  check('…all marked "not refreshed", none passed off as live', rd.every((r) => r.stale), JSON.stringify(rd.filter((r) => !r.stale).map((r) => r.id)));
  const tip = await dead.evaluate(() => document.querySelector('.wl-wrap[data-wl-id="NSE:TCS"] .px')?.getAttribute('title') ?? '');
  check('…and say when the price is from, on hover', /^Last price from .+ — updating…$/.test(tip), tip);
  check('…and none went blank', (await blanks(dead)).length === 0, JSON.stringify(await blanks(dead)));
  await dead.screenshot({ path: path.join(out, 'wl-refresh-stale.png'), clip: { x: 900, y: 40, width: 380, height: 420 } });
  await dead.close();

  // ================================================================ 4. phone: watchlist → chart → Back
  console.log('\n— phone: watchlist → chart → Back —');
  const ph = await browser.newPage();
  hook(ph);
  await ph.emulate(KnownDevices['iPhone 13']);
  await ph.evaluateOnNewDocument(WATCHER, workspace, OFFSET);
  await ph.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await ph.waitForSelector('.wl-wrap[data-wl-id]', { timeout: 15000 });
  const tPhone = await waitAll(ph);
  check('phone: all rows have a price', tPhone >= 0, `${tPhone} ms`);
  const LP = await layoutOf(ph);
  check('phone row: roomy (at least 60 px tall), a 36+ px badge, symbol at 16 px or more', LP.every((r) => r.rowH >= 60 && r.icSize >= 36 && r.symPx >= 16), JSON.stringify(LP.map((r) => [r.rowH, r.icSize, r.symPx])));
  check('phone row: symbol over name, price over change, nothing outside the row', LP.every((r) => r.priceAboveChange && r.symAboveName && r.badgeLeftOfSym && r.symLeftOfPrice && r.rightAligned && r.inside), JSON.stringify(LP.filter((r) => !(r.priceAboveChange && r.symAboveName && r.badgeLeftOfSym && r.symLeftOfPrice && r.rightAligned && r.inside)).map((r) => r.id)));
  check('phone row: points and % shown together and agreeing', LP.every((r) => /^[+−]?[\d,]+\.\d+\s+[+−]?\d+\.\d{2}%$/.test(r.chg) && consistent(r)), JSON.stringify(LP.map((r) => r.chg)));
  check('phone: the page does not scroll sideways', await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await sleep(1200);
  for (let i = 0; i < 4; i++) {
    const sym = LIST[i + 1];
    await ph.click(`.wl-wrap[data-wl-id="${sym}"] .wl-row`);
    await ph.waitForSelector('.panel canvas', { timeout: 8000 }).catch(() => {});
    await sleep(i === 3 ? 1800 : 500);
    await ph.goBack();
    await sleep(80);
    const rs = await rows(ph);
    check(`phone: back from the ${sym.split(':')[1]} chart — every price is already there (${i + 1}/4)`, rs.length === LIST.length && numeric(rs) === rs.length, JSON.stringify(rs.filter((r) => !/\d/.test(r.px)).map((r) => r.id)));
  }
  await sleep(800);
  check('phone: no price ever blanked out on the way', (await blanks(ph)).length === 0, JSON.stringify(await blanks(ph)));
  // the numbers keep moving after coming back (the feed was not lost)
  const snap1 = Object.fromEntries((await rows(ph)).map((r) => [r.id, r.px]));
  const moved = await (async () => { const t0 = Date.now(); for (;;) { const now = Object.fromEntries((await rows(ph)).map((r) => [r.id, r.px])); if (Object.keys(now).some((k) => now[k] !== snap1[k])) return true; if (Date.now() - t0 > 20000) return false; await sleep(300); } })();
  note(`a price changed after coming back: ${moved} (the free feed refreshes every ~15 s, so this can take a while)`);
  await ph.screenshot({ path: path.join(out, 'wl-refresh-phone.png') });
  await ph.evaluate(() => { document.documentElement.setAttribute('data-theme', 'light'); });
  await sleep(300);
  await ph.screenshot({ path: path.join(out, 'wl-refresh-phone-light.png') });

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
