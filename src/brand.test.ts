import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BRAND } from './brand';
import { LOGO_MARK } from './app/logoMarks';

describe('HD Chart brand', () => {
  it('has the chosen name, and the mark + word read as the name', () => {
    expect(BRAND.name).toBe('HD Chart');
    expect(`${BRAND.mark} ${BRAND.word}`).toBe(BRAND.name);
  });
  it('the logo numbers the app draws are sane: plain path data inside the mark box, brand blue accent', () => {
    expect(LOGO_MARK.blue).toBe('#2962ff');
    expect(LOGO_MARK.vb.w).toBeGreaterThan(50);
    expect(LOGO_MARK.vb.h).toBeGreaterThan(50);
    expect(LOGO_MARK.baseline).toBeGreaterThan(0);
    expect(LOGO_MARK.baseline).toBeLessThanOrEqual(LOGO_MARK.vb.y + LOGO_MARK.vb.h + 0.01);
    for (const d of [LOGO_MARK.ink, LOGO_MARK.accent]) {
      expect(d).toMatch(/^M[MLHVACZ0-9 .\-]+$/); // only path commands and numbers: nothing that could be markup
      for (const m of d.matchAll(/-?\d+(?:\.\d+)?/g)) expect(Number.isFinite(Number(m[0]))).toBe(true);
    }
    expect(LOGO_MARK.ink.match(/Z/g)!.length).toBeGreaterThanOrEqual(3); // H pieces + D (+ its counter)
  });
  it('the generated logo file is in step with the geometry script', async () => {
    // @ts-expect-error — plain .mjs module without types
    const g = await import('../scripts/hdchart-logo.mjs');
    const m = g.STYLES[LOGO_MARK.style];
    expect(m).toBeDefined();
    expect(m.ink).toBe(LOGO_MARK.ink);
    expect(m.accent).toBe(LOGO_MARK.accent);
    expect(m.vb).toEqual(LOGO_MARK.vb);
    expect(m.baseline).toBe(LOGO_MARK.baseline);
    expect(g.COLORS.blue).toBe(LOGO_MARK.blue);
  });
  it('every style has letters, an accent and a box; the cut style keeps every point inside its box', async () => {
    // @ts-expect-error — plain .mjs module without types
    const g = await import('../scripts/hdchart-logo.mjs');
    expect(g.STYLE_NAMES).toEqual(['cut', 'ligature', 'candles']);
    for (const name of g.STYLE_NAMES as string[]) {
      const m = g.STYLES[name];
      expect(m.ink.length, name).toBeGreaterThan(40);
      expect(m.accent.length, name).toBeGreaterThan(20);
      expect(m.vb.w, name).toBeGreaterThan(50);
      expect(m.vb.h, name).toBeGreaterThan(50);
    }
    for (const n of (g.STYLES.cut.ink as string).matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)) {
      const m = g.STYLES.cut;
      expect(Number(n[1])).toBeGreaterThanOrEqual(m.vb.x - 0.01);
      expect(Number(n[1])).toBeLessThanOrEqual(m.vb.x + m.vb.w + 0.01);
      expect(Number(n[2])).toBeGreaterThanOrEqual(m.vb.y - 0.01);
      expect(Number(n[2])).toBeLessThanOrEqual(m.vb.y + m.vb.h + 0.01);
    }
  });
  it('the cut style leaves no tiny sliver of a letter behind (every piece is a real shape)', async () => {
    // @ts-expect-error — plain .mjs module without types
    const g = await import('../scripts/hdchart-logo.mjs');
    const pieces = (g.STYLES.cut.ink as string).split('Z').filter(Boolean).map((p) => [...p.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])]));
    expect(pieces.length).toBeGreaterThanOrEqual(7);
    for (const pts of pieces) {
      let a = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x1, y1] = pts[i];
        const [x2, y2] = pts[(i + 1) % pts.length];
        a += x1 * y2 - x2 * y1;
      }
      expect(Math.abs(a) / 2).toBeGreaterThan(90); // the crossbar (24 × 22) is the smallest on purpose; anything under 90 would be a sliver
    }
  });
  it('page title, manifest and the web icons agree with the brand', () => {
    expect(fs.readFileSync('index.html', 'utf8')).toContain(`<title>${BRAND.name}</title>`);
    const manifest = JSON.parse(fs.readFileSync('public/manifest.webmanifest', 'utf8'));
    expect(manifest.name).toBe(BRAND.name);
    expect(manifest.short_name).toBe(BRAND.name);
    for (const i of manifest.icons) expect(fs.existsSync(`public/${i.src}`), i.src).toBe(true);
    for (const f of ['favicon.svg', 'icon-32.png', 'apple-touch-icon.png']) expect(fs.existsSync(`public/${f}`), f).toBe(true);
  });
  it('the brand files exist: bare marks, three tiles, two lockups, the options sheet and the wordmark outlines', () => {
    for (const n of ['mark-dark', 'mark-light', 'tile-dark', 'tile-blue', 'tile-white', 'lockup-dark', 'lockup-light']) {
      for (const ext of ['svg', 'png']) expect(fs.existsSync(`brand/hdchart-${n}.${ext}`), `${n}.${ext}`).toBe(true);
    }
    expect(fs.existsSync('brand/hdchart-options.png')).toBe(true);
    const w = JSON.parse(fs.readFileSync('brand/hdchart-wordmark.json', 'utf8'));
    expect(w.text).toBe(BRAND.word);
    expect(w.d.length).toBeGreaterThan(200);
  });
  it('no earlier product name is left in the shipped app text', () => {
    for (const f of ['index.html', 'public/sandbox.html', 'public/manifest.webmanifest', 'public/favicon.svg', 'src/app/TopBar.tsx', 'src/app/Dialogs.tsx', 'src/app/Logo.tsx', 'README.md', 'package.json']) {
      expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/ZeroTerminal|PB CHART|PB Chart|PbChart/);
    }
  });
});
