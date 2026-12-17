// Browser test of the seven newer drawing tools (arrow, ellipse, brush, pitchfork, Fib extension, price range, date range):
// they are picked from the "More drawing tools" flyout, drawn with a real mouse, edited (handles, move, style, delete/undo/duplicate),
// saved per symbol, restored after a reload, and drawn with a finger on a phone. Runs against the built app on a plain static server.
// Usage: npm run build && node scripts/drawing-tools-e2e.mjs [outDir]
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
const PORT = 4183;
await new Promise((r) => server.listen(PORT, r));
const URL0 = `http://localhost:${PORT}/`;

const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'SIM:DEMO', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', magnet: 'off' };

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|ERR_NAME|Failed to load resource|binance\.(com|vision).*(ERR_|failed)|Establishing a tunnel/.test(m.text())) errors.push('console: ' + m.text()); });
page.on('dialog', (d) => d.accept());
const seed = (w) => { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); } };
await page.evaluateOnNewDocument(seed, workspace);

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  — ' + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000, step = 100) => { const t = Date.now(); for (;;) { let v; try { v = await fn(); } catch { v = false; } if (v) return v; if (Date.now() - t > ms) return false; await sleep(step); } };
const drawings = () => page.evaluate(() => window.__zt.drawings());
const layoutOf = (id) => page.evaluate((id) => window.__zt.drawing(id), id);
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('zt.draw.v1.SIM:DEMO') ?? '[]'));
const num = (s) => Number(String(s).replace('−', '-').replace(/[^\d.-]/g, ''));
const chartBox = () => page.$eval('.chart-host', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width - 80, h: r.height - 40 }; }); // pane without the price scale / time axis
let box = await (async () => null)();
const at = (fx, fy) => ({ x: box.x + fx * box.w, y: box.y + fy * box.h });
const drag = async (a, b, steps = 10) => { await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps }); await page.mouse.up(); await sleep(200); };
const click = async (p) => { await page.mouse.click(p.x, p.y); await sleep(200); };
const clickText = async (sel, text) => { const ok = await page.evaluate((s, t) => { const el = [...document.querySelectorAll(s)].find((e) => e.innerText.replace(/\s+/g, ' ').trim().startsWith(t)); if (!el) return false; el.click(); return true; }, sel, text); await sleep(200); return ok; };
const pickMore = async (label, p = page, scope = '') => { await p.click(`${scope} [data-testid=more-tools]`.trim()); await sleep(250); const ok = await p.evaluate((t) => { const el = [...document.querySelectorAll('[data-testid=more-tools-menu] .menu-item')].find((e) => e.innerText.trim() === t); if (!el) return false; el.click(); return true; }, label); await sleep(250); return ok; };
const cursorOn = () => page.$eval('.ibtn[aria-label=Cursor]', (e) => e.getAttribute('aria-pressed') === 'true');
const moreOn = () => page.$eval('[data-testid=more-tools]', (e) => e.classList.contains('on'));
const hint = () => page.evaluate(() => document.querySelector('.draw-hint')?.innerText.replace(/\s+/g, ' ').trim() ?? '');
const barVisible = () => page.evaluate(() => !!document.querySelector('.draw-bar'));
const last = async () => (await drawings()).at(-1);

await page.goto(URL0, { waitUntil: 'load' });
await page.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
await until(async () => (await page.evaluate(() => window.__zt.bars())) > 50, 15000);
await page.evaluate(() => document.querySelector('.side .tabs button[aria-label="Close panel"]')?.click());
await sleep(500);
await page.evaluate(() => window.__zt.showLastBars(120));
await sleep(400);
box = await chartBox();

