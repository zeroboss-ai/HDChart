// Drawing model: types, tool definitions, validation of persisted data. No DOM, no chart.

export type ToolId =
  | 'cursor'
  | 'trendline'
  | 'ray'
  | 'hline'
  | 'vline'
  | 'rect'
  | 'fib'
  | 'long'
  | 'short'
  | 'text'
  | 'measure'
  | 'channel'
  | 'arrow'
  | 'ellipse'
  | 'brush'
  | 'fibext'
  | 'pitchfork'
  | 'pricerange'
  | 'daterange';
export type LineStyleName = 'solid' | 'dashed' | 'dotted';

export interface Point {
  /** UNIX seconds (may lie beyond the last bar: drawings extend into the future) */
  t: number;
  p: number;
}

export interface DrawingStyle {
  color: string;
  width: number;
  lineStyle: LineStyleName;
  fill?: string;
  extendLeft?: boolean;
  extendRight?: boolean;
  fontSize?: number;
  levels?: number[];
  showLabels?: boolean;
}

export interface Drawing {
  id: string;
  tool: Exclude<ToolId, 'cursor'>;
  points: Point[];
  style: DrawingStyle;
  text?: string;
  locked?: boolean;
  hidden?: boolean;
  createdAt: number;
}

export const PALETTE = ['#2962ff', '#f59e0b', '#22c55e', '#ef4444', '#a855f7', '#e5e7eb'];
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
/** trend-based fib extension: projected from the third point by multiples of the first swing */
export const FIBEXT_LEVELS = [0, 0.618, 1, 1.272, 1.618, 2, 2.618];
/** a freehand stroke is thinned while drawing; this is the hard cap on its points (also enforced when loading saved data) */
export const MAX_BRUSH_POINTS = 500;

export interface ToolDef {
  label: string;
  /** clicks needed to complete (position tools complete on one click and derive the other points); for a freehand tool, the minimum */
  points: number;
  /** drawn by holding the pointer down and moving (any number of points) */
  freehand?: boolean;
  hint: string;
  style: DrawingStyle;
}

const base = (color: string, extra: Partial<DrawingStyle> = {}): DrawingStyle => ({ color, width: 2, lineStyle: 'solid', ...extra });

export const TOOL_DEFS: Record<Exclude<ToolId, 'cursor'>, ToolDef> = {
  trendline: { label: 'Trend line', points: 2, hint: 'Click the start, then the end (or drag)', style: base(PALETTE[0]) },
  ray: { label: 'Ray', points: 2, hint: 'Click the start, then a point to extend through', style: base(PALETTE[0], { extendRight: true }) },
  hline: { label: 'Horizontal line', points: 1, hint: 'Click to place a price level', style: base(PALETTE[1], { lineStyle: 'dashed', width: 1 }) },
  vline: { label: 'Vertical line', points: 1, hint: 'Click to place a time marker', style: base(PALETTE[5], { lineStyle: 'dashed', width: 1 }) },
  rect: { label: 'Rectangle', points: 2, hint: 'Click one corner, then the opposite (or drag)', style: base(PALETTE[0], { width: 1, fill: 'rgba(41,98,255,0.14)' }) },
  fib: { label: 'Fib retracement', points: 2, hint: 'Click the swing start, then the swing end', style: base('#9ca3af', { width: 1, levels: FIB_LEVELS, showLabels: true }) },
  long: { label: 'Long position', points: 1, hint: 'Click the entry; drag handles to set stop & target', style: base(PALETTE[2], { width: 1 }) },
  short: { label: 'Short position', points: 1, hint: 'Click the entry; drag handles to set stop & target', style: base(PALETTE[3], { width: 1 }) },
  text: { label: 'Text note', points: 1, hint: 'Click to place a note', style: base(PALETTE[5], { fontSize: 14 }) },
  measure: { label: 'Measure', points: 2, hint: 'Click the start, then the end (or drag)', style: base(PALETTE[0], { width: 1 }) },
  channel: { label: 'Parallel channel', points: 3, hint: 'Click two points for the line, then one for the width', style: base(PALETTE[0], { width: 2, fill: 'rgba(41,98,255,0.10)' }) },
  arrow: { label: 'Arrow', points: 2, hint: 'Click the tail, then the head (or drag)', style: base(PALETTE[1], { width: 2 }) },
  ellipse: { label: 'Ellipse', points: 2, hint: 'Click one corner of its box, then the opposite (or drag)', style: base(PALETTE[4], { width: 1, fill: 'rgba(168,85,247,0.14)' }) },
  brush: { label: 'Brush', points: 2, hint: 'Hold and drag to draw freely', freehand: true, style: base(PALETTE[1], { width: 2 }) },
  fibext: { label: 'Fib extension', points: 3, hint: 'Click the swing start, the swing end, then the pullback end', style: base('#9ca3af', { width: 1, levels: FIBEXT_LEVELS, showLabels: true }) },
  pitchfork: { label: 'Pitchfork', points: 3, hint: 'Click the pivot, then the next swing high and low', style: base(PALETTE[0], { width: 1, fill: 'rgba(41,98,255,0.08)' }) },
  pricerange: { label: 'Price range', points: 2, hint: 'Click the first price, then the second (or drag)', style: base(PALETTE[0], { width: 1 }) },
  daterange: { label: 'Date range', points: 2, hint: 'Click the first time, then the second (or drag)', style: base(PALETTE[0], { width: 1 }) },
};

