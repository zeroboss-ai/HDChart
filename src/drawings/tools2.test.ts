// The second wave of drawing tools: arrow, ellipse, brush, Fib extension, pitchfork, price range, date range.
import { describe, expect, it } from 'vitest';
import { arrowHead, ellipsePoints, fibExtLevels, pitchfork } from './geometry';
import { applyHandle, hitBody, hitHandle, layoutDrawing, moveDrawing, type View } from './layout';
import { FIBEXT_LEVELS, MAX_BRUSH_POINTS, TOOL_DEFS, newDrawingId, validateDrawings, type Drawing } from './model';

// 1000×500 pane: time t → x = t, price p → y = (100 − p) × 5
const view: View = { w: 1000, h: 500, interval: 60, fmt: (p) => p.toFixed(2), X: (t) => t, Y: (p) => (100 - p) * 5 };
const mk = (tool: Drawing['tool'], points: { t: number; p: number }[], extra: Partial<Drawing> = {}): Drawing => ({ id: newDrawingId(), tool, points, style: { ...TOOL_DEFS[tool].style }, createdAt: 0, ...extra });

describe('geometry helpers', () => {
  it('arrowHead: tip at the end, base behind it, symmetric', () => {
    const h = arrowHead(0, 0, 100, 0, 10);
    expect(h).toHaveLength(6);
    expect(h.slice(0, 2)).toEqual([100, 0]); // tip
    expect(h[2]).toBeCloseTo(90); // base is 10 px back
    expect(h[3]).toBeCloseTo(4.5);
    expect(h[4]).toBeCloseTo(90);
    expect(h[5]).toBeCloseTo(-4.5);
  });
  it('arrowHead: a very short arrow is all head, a zero-length one is nothing', () => {
    const h = arrowHead(0, 0, 4, 0, 10);
    expect(h[2]).toBeCloseTo(0);
    expect(arrowHead(5, 5, 5, 5, 10)).toEqual([]);
  });
  it('arrowHead points along any direction', () => {
    const h = arrowHead(0, 0, 0, -50, 8); // straight up the screen
    expect(h.slice(0, 2)).toEqual([0, -50]);
    expect(h[3]).toBeCloseTo(-42);
    expect(h[2]).toBeCloseTo(-h[4]);
  });
  it('ellipsePoints: every point is on the ellipse and the extremes touch the box', () => {
    const pts = ellipsePoints(100, 100, 300, 200, 48);
    expect(pts).toHaveLength(96);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const k = ((pts[i] - 200) / 100) ** 2 + ((pts[i + 1] - 150) / 50) ** 2;
      expect(k).toBeCloseTo(1, 9);
      minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]);
      minY = Math.min(minY, pts[i + 1]); maxY = Math.max(maxY, pts[i + 1]);
    }
    expect([minX, maxX]).toEqual([100, 300]);
    expect(minY).toBeCloseTo(100, 6);
    expect(maxY).toBeCloseTo(200, 6);
  });
  it('ellipsePoints does not care which corner comes first', () => {
    const a = ellipsePoints(300, 200, 100, 100, 8);
    const b = ellipsePoints(100, 100, 300, 200, 8);
    for (let i = 0; i < a.length; i++) expect(a[i]).toBeCloseTo(b[i], 9);
  });
  it('fibExtLevels: projected from the pullback end by multiples of the first swing', () => {
    const up = fibExtLevels(100, 200, 150, [0, 0.618, 1, 1.618]);
    expect(up.map((x) => x.price)).toEqual([150, 150 + 61.8, 250, 150 + 161.8]);
    const down = fibExtLevels(200, 100, 150, [0, 1, 2]); // a falling swing projects downwards
    expect(down.map((x) => x.price)).toEqual([150, 50, -50]);
  });
  it('pitchfork: median goes through the middle of the crossbar', () => {
    const pf = pitchfork({ x: 0, y: 0 }, { x: 10, y: -10 }, { x: 10, y: 10 });
    expect(pf.mid).toEqual({ x: 10, y: 0 });
    expect(pf.dir).toEqual({ x: 10, y: 0 });
    const tilted = pitchfork({ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 40, y: 20 });
    expect(tilted.mid).toEqual({ x: 30, y: 10 });
    expect(tilted.dir).toEqual({ x: 30, y: 10 });
  });
});