// ------------------------------------------------------------------ the flyout
console.log('\n— flyout —');
await page.click('[data-testid=more-tools]');
await sleep(300);
const items = await page.$$eval('[data-testid=more-tools-menu] .menu-item', (e) => e.map((x) => x.innerText.trim()));
check('"More drawing tools" lists all seven', JSON.stringify(items) === JSON.stringify(['Arrow', 'Ellipse', 'Brush', 'Pitchfork', 'Fib extension', 'Price range', 'Date range']), JSON.stringify(items));
await page.screenshot({ path: path.join(out, 'dt-menu.png') });
const menuPos = await page.evaluate(() => { const r = document.querySelector('.popover').getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, vw: innerWidth, vh: innerHeight }; });
check('the flyout is fully on screen', menuPos.l >= 0 && menuPos.t >= 0 && menuPos.r <= menuPos.vw && menuPos.b <= menuPos.vh, JSON.stringify(menuPos));
await page.keyboard.press('Escape');
await sleep(200);
check('the existing tools are still there (Trend line, Horizontal line, Fib retracement…)', await page.evaluate(() => ['Trend line', 'Horizontal line', 'Fib retracement', 'Rectangle', 'Measure', 'Long position'].every((l) => document.querySelector(`.toolbar [aria-label="${l}"]`))));

// ------------------------------------------------------------------ arrow
console.log('\n— arrow —');
check('pick Arrow', await pickMore('Arrow'));
check('the flyout button shows it is active and a hint appears', (await moreOn()) && /tail/i.test(await hint()), await hint());
await drag(at(0.1, 0.15), at(0.25, 0.1));
let d = await last();
check('drag creates an arrow with two points', d?.tool === 'arrow' && d.points.length === 2, JSON.stringify(d));
check('…its head is later in time and higher in price than its tail (it was dragged right and up)', d.points[1].t > d.points[0].t && d.points[1].p > d.points[0].p);
check('…the tool goes back to the cursor and the arrow is selected with a style bar', (await cursorOn()) && (await barVisible()) && (await layoutOf())?.tool === 'arrow');
const aId = d.id;
let L = await layoutOf();
check('…it has two handles, a shaft and a head', L.handles.length === 2 && L.lines === 1 && L.polys === 1, JSON.stringify(L));
const head = L.handles[1];
await drag({ x: box.x + head.x, y: box.y + head.y }, { x: box.x + head.x + 60, y: box.y + head.y + 40 });
d = (await drawings()).find((x) => x.id === aId);
check('dragging the head handle moves only the head', d.points[1].t > L.points[1].t && d.points[1].p < L.points[1].p && d.points[0].t === L.points[0].t && d.points[0].p === L.points[0].p, JSON.stringify(d.points));

// ------------------------------------------------------------------ ellipse
console.log('\n— ellipse —');
await pickMore('Ellipse');
await drag(at(0.3, 0.1), at(0.45, 0.3));
d = await last();
check('drag creates an ellipse with two corner points', d?.tool === 'ellipse' && d.points.length === 2, JSON.stringify(d?.tool));
const eId = d.id;
L = await layoutOf();
check('…four handles and a 48-segment outline', L.handles.length === 4 && L.lines === 48 && L.polys === 1, JSON.stringify({ h: L.handles.length, l: L.lines }));
const hc = L.handles.find((h) => h.id === 'c');
await drag({ x: box.x + hc.x, y: box.y + hc.y }, { x: box.x + hc.x + 40, y: box.y + hc.y - 30 });
d = (await drawings()).find((x) => x.id === eId);
check('dragging a corner handle resizes it', d.points[1].t > L.points[1].t && d.points[0].p > L.points[0].p && d.points[0].t === L.points[0].t && d.points[1].p === L.points[1].p, JSON.stringify(d.points));
const before = d.points.map((p) => ({ ...p }));
const ctr = at(0.375, 0.2);
await drag(ctr, { x: ctr.x + 50, y: ctr.y + 30 });
d = (await drawings()).find((x) => x.id === eId);
const dts = d.points.map((p, i) => p.t - before[i].t);
const dps = d.points.map((p, i) => p.p - before[i].p);
check('dragging inside moves the whole ellipse (both points shift equally)', dts[0] > 0 && dts[0] === dts[1] && Math.abs(dps[0] - dps[1]) < 1e-9 && dps[0] < 0, JSON.stringify({ dts, dps }));

