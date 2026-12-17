// HD Chart logo — geometry and SVG builders. Used by scripts/make-icons.mjs; nothing in the app imports this file
// (the app gets its copy of the numbers from the generated src/app/logoMarks.ts).
//
// The mark is the two letters "HD" drawn as bold geometric shapes, in one of three styles (STYLES below); the word "Chart" is
// set next to it, outlined from Inter (brand/hdchart-wordmark.json, made by scripts/make-wordmark.py), so the lockup reads "HD Chart".
// Everything is plain path data in "mark units" (the letters are 100 units tall) — no masks, no fonts — so a file works in a browser tab,
// Figma, Canva or a video editor. Change a number here, run `node scripts/make-icons.mjs`, and every asset follows.
import fs from 'node:fs';

export const COLORS = { ink: '#050506', white: '#ffffff', blue: '#2962ff', tileDark: '#121214', tileDarkEdge: '#2a2a2f' };
export const TILE = { radius: 0.22 }; // corner radius as a fraction of the tile's side
export const WORD = JSON.parse(fs.readFileSync(new URL('../brand/hdchart-wordmark.json', import.meta.url), 'utf8'));

const r2 = (v) => Number(v.toFixed(2));

// ------------------------------------------------------------------------------------------------ small geometry helpers

const rectPts = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const ptsPath = (pts) => `M${pts.map(([x, y]) => `${r2(x)} ${r2(y)}`).join('L')}Z`;
/** points on a circle arc, a0 → a1 in degrees (0° = right, 90° = down), inclusive */
function arcPts(cx, cy, r, a0, a1, n = 72) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}
/** keep the part of a CONVEX polygon where a·x + b·y + c ≥ 0 (Sutherland–Hodgman); [] when nothing is left */
function clipHalf(pts, a, b, c) {
  const f = ([x, y]) => a * x + b * y + c;
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const fp = f(p);
    const fq = f(q);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out.length >= 3 ? out : [];
}
/** a circle as two arcs (exact) */
const circlePath = (cx, cy, r) => `M${r2(cx + r)} ${r2(cy)}A${r2(r)} ${r2(r)} 0 1 0 ${r2(cx - r)} ${r2(cy)}A${r2(r)} ${r2(r)} 0 1 0 ${r2(cx + r)} ${r2(cy)}Z`;

// ------------------------------------------------------------------------------------------------ the three styles

/** "HD" as convex pieces: H = two stems + crossbar, D = outline + counter (the counter is subtracted with the even-odd rule) */
function hdPieces() {
  const H = [rectPts(0, 0, 22, 100), rectPts(22, 39, 24, 22), rectPts(46, 0, 22, 100)];
  const D = [[88, 0], [116, 0], ...arcPts(116, 50, 50, -90, 90), [116, 100], [88, 100]];
  const counter = [[110, 22], [110, 78], [116, 78], ...arcPts(116, 50, 28, 90, -90)];
  return { H, D, counter };
}

function cutStyle() {
  // a rising line (a price line) slices the letters and ends in a blue dot at the top right.
  // 37°, 11 units wide, 2 units off-centre: found by a search (scripts/_cutsearch idea) so that no letter piece is left as a tiny sliver.
  const deg = 37;
  const off = -2;
  const gap = 11;
  const th = (deg * Math.PI) / 180;
  const ux = Math.cos(th); // direction of the line (rising to the right: y grows downward, so uy is negative)
  const uy = -Math.sin(th);
  const nx = -uy; // unit normal, points down-right
  const ny = ux;
  const C = [84 + nx * off, 50 + ny * off];
  const side = (sign) => [sign * nx, sign * ny, -sign * (nx * C[0] + ny * C[1]) - gap / 2];
  const { H, D, counter } = hdPieces();
  const pieces = [];
  for (const poly of [...H, D, counter]) for (const sg of [1, -1]) {
    const [a, b, c] = side(sg);
    const part = clipHalf(poly, a, b, c);
    if (part.length) pieces.push(part);
  }
  // the dot sits on the slice's own axis, a small gap beyond the D's outer curve
  const dotR = 9.5;
  let sdist = 40;
  while (Math.hypot(C[0] + ux * sdist - 116, C[1] + uy * sdist - 50) < 50 + dotR + 5) sdist += 0.25;
  const dot = { cx: C[0] + ux * sdist, cy: C[1] + uy * sdist, r: dotR };
  const top = dot.cy - dot.r;
  return { vb: { x: 0, y: r2(top), w: r2(Math.max(166, dot.cx + dot.r) + 0.2), h: r2(100 - top) }, baseline: 100, ink: pieces.map(ptsPath).join(''), accent: circlePath(dot.cx, dot.cy, dot.r) };
}

function ligatureStyle() {
  // H and D share the middle stem; a blue full stop sits after the D
  const ink = 'M0 0H22V39H44V0H66A50 50 0 0 1 66 100H44V61H22V100H0ZM66 22V78A28 28 0 0 0 66 22Z';
  return { vb: { x: 0, y: 0, w: 138, h: 100 }, baseline: 100, ink, accent: circlePath(127, 89, 11) };
}