describe('model: the new tools', () => {
  it('all seven are defined with a label and a hint', () => {
    for (const t of ['arrow', 'ellipse', 'brush', 'fibext', 'pitchfork', 'pricerange', 'daterange'] as const) {
      expect(TOOL_DEFS[t].label.length).toBeGreaterThan(2);
      expect(TOOL_DEFS[t].hint.length).toBeGreaterThan(5);
    }
    expect(TOOL_DEFS.brush.freehand).toBe(true);
    expect(TOOL_DEFS.fibext.style.levels).toEqual(FIBEXT_LEVELS);
  });
  it('point counts are enforced when loading saved drawings', () => {
    const two = [{ t: 1, p: 1 }, { t: 2, p: 2 }];
    const three = [...two, { t: 3, p: 3 }];
    expect(validateDrawings([mk('arrow', two), mk('ellipse', two), mk('pricerange', two), mk('daterange', two)])).toHaveLength(4);
    expect(validateDrawings([mk('arrow', three), mk('arrow', two.slice(0, 1))])).toHaveLength(0);
    expect(validateDrawings([mk('pitchfork', three), mk('fibext', three)])).toHaveLength(2);
    expect(validateDrawings([mk('pitchfork', two), mk('fibext', two)])).toHaveLength(0);
  });
  it('a brush stroke needs 2…500 points', () => {
    const stroke = (n: number) => mk('brush', Array.from({ length: n }, (_, i) => ({ t: i, p: i })));
    expect(validateDrawings([stroke(1)])).toHaveLength(0);
    expect(validateDrawings([stroke(2)])).toHaveLength(1);
    expect(validateDrawings([stroke(MAX_BRUSH_POINTS)])).toHaveLength(1);
    expect(validateDrawings([stroke(MAX_BRUSH_POINTS + 1)])).toHaveLength(0);
  });
  it('a brush stroke with a corrupt point loses just that point', () => {
    const d = mk('brush', [{ t: 1, p: 1 }, { t: 2, p: 2 }, { t: 3, p: 3 }]);
    const raw = JSON.parse(JSON.stringify(d));
    raw.points[1] = { t: 'x', p: null };
    expect(validateDrawings([raw])[0].points).toHaveLength(2);
  });
  it('JSON round trip keeps the new tools intact', () => {
    const ds = [
      mk('arrow', [{ t: 10, p: 50 }, { t: 90, p: 80 }]),
      mk('pitchfork', [{ t: 10, p: 50 }, { t: 50, p: 80 }, { t: 60, p: 40 }]),
      mk('brush', [{ t: 1, p: 1 }, { t: 2, p: 5 }, { t: 3, p: 2 }]),
    ];
    const back = validateDrawings(JSON.parse(JSON.stringify(ds)));
    expect(back.map((d) => ({ tool: d.tool, points: d.points }))).toEqual(ds.map((d) => ({ tool: d.tool, points: d.points })));
  });
});

describe('arrow', () => {
  const d = mk('arrow', [{ t: 100, p: 50 }, { t: 400, p: 50 }]); // horizontal at y=250
  const L = layoutDrawing(d, view);
  it('is a line plus a filled head at the end', () => {
    expect(L.lines).toHaveLength(1);
    expect(L.polys).toHaveLength(1);
    expect(L.polys[0].pts.slice(0, 2)).toEqual([400, 250]);
    expect(L.polys[0].fill).toBe(d.style.color);
    expect(L.handles.map((h) => h.id)).toEqual(['p0', 'p1']);
  });
  it('hits on the shaft and on the head, not beside it', () => {
    expect(hitBody(L, 250, 250, 6)).toBe(true);
    expect(hitBody(L, 395, 252, 6)).toBe(true);
    expect(hitBody(L, 250, 270, 6)).toBe(false);
  });
  it('dragging the head moves only the head', () => {
    const moved = applyHandle(d, 'p1', 500, 60, 60);
    expect(moved.points).toEqual([{ t: 100, p: 50 }, { t: 500, p: 60 }]);
  });
});

describe('ellipse', () => {
  const d = mk('ellipse', [{ t: 100, p: 80 }, { t: 300, p: 40 }]); // box x 100..300, y 100..300
  const L = layoutDrawing(d, view);
  it('is a filled ring with four corner handles', () => {
    expect(L.polys).toHaveLength(1);
    expect(L.lines).toHaveLength(48);
    expect(L.handles.map((h) => h.id)).toEqual(['a', 'b', 'c', 'd']);
  });
  it('hits inside and on the outline, not in the corners of its box', () => {
    expect(hitBody(L, 200, 200, 6)).toBe(true);
    expect(hitBody(L, 102, 200, 6)).toBe(true);
    expect(hitBody(L, 104, 104, 6)).toBe(false);
    expect(hitBody(L, 400, 200, 6)).toBe(false);
  });
  it('corner handles resize like a rectangle', () => {
    const moved = applyHandle(d, 'c', 350, 90, 60); // top-right: right edge time, top price
    expect(moved.points).toEqual([{ t: 100, p: 90 }, { t: 350, p: 40 }]);
    expect(hitHandle(L, 301, 101, 10)?.id).toBe('c');
  });
});