// ------------------------------------------------------------------ brush
console.log('\n— brush —');
const before1 = (await drawings()).length;
await pickMore('Brush');
check('Brush hint tells you to hold and draw', /hold|draw/i.test(await hint()), await hint());
await click(at(0.1, 0.45)); // a plain click is not a stroke
check('a plain click does not create a stroke, and the brush stays active', (await drawings()).length === before1 && (await moreOn()) && !(await cursorOn()));
const s0 = at(0.1, 0.45);
const rangeBefore = JSON.stringify(await page.evaluate(() => window.__zt.range()));
await page.mouse.move(s0.x, s0.y);
await page.mouse.down();
for (let i = 1; i <= 60; i++) await page.mouse.move(s0.x + i * 8, s0.y + Math.sin(i / 4) * 40);
await page.screenshot({ path: path.join(out, 'dt-brush-live.png') });
await page.mouse.up();
await sleep(300);
check('the chart does not pan or zoom while a stroke is drawn', JSON.stringify(await page.evaluate(() => window.__zt.range())) === rangeBefore, rangeBefore);
d = await last();
check('holding and dragging draws a stroke', d?.tool === 'brush' && d.points.length > 15, `points ${d?.points?.length}`);
check('…thinned (≈ one point per 3+ px) and in time order', d.points.length < 200 && d.points.every((p, i) => i === 0 || p.t >= d.points[i - 1].t), `points ${d.points.length}`);
check('…and back to the cursor with the stroke selected (three move-grips)', (await cursorOn()) && (await layoutOf())?.handles.length === 3);
const bId = d.id;
L = await layoutOf();
const g = L.handles[1];
await drag({ x: box.x + g.x, y: box.y + g.y }, { x: box.x + g.x, y: box.y + g.y - 60 });
d = (await drawings()).find((x) => x.id === bId);
const dp0 = d.points[0].p - L.points[0].p;
check('dragging a grip moves the whole stroke without reshaping it', dp0 > 0 && d.points.every((p, i) => Math.abs(p.p - L.points[i].p - dp0) < 1e-9 && p.t === L.points[i].t), `shift ${dp0}`);

// a very long stroke is capped
const nBefore = (await drawings()).length;
await pickMore('Brush');
const s1 = at(0.05, 0.6);
await page.mouse.move(s1.x, s1.y);
await page.mouse.down();
for (let i = 1; i <= 1200; i++) await page.mouse.move(s1.x + ((i * 4) % 700), s1.y + Math.floor(i / 175) * 5);
await page.mouse.up();
await sleep(400);
const longD = await last();
check('a very long stroke is capped at 500 points and still saved', (await drawings()).length === nBefore + 1 && longD.tool === 'brush' && longD.points.length === 500, `points ${longD?.points?.length}`);
check('…the saved copy is valid too', (await saved()).some((x) => x.id === longD.id && x.points.length === 500));
await page.keyboard.press('Delete');
await sleep(300);
check('…and Delete removes it', (await drawings()).length === nBefore);

