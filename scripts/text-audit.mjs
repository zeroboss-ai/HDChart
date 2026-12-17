// How big and how readable is the text in the real UI? Opens the built app (dark and light) on the simulated symbols, reads every visible piece of text and
// reports: share of characters by font size, share below WCAG AA contrast (4.5:1, against the nearest solid background), share in the monospace number font.
// Usage: npm run build && node scripts/text-audit.mjs
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import puppeteer from 'puppeteer-core';
const root = path.resolve(process.env.ROOT ?? 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => { let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/') p = '/index.html'; const f = path.join(root, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' }); fs.createReadStream(f).pipe(res); });
await new Promise((r) => server.listen(4186, r));
const INDS = ['ema', 'bbands', 'rsi'].map((d, i) => ({ uid: 'i' + i, defId: d, inputs: d === 'ema' ? { length: 21 } : {}, visible: true }));
const ws = (theme) => ({ v: 1, layout: '1', panels: [{ id: 'p0', symbolId: 'SIM:DEMO', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: INDS, volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'p0', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme, tz: 'Asia/Kolkata', watchlist: ['SIM:DEMO', 'SIM:VOLATILE', 'SIM:INDEX'], magnet: 'off' });
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const lum = ([r, g, bl]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl); };
for (const theme of ['dark', 'light']) {
  const page = await b.newPage(); await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument((w) => localStorage.setItem('zt.workspace.v1', JSON.stringify(w)), ws(theme));
  await page.goto('http://localhost:4186/', { waitUntil: 'load' }); await page.waitForSelector('.panel canvas'); await new Promise((r) => setTimeout(r, 2500));
  const rows = await page.evaluate(() => {
    const out = [];
    const parse = (s) => { const cm = s.match(/color\(srgb ([^)]+)\)/); if (cm) { const q = cm[1].split('/'); const v = q[0].trim().split(/\s+/).map(Number); return { r: v[0] * 255, g: v[1] * 255, b: v[2] * 255, a: q[1] ? Number(q[1]) : 1 }; } const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
    const bgOf = (el) => { let c = { r: 10, g: 13, b: 19 }; const chain = []; for (let e = el; e; e = e.parentElement) chain.push(e); let base = null; for (const e of chain) { const p = parse(getComputedStyle(e).backgroundColor); if (p && p.a > 0.5) { base = p; break; } } return base ?? c; };
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = n.textContent.trim(); if (!t) continue; const el = n.parentElement; const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue; const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const fg = parse(cs.color); const bg = bgOf(el);
      out.push({ t: t.slice(0, 28), size: parseFloat(cs.fontSize), weight: cs.fontWeight, fam: cs.fontFamily.split(',')[0].replace(/['"]/g, ''), fg, bg, cls: (el.className?.baseVal ?? el.className ?? '').toString().slice(0, 30), chars: t.length });
    }
    return out;
  });
  const lumOf = (c) => lum([c.r, c.g, c.b]);
  const contrast = (a, bb) => { const x = lumOf(a), y = lumOf(bb); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const total = rows.reduce((s, r) => s + r.chars, 0);
  const bySize = {};
  for (const r of rows) { const k = r.size <= 11 ? '≤11px' : r.size < 13 ? '11.5–12.5px' : r.size < 15 ? '13–14.5px' : '15px+'; bySize[k] = (bySize[k] ?? 0) + r.chars; }
  const low = rows.filter((r) => contrast(r.fg, r.bg) < 4.5);
  const lowChars = low.reduce((s, r) => s + r.chars, 0);
  const mono = rows.filter((r) => /JetBrains/.test(r.fam)).reduce((s, r) => s + r.chars, 0);
  console.log(`\n=== ${theme} · ${rows.length} text items, ${total} characters on screen`);
  console.log('share of characters by size:', Object.entries(bySize).map(([k, v]) => `${k} ${((v / total) * 100).toFixed(0)}%`).join(' · '));
  console.log(`characters below WCAG AA contrast (4.5:1): ${((lowChars / total) * 100).toFixed(0)}%   ·   in the monospace number font: ${((mono / total) * 100).toFixed(0)}%`);
  const worst = low.sort((a, b) => contrast(a.fg, a.bg) - contrast(b.fg, b.bg)).slice(0, 8);
  console.log('faintest:', worst.map((r) => `"${r.t}" ${r.size}px ${contrast(r.fg, r.bg).toFixed(1)}:1`).join(' | '));
  const small = rows.filter((r) => r.size <= 11).sort((a, b) => a.size - b.size).slice(0, 8);
  console.log('smallest:', small.map((r) => `"${r.t}" ${r.size}px`).join(' | '));
  await page.screenshot({ path: `scripts/out/text-before-${theme}.png` });
  await page.close();
}
await b.close(); server.close();