describe('brush', () => {
  const pts = [0, 1, 2, 3, 4].map((i) => ({ t: 100 + i * 50, p: 50 + (i % 2) * 10 }));
  const d = mk('brush', pts);
  const L = layoutDrawing(d, view);
  it('is one segment per gap, with move-grips (no reshape handles)', () => {
    expect(L.lines).toHaveLength(4);
    expect(L.polys).toHaveLength(0);
    expect(L.handles.map((h) => h.id)).toEqual(['mv', 'mv', 'mv']);
    expect(layoutDrawing(mk('brush', pts.slice(0, 2)), view).handles).toHaveLength(2);
  });
  it('hits on the stroke only', () => {
    expect(hitBody(L, 125, 225, 6)).toBe(true); // between the first two points
    expect(hitBody(L, 125, 150, 6)).toBe(false);
  });
  it('moves as a whole', () => {
    const m = moveDrawing(d, 30, -5);
    expect(m.points.map((p) => [p.t, p.p])).toEqual(pts.map((p) => [p.t + 30, p.p - 5]));
  });
  it('a stroke that is partly off-screen to the right still draws (future bars)', () => {
    const far = mk('brush', [{ t: 900, p: 50 }, { t: 1500, p: 60 }]);
    expect(layoutDrawing(far, view).lines).toHaveLength(1);
  });
});

describe('fib extension', () => {
  // swing A 50 → B 70 (up 20), pullback C 60: 1.0 → 80, 1.618 → 92.36, 0 → 60
  const d = mk('fibext', [{ t: 100, p: 50 }, { t: 200, p: 70 }, { t: 300, p: 60 }]);
  const L = layoutDrawing(d, view);
  it('draws one line and label per level plus the two connecting dashes', () => {
    expect(L.lines).toHaveLength(FIBEXT_LEVELS.length + 2);
    expect(L.labels).toHaveLength(FIBEXT_LEVELS.length);
    expect(L.handles.map((h) => h.id)).toEqual(['p0', 'p1', 'p2']);
  });
  it('puts level 0 at the pullback and level 1 one swing above it', () => {
    const y = (p: number) => (100 - p) * 5;
    const row = (lv: number) => L.labels.find((l) => l.text.startsWith(`${lv} (`))!;
    expect(row(0).y + 7).toBeCloseTo(y(60));
    expect(row(1).y + 7).toBeCloseTo(y(80));
    expect(row(1.618).text).toContain('92.36');
  });
  it('the level lines start at the pullback and run to the right', () => {
    const lvl1 = L.lines.find((l) => Math.abs(l.y1 - 100 * 0 - (100 - 80) * 5) < 1e-6 && l.y1 === l.y2)!;
    expect(lvl1.x1).toBe(300);
    expect(lvl1.x2).toBeGreaterThan(300);
  });
  it('extend-right runs to the edge of the pane', () => {
    const e = layoutDrawing({ ...d, style: { ...d.style, extendRight: true } }, view);
    expect(Math.max(...e.lines.map((l) => l.x2))).toBe(1000);
  });
});