// ------------------------------------------------------------------ pitchfork
console.log('\n— pitchfork —');
await pickMore('Pitchfork');
const pf = [at(0.05, 0.85), at(0.13, 0.72), at(0.13, 0.95)];
await click(pf[0]);
check('first click: hint says point 2 of 3', /Point 2 of 3/.test(await hint()), await hint());
await page.mouse.move(pf[1].x, pf[1].y, { steps: 5 });
await page.screenshot({ path: path.join(out, 'dt-pitchfork-preview.png') });
await click(pf[1]);
check('second click: hint says point 3 of 3', /Point 3 of 3/.test(await hint()), await hint());
const nBeforeP = (await drawings()).length;
await click(pf[2]);
d = await last();
check('third click completes a pitchfork with three points', d?.tool === 'pitchfork' && d.points.length === 3 && (await drawings()).length === nBeforeP + 1, JSON.stringify(d?.points));
L = await layoutOf();
check('…median, two tines and the crossbar are drawn (4 lines, 3 handles)', L.lines === 4 && L.handles.length === 3, JSON.stringify({ l: L.lines, h: L.handles.length }));
const pId = d.id;
const h1 = L.handles.find((h) => h.id === 'p1');
await drag({ x: box.x + h1.x, y: box.y + h1.y }, { x: box.x + h1.x + 30, y: box.y + h1.y - 20 });
d = (await drawings()).find((x) => x.id === pId);
check('dragging one handle changes only that point', d.points[1].t !== L.points[1].t && d.points[0].t === L.points[0].t && d.points[2].t === L.points[2].t && d.points[2].p === L.points[2].p);

// Esc cancels a half-finished tool
const nBeforeEsc = (await drawings()).length;
await pickMore('Pitchfork');
await click(at(0.6, 0.8));
await page.keyboard.press('Escape');
await sleep(200);
check('Esc in the middle of a 3-click tool drops the unfinished drawing and keeps the tool', (await drawings()).length === nBeforeEsc && (await moreOn()));
await page.keyboard.press('Escape');
await sleep(200);
check('…a second Esc returns to the cursor', await cursorOn());

// ------------------------------------------------------------------ fib extension
console.log('\n— fib extension —');
await pickMore('Fib extension');
await click(at(0.5, 0.55));
await click(at(0.6, 0.35));
await click(at(0.7, 0.45));
d = await last();
check('three clicks create a Fib extension', d?.tool === 'fibext' && d.points.length === 3, JSON.stringify(d?.tool));
L = await layoutOf();
check('…seven levels are labelled', L.labels.length === 7 && L.labels[0].startsWith('0 (') && L.labels[6].startsWith('2.618 ('), JSON.stringify(L.labels));
const [pa, pb, pc] = d.points;
const lvl = (name) => num(L.labels.find((x) => x.startsWith(name + ' ('))?.match(/\(([^)]*)\)/)[1]);
check('…level 0 is the pullback end, level 1 one swing beyond it, 1.618 at 1.618 swings', Math.abs(lvl('0') - pc.p) < 0.006 && Math.abs(lvl('1') - (pc.p + (pb.p - pa.p))) < 0.006 && Math.abs(lvl('1.618') - (pc.p + (pb.p - pa.p) * 1.618)) < 0.006, JSON.stringify({ l0: lvl('0'), pc: pc.p, l1: lvl('1'), exp1: pc.p + (pb.p - pa.p) }));
check('…the labels follow the direction of the swing (an up-swing projects upwards)', pb.p > pa.p ? lvl('1') > lvl('0') : lvl('1') < lvl('0'));

// ------------------------------------------------------------------ price range
console.log('\n— price range —');
await pickMore('Price range');
await drag(at(0.82, 0.55), at(0.92, 0.72));
d = await last();
check('drag creates a price range', d?.tool === 'pricerange' && d.points.length === 2, JSON.stringify(d?.tool));
L = await layoutOf();
const dPrice = d.points[1].p - d.points[0].p;
const dPct = (dPrice / d.points[0].p) * 100;
check('…its label shows the signed price change', num(L.labels[0]) !== 0 && Math.abs(Math.abs(num(L.labels[0].split('(')[0])) - Math.abs(dPrice)) < 0.006 && L.labels[0].startsWith(dPrice < 0 ? '−' : '+'), `${L.labels[0]} vs ${dPrice}`);
check('…and the percentage', Math.abs(Math.abs(num(L.labels[0].split('(')[1])) - Math.abs(dPct)) < 0.006, `${L.labels[0]} vs ${dPct.toFixed(3)}%`);
check('…dragging down means the price fell (label starts with −)', dPrice < 0 && L.labels[0].startsWith('−'));