function candlesStyle() {
  // the H is two candlesticks (one white, one blue) with their wicks; the D is solid
  const wickTop = 'M8 4A4 4 0 0 1 16 4V16H8Z';
  const wickBottom = 'M54 112H62V124A4 4 0 0 1 54 124Z';
  const bodyL = 'M0 16H24V112H0Z';
  const bar = 'M24 52H46V76H24Z';
  const bodyR = 'M46 16H70V112H46Z';
  const D = 'M88 16H116A48 48 0 0 1 116 112H88ZM110 38V90H116A26 26 0 0 0 116 38Z';
  return { vb: { x: 0, y: 0, w: 164, h: 128 }, baseline: 112, ink: `${bodyL}${wickTop}${bar}${D}`, accent: `${bodyR}${wickBottom}` };
}

export const STYLES = { cut: cutStyle(), ligature: ligatureStyle(), candles: candlesStyle() };
export const STYLE_NAMES = Object.keys(STYLES);
export const STYLE_LABELS = { cut: 'A · Cut', ligature: 'B · Ligature', candles: 'C · Candles' };
export const DEFAULT_STYLE = 'cut';

// ------------------------------------------------------------------------------------------------ SVG builders

const svgDoc = (vb, body, size, label = 'HD Chart') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${size ? ` width="${size[0]}" height="${size[1]}"` : ''} role="img" aria-label="${label}">${body}</svg>\n`;

/** inner markup of the mark in its own coordinates: letters in `ink`, the accent shapes in `accent` */
export function markInner(style, { ink = COLORS.white, accent = COLORS.blue } = {}) {
  const m = STYLES[style];
  return `<path fill="${ink}" fill-rule="evenodd" d="${m.ink}"/><path fill="${accent}" d="${m.accent}"/>`;
}
const vbOf = (m) => `${m.vb.x} ${m.vb.y} ${m.vb.w} ${m.vb.h}`;

/** the bare mark. theme 'dark' = for dark backgrounds (white letters), 'light' = for light backgrounds (black letters) */
export function markSvg(style, theme = 'dark') {
  const m = STYLES[style];
  return svgDoc(vbOf(m), markInner(style, { ink: theme === 'dark' ? COLORS.white : COLORS.ink }), [Math.round(m.vb.w * 4), Math.round(m.vb.h * 4)], 'HD');
}

/** an app-icon tile 'dark' | 'blue' | 'white', size × size. `fill` = how much of the tile's width the mark may take (a favicon uses more);
 *  round = false makes a square tile (iOS rounds its own corners) */
export function tileSvg(style, kind = 'dark', size = 512, { edge = kind === 'dark', round = true, fill = 0.64 } = {}) {
  const m = STYLES[style];
  const bg = { dark: COLORS.tileDark, blue: COLORS.blue, white: COLORS.white }[kind];
  const ink = { dark: COLORS.white, blue: COLORS.white, white: COLORS.ink }[kind];
  const accent = kind === 'blue' ? COLORS.ink : COLORS.blue;
  const s = Math.min((fill * size) / m.vb.w, (0.56 * size) / m.vb.h);
  const tx = (size - m.vb.w * s) / 2 - m.vb.x * s;
  const ty = (size - m.vb.h * s) / 2 - m.vb.y * s;
  const e = edge ? size * 0.006 : 0;
  const rect = `<rect x="${r2(e / 2)}" y="${r2(e / 2)}" width="${r2(size - e)}" height="${r2(size - e)}" rx="${round ? r2(TILE.radius * size) : 0}" fill="${bg}"${edge ? ` stroke="${COLORS.tileDarkEdge}" stroke-width="${r2(e)}"` : ''}/>`;
  const body = `${rect}<g transform="translate(${r2(tx)} ${r2(ty)}) scale(${r2(s)})">${markInner(style, { ink, accent })}</g>`;
  return svgDoc(`0 0 ${size} ${size}`, body, size > 64 ? [256, 256] : null);
}

/** the mark with the word "Chart" after it, sitting on the letters' baseline. theme 'dark' = white lettering, 'light' = black lettering */
export function lockupSvg(style, theme = 'dark', pad = 24) {
  const m = STYLES[style];
  const ink = theme === 'dark' ? COLORS.white : COLORS.ink;
  const gap = 18;
  const wx = m.vb.x + m.vb.w + gap - WORD.x0; // where the word's origin goes, so its first letter starts `gap` after the mark
  const right = wx + WORD.x1;
  const x0 = m.vb.x - pad;
  const y0 = m.vb.y - pad;
  const w = right - m.vb.x + 2 * pad;
  const h = m.vb.h + 2 * pad;
  const body = `${markInner(style, { ink })}<path fill="${ink}" transform="translate(${r2(wx)} ${m.baseline})" d="${WORD.d}"/>`;
  return svgDoc(`${r2(x0)} ${r2(y0)} ${r2(w)} ${r2(h)}`, body, [Math.round(w * 2), Math.round(h * 2)]);
}

/** the numbers the app needs for the chosen style, as TypeScript source (src/app/logoMarks.ts) */
export function logoMarksTs(style) {
  const m = STYLES[style];
  return `// GENERATED by scripts/make-icons.mjs from the HD Chart logo geometry (scripts/hdchart-logo.mjs) — do not edit by hand.
// Style "${style}". The mark in its own coordinate system; the letters take the text colour, the accent shapes are brand blue.
export const LOGO_MARK = {
  style: '${style}',
  vb: { x: ${m.vb.x}, y: ${m.vb.y}, w: ${m.vb.w}, h: ${m.vb.h} },
  /** y of the letters' bottom edge (the line the word "Chart" sits on) */
  baseline: ${m.baseline},
  /** the letters (fill-rule evenodd) */
  ink: '${m.ink}',
  /** the blue shapes */
  accent: '${m.accent}',
  blue: '${COLORS.blue}',
} as const;
`;
}