export const TOOL_IDS = Object.keys(TOOL_DEFS) as Exclude<ToolId, 'cursor'>[];

let seq = 0;
export const newDrawingId = (): string => `d${Date.now().toString(36)}${(seq++).toString(36)}`;

export function cloneDrawing(d: Drawing): Drawing {
  return { ...d, points: d.points.map((p) => ({ ...p })), style: { ...d.style, levels: d.style.levels ? [...d.style.levels] : undefined } };
}

const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const COLOR_OK = /^(#[0-9a-f]{3,8}|rgba?\([0-9.,%\s/-]+\)|hsla?\([0-9.,%\s/-]+\))$/i;

/** Accepts anything from storage and returns only well-formed drawings (never throws). */
export function validateDrawings(raw: unknown): Drawing[] {
  if (!Array.isArray(raw)) return [];
  const out: Drawing[] = [];
  for (const r of raw.slice(0, 500)) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    const tool = o.tool as Drawing['tool'];
    const def = TOOL_DEFS[tool];
    if (!def || typeof o.id !== 'string' || !Array.isArray(o.points)) continue;
    const need = tool === 'long' || tool === 'short' ? 3 : def.points;
    const pts = o.points.filter((p): p is Point => typeof p === 'object' && p !== null && fin((p as Point).t) && fin((p as Point).p)).map((p) => ({ t: p.t, p: p.p }));
    if (def.freehand ? pts.length < need || pts.length > MAX_BRUSH_POINTS : pts.length !== need) continue;
    const s = typeof o.style === 'object' && o.style !== null ? (o.style as Record<string, unknown>) : {};
    const style: DrawingStyle = { ...def.style };
    if (typeof s.color === 'string' && COLOR_OK.test(s.color)) style.color = s.color;
    if (fin(s.width)) style.width = Math.min(6, Math.max(1, Math.round(s.width)));
    if (s.lineStyle === 'solid' || s.lineStyle === 'dashed' || s.lineStyle === 'dotted') style.lineStyle = s.lineStyle;
    if (typeof s.fill === 'string' && COLOR_OK.test(s.fill)) style.fill = s.fill;
    if (typeof s.extendLeft === 'boolean') style.extendLeft = s.extendLeft;
    if (typeof s.extendRight === 'boolean') style.extendRight = s.extendRight;
    if (fin(s.fontSize)) style.fontSize = Math.min(48, Math.max(8, s.fontSize));
    if (Array.isArray(s.levels)) style.levels = s.levels.filter(fin).slice(0, 20);
    if (typeof s.showLabels === 'boolean') style.showLabels = s.showLabels;
    out.push({
      id: o.id,
      tool,
      points: pts,
      style,
      text: typeof o.text === 'string' ? o.text.slice(0, 500) : undefined,
      locked: o.locked === true,
      hidden: o.hidden === true,
      createdAt: fin(o.createdAt) ? o.createdAt : Date.now(),
    });
  }
  return out;
}