// ------------------------------------------------------------------ date range
console.log('\n— date range —');
await pickMore('Date range');
await drag(at(0.46, 0.06), at(0.56, 0.06));
d = await last();
check('drag creates a date range', d?.tool === 'daterange' && d.points.length === 2, JSON.stringify(d?.tool));
L = await layoutOf();
const bars = Math.round(Math.abs(d.points[1].t - d.points[0].t) / 300);
check('…its label shows the number of 5-minute bars and the time span', L.labels[0].startsWith(`${bars} bars · `) && bars > 5, `${L.labels[0]} (expected ${bars} bars)`);
await page.screenshot({ path: path.join(out, 'dt-all.png') });

// ------------------------------------------------------------------ editing: select, style, delete, undo, duplicate
console.log('\n— selecting and editing —');
const all = await drawings();
check('seven drawings exist, one of each new tool', ['arrow', 'ellipse', 'brush', 'pitchfork', 'fibext', 'pricerange', 'daterange'].every((t) => all.some((x) => x.tool === t)) && all.length === 7, all.map((x) => x.tool).join(','));
await page.mouse.click(at(0.2, 0.25).x, at(0.2, 0.25).y); // empty space (nothing is drawn there) → deselect
await sleep(200);
const afterEmpty = await layoutOf();
check('clicking empty space deselects', afterEmpty === null && !(await barVisible()), afterEmpty ? `still selected: ${afterEmpty.tool} ${JSON.stringify(afterEmpty.handles)}` : 'bar still visible');
// pick the arrow again by clicking its shaft (the head handle was moved: take the middle of the actual segment)
const aNow = all.find((x) => x.id === aId);
const aL = await layoutOf(aId);
const mx = (aL.handles[0].x + aL.handles[1].x) / 2;
const my = (aL.handles[0].y + aL.handles[1].y) / 2;
await click({ x: box.x + mx, y: box.y + my });
check('clicking the arrow\'s shaft selects it', (await layoutOf())?.id === aId && (await barVisible()));
await page.click('.draw-bar .swatch[aria-label="Colour #22c55e"]');
await sleep(300);
check('a colour swatch recolours the selected arrow (and it is saved)', (await drawings()).find((x) => x.id === aId).style.color === '#22c55e' && (await saved()).find((x) => x.id === aId).style.color === '#22c55e');
await page.select('.draw-bar select[aria-label="Line width"]', '4');
await sleep(300);
check('the width control changes it too', (await drawings()).find((x) => x.id === aId).style.width === 4);
await page.keyboard.press('Delete');
await sleep(300);
check('Delete removes the selected drawing', (await drawings()).length === 6 && !(await drawings()).some((x) => x.id === aId));
await page.keyboard.down('Control');
await page.keyboard.press('z');
await page.keyboard.up('Control');
await sleep(300);
check('Ctrl+Z brings it back (with its green colour)', (await drawings()).length === 7 && (await drawings()).find((x) => x.id === aId)?.style.color === '#22c55e');
await click({ x: box.x + mx, y: box.y + my }); // select the arrow again (undo leaves nothing selected)
await page.keyboard.down('Control');
await page.keyboard.press('d');
await page.keyboard.up('Control');
await sleep(300);
const dup = await last();
check('Ctrl+D duplicates the selected drawing, moved along in time', (await drawings()).length === 8 && dup.tool === 'arrow' && dup.id !== aId && dup.points[0].t > aNow.points[0].t);

