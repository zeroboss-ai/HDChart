// Regenerate every HD Chart logo file from the geometry in scripts/hdchart-logo.mjs:
//   node scripts/make-icons.mjs [cut|ligature|candles]        then:  npm run build
// Writes  brand/hdchart-*.svg|png        (mark, app-icon tiles, lockups — for slides, thumbnails, stores, social) in the chosen style
//         brand/options/<style>/*.svg    the other styles' files, brand/hdchart-options.png the three side by side
//         public/favicon.svg, icon-32/192/512.png, apple-touch-icon.png   (what the browser and a phone home screen use)
//         src/app/logoMarks.ts           (the numbers the in-app logo is drawn from)
// The PNGs are rendered with the Chrome that the browser tests already use. The word "Chart" comes from brand/hdchart-wordmark.json
// (python3 scripts/make-wordmark.py).
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { COLORS, DEFAULT_STYLE, STYLES, STYLE_LABELS, STYLE_NAMES, lockupSvg, logoMarksTs, markSvg, tileSvg } from './hdchart-logo.mjs';

const style = process.argv[2] ?? DEFAULT_STYLE;
if (!STYLES[style]) throw new Error(`unknown style "${style}" — use one of ${Object.keys(STYLES).join(', ')}`);

const FAVICON_FILL = 0.84; // tiny icons (tab, 16–32 px) get a bigger mark than the app-icon artwork so the letters stay readable

const write = (f, s) => fs.writeFileSync(f, s);
fs.mkdirSync('brand/options', { recursive: true });

// ---- vector files: the chosen style
const vectorsFor = (st, dir) => ({
  [`${dir}/hdchart-mark-dark.svg`]: markSvg(st, 'dark'),
  [`${dir}/hdchart-mark-light.svg`]: markSvg(st, 'light'),
  [`${dir}/hdchart-tile-dark.svg`]: tileSvg(st, 'dark', 512),
  [`${dir}/hdchart-tile-blue.svg`]: tileSvg(st, 'blue', 512),
  [`${dir}/hdchart-tile-white.svg`]: tileSvg(st, 'white', 512),
  [`${dir}/hdchart-lockup-dark.svg`]: lockupSvg(st, 'dark'),
  [`${dir}/hdchart-lockup-light.svg`]: lockupSvg(st, 'light'),
});
for (const [f, s] of Object.entries(vectorsFor(style, 'brand'))) write(f, s);
write('public/favicon.svg', tileSvg(style, 'dark', 64, { edge: false, fill: FAVICON_FILL }));
write('src/app/logoMarks.ts', logoMarksTs(style));
// the other styles' vectors, so a different choice is one command away (and the files can be opened and compared)
fs.rmSync('brand/options', { recursive: true, force: true });
for (const st of STYLE_NAMES) {
  if (st === style) continue;
  fs.mkdirSync(`brand/options/${st}`, { recursive: true });
  for (const [f, s] of Object.entries(vectorsFor(st, `brand/options/${st}`))) write(f, s);
}

// ---- PNG files
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
async function png(svg, out, w, h, bg) {
  const p = await browser.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await p.setContent(`<style>body{margin:0;background:${bg ?? 'transparent'}}svg{display:block;width:${w}px;height:${h}px}</style>${svg}`);
  await p.screenshot({ path: out, omitBackground: !bg });
  await p.close();
}
const vbSize = (svg) => {
  const m = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  return [Number(m[1]), Number(m[2])];
};
for (const k of ['dark', 'blue', 'white']) await png(tileSvg(style, k, 1024), `brand/hdchart-tile-${k}.png`, 1024, 1024);
for (const t of ['dark', 'light']) {
  const mk = markSvg(style, t);
  const [mw, mh] = vbSize(mk);
  await png(mk, `brand/hdchart-mark-${t}.png`, 1400, Math.round((1400 * mh) / mw));
  const lock = lockupSvg(style, t);
  const [lw, lh] = vbSize(lock);
  await png(lock, `brand/hdchart-lockup-${t}.png`, 2000, Math.round((2000 * lh) / lw));
}
await png(tileSvg(style, 'dark', 512), 'public/icon-512.png', 512, 512);
await png(tileSvg(style, 'dark', 192), 'public/icon-192.png', 192, 192);
await png(tileSvg(style, 'dark', 64, { edge: false, fill: FAVICON_FILL }), 'public/icon-32.png', 32, 32);
await png(tileSvg(style, 'dark', 180, { edge: false, round: false }), 'public/apple-touch-icon.png', 180, 180); // iOS rounds the corners itself

// ---- the three styles side by side (a picture to look at and choose from)
const inline = (svg, w, h) => svg.replace(/ width="\d+" height="\d+"/, '').replace('<svg ', `<svg width="${w}" height="${h}" `);
let html = `<style>body{margin:0;background:#0b0e14;color:#9aa3b2;font:500 15px Inter,sans-serif;padding:28px 32px;width:1536px}
.row{display:flex;gap:22px;align-items:center;margin:0 0 30px;padding-bottom:30px;border-bottom:1px solid #1e232d}.row:last-child{border:0;margin:0;padding:0}
.l{width:120px;font:700 17px Inter;color:#fff;line-height:1.3}.l small{display:block;font:500 13px Inter;color:#9aa3b2;margin-top:6px}
.card{padding:18px 22px;border-radius:14px;display:flex;align-items:center;height:92px}.lt{background:#fff}.dk{background:#121214;border:1px solid #2a2a2f}
.row{flex-wrap:wrap}.small{display:flex;gap:14px;align-items:center;flex-basis:100%;margin-left:142px}.small span{color:#9aa3b2;font:500 13px Inter;margin-right:6px}</style>`;
const notes = { cut: 'A price line slices the letters and ends in a blue dot', ligature: 'H and D share one stem; a blue full stop', candles: 'The H is two candlesticks, one white and one blue' };
for (const st of STYLE_NAMES) {
  const lock = (t) => {
    const s = lockupSvg(st, t);
    const [w, h] = vbSize(s);
    return inline(s, Math.round((92 * w) / h), 92);
  };
  html += `<div class="row"><div class="l">${STYLE_LABELS[st]}<small>${notes[st]}</small></div>
    ${['dark', 'blue', 'white'].map((k) => inline(tileSvg(st, k, 512), 190, 190)).join('')}
    <div class="card dk">${lock('dark')}</div><div class="card lt">${lock('light')}</div>
    <div class="small"><span>at icon sizes</span>${[16, 24, 32, 48].map((px) => inline(tileSvg(st, 'dark', 64, { edge: false, fill: FAVICON_FILL }), px, px)).join('')}</div></div>`;
}
const sheet = await browser.newPage();
await sheet.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
await sheet.setContent(html);
await sheet.screenshot({ path: 'brand/hdchart-options.png', fullPage: true });
await sheet.close();
await browser.close();
console.log(`HD Chart logo files written, style "${style}" (brand/, public/, src/app/logoMarks.ts). Now run: npm run build`);
void COLORS;