describe('pitchfork', () => {
  // pivot (100, 60) → y 200; swing high (200, 80) → y 100; swing low (200, 40) → y 300. Crossbar middle (200, y 200).
  const d = mk('pitchfork', [{ t: 100, p: 60 }, { t: 200, p: 80 }, { t: 200, p: 40 }]);
  const L = layoutDrawing(d, view);
  it('draws median, two parallel tines and the crossbar', () => {
    expect(L.lines).toHaveLength(4);
    expect(L.handles.map((h) => h.id)).toEqual(['p0', 'p1', 'p2']);
    expect(L.polys).toHaveLength(2);
  });
  it('the median runs from the pivot through the crossbar middle to the edge', () => {
    const med = L.lines.find((l) => l.x1 === 100 && l.y1 === 200)!;
    expect(med.y2).toBeCloseTo(200);
    expect(med.x2).toBeCloseTo(1000);
  });
  it('each outer tine starts at its handle and is parallel to the median', () => {
    const up = L.lines.find((l) => l.x1 === 200 && l.y1 === 100 && l.x2 > 200)!;
    const lo = L.lines.find((l) => l.x1 === 200 && l.y1 === 300 && l.x2 > 200)!;
    expect(up.y2).toBeCloseTo(100);
    expect(lo.y2).toBeCloseTo(300);
  });
  it('a sloped pitchfork keeps the tines parallel to the median', () => {
    const s = mk('pitchfork', [{ t: 100, p: 40 }, { t: 200, p: 70 }, { t: 250, p: 55 }]);
    const l = layoutDrawing(s, view);
    const slope = (ln: { x1: number; y1: number; x2: number; y2: number }) => (ln.y2 - ln.y1) / (ln.x2 - ln.x1);
    const [a, b, c] = l.lines.filter((x) => Math.abs(x.x2 - x.x1) > 1 && x.dash === undefined);
    expect(slope(a)).toBeCloseTo(slope(b), 6);
    expect(slope(b)).toBeCloseTo(slope(c), 6);
  });
  it('hits on the median and on a tine, misses far away', () => {
    expect(hitBody(L, 600, 200, 6)).toBe(true);
    expect(hitBody(L, 600, 100, 6)).toBe(true);
    expect(hitBody(L, 600, 450, 6)).toBe(false);
  });
  it('a degenerate fork (pivot on the crossbar middle) does not crash', () => {
    const z = mk('pitchfork', [{ t: 200, p: 60 }, { t: 200, p: 80 }, { t: 200, p: 40 }]);
    expect(() => layoutDrawing(z, view)).not.toThrow();
  });
});

describe('price range', () => {
  const up = mk('pricerange', [{ t: 100, p: 50 }, { t: 300, p: 60 }]);
  const down = mk('pricerange', [{ t: 100, p: 60 }, { t: 300, p: 50 }]);
  it('labels the move with its size and percentage, signed', () => {
    expect(layoutDrawing(up, view).labels[0].text).toBe('+10.00 (+20.00%)');
    expect(layoutDrawing(down, view).labels[0].text).toBe('−10.00 (−16.67%)');
  });
  it('is a band between the two prices with an arrow in the middle', () => {
    const L = layoutDrawing(up, view);
    expect(L.polys.length).toBeGreaterThanOrEqual(2);
    expect(L.lines).toHaveLength(3);
    const arrow = L.lines.find((l) => l.x1 === l.x2)!;
    expect(arrow.x1).toBe(200);
    expect([arrow.y1, arrow.y2]).toEqual([250, 200]);
  });
  it('hits inside the band, not outside it', () => {
    const L = layoutDrawing(up, view);
    expect(hitBody(L, 150, 225, 6)).toBe(true);
    expect(hitBody(L, 150, 400, 6)).toBe(false);
  });
  it('two points at the same time still give a visible band', () => {
    const L = layoutDrawing(mk('pricerange', [{ t: 100, p: 50 }, { t: 100, p: 60 }]), view);
    const top = L.lines.find((l) => l.y1 === l.y2)!;
    expect(top.x2 - top.x1).toBeGreaterThanOrEqual(40);
  });
});

describe('date range', () => {
  const d = mk('daterange', [{ t: 100, p: 50 }, { t: 700, p: 70 }]); // 600 s = 10 bars of 60 s
  const L = layoutDrawing(d, view);
  it('labels the bars and the duration', () => {
    expect(L.labels[0].text).toBe('10 bars · 10m');
  });
  it('marks both ends with full-height lines and an arrow across', () => {
    const vertical = L.lines.filter((l) => l.x1 === l.x2);
    expect(vertical.map((l) => l.x1).sort((a, b) => a - b)).toEqual([100, 700]);
    expect(vertical.every((l) => l.y1 === 0 && l.y2 === 500)).toBe(true);
    expect(L.lines.some((l) => l.y1 === l.y2 && l.x1 === 100 && l.x2 === 700)).toBe(true);
  });
  it('the tinted band is not clickable (it would block panning across the whole chart)', () => {
    expect(hitBody(L, 400, 450, 6)).toBe(false);
    expect(hitBody(L, 100, 450, 6)).toBe(true);
    expect(hitBody(L, 400, 200, 6)).toBe(true); // the arrow across (mid price 60 → y 200)
  });
  it('right-to-left works and reads the same', () => {
    const r = layoutDrawing(mk('daterange', [{ t: 700, p: 70 }, { t: 100, p: 50 }]), view);
    expect(r.labels[0].text).toBe('10 bars · 10m');
  });
});