// ------------------------------------------------------------------ persistence
console.log('\n— saved per symbol —');
await sleep(500);
const storedTools = (await saved()).map((x) => x.tool).sort().join(',');
check('everything is saved in the browser', (await saved()).length === 8, storedTools);
const ids = (await drawings()).map((x) => x.id);
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
await until(async () => (await page.evaluate(() => window.__zt.bars())) > 50, 15000);
await sleep(800);
const after = await drawings();
check('after a reload all eight come back with the same points', after.length === 8 && ids.every((i) => after.some((x) => x.id === i)));
const rendered = await Promise.all(ids.map((i) => layoutOf(i)));
check('…and every one is laid out on screen again', rendered.every((r) => r && r.lines + r.polys > 0), JSON.stringify(rendered.map((r) => r && r.tool + ':' + r.lines)));
await page.screenshot({ path: path.join(out, 'dt-reloaded.png') });

// ------------------------------------------------------------------ phone
console.log('\n— phone (touch) —');
const phone = await browser.newPage();
await phone.emulate(KnownDevices['iPhone 13']);
await phone.evaluateOnNewDocument(seed, workspace);
phone.on('pageerror', (e) => errors.push('phone pageerror: ' + e.message));
await phone.goto(URL0, { waitUntil: 'load' });
await phone.waitForFunction(() => window.__zt?.ready, { timeout: 15000 });
await until(async () => (await phone.evaluate(() => window.__zt.bars())) > 30, 15000);
await sleep(800);
await phone.evaluate(() => { [...document.querySelectorAll('.bottom-nav button')].find((b) => /Chart/.test(b.innerText))?.click(); });
await sleep(300);
await phone.evaluate(() => { document.querySelector('[data-testid="phone-draw"]')?.click(); }); // the pen button in the chart header (it replaced the Draw tab)
await sleep(400);
check('phone: the Draw sheet shows the More-tools button', !!(await phone.$('.mobile-draw [data-testid=more-tools]')));
const pb2 = await phone.$eval('.chart-host', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width - 70, h: r.height - 30 }; });
const pat = (fx, fy) => ({ x: pb2.x + fx * pb2.w, y: pb2.y + fy * pb2.h });
await pickMore('Brush', phone, '.mobile-draw');
const range0 = await phone.evaluate(() => window.__zt.range());
const t0 = pat(0.2, 0.5);
await phone.touchscreen.touchStart(t0.x, t0.y);
for (let i = 1; i <= 25; i++) await phone.touchscreen.touchMove(t0.x + i * 6, t0.y + Math.sin(i / 3) * 25);
await phone.touchscreen.touchEnd();
await sleep(400);
const pd = (await phone.evaluate(() => window.__zt.drawings())).at(-1);
check('phone: a finger stroke with the brush is saved', pd?.tool === 'brush' && pd.points.length >= 8, `points ${pd?.points?.length}`);
const range1 = await phone.evaluate(() => window.__zt.range());
check('phone: the chart did not scroll while drawing', JSON.stringify(range0) === JSON.stringify(range1), JSON.stringify({ range0, range1 }));
await pickMore('Ellipse', phone, '.mobile-draw');
const e0 = pat(0.3, 0.2);
const e1 = pat(0.6, 0.4);
await phone.touchscreen.touchStart(e0.x, e0.y);
for (let i = 1; i <= 8; i++) await phone.touchscreen.touchMove(e0.x + ((e1.x - e0.x) * i) / 8, e0.y + ((e1.y - e0.y) * i) / 8);
await phone.touchscreen.touchEnd();
await sleep(400);
const pe = (await phone.evaluate(() => window.__zt.drawings())).at(-1);
check('phone: a finger drag with the ellipse tool is saved', pe?.tool === 'ellipse' && pe.points.length === 2 && pe.points[1].t > pe.points[0].t, JSON.stringify(pe?.tool));
await phone.screenshot({ path: path.join(out, 'dt-phone.png') });
check('phone: no sideways scrolling', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
await phone.close();

check('no unexpected console or page errors', errors.length === 0, errors.slice(0, 4).join(' | '));
const bad = results.filter((x) => !x).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
