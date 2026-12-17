// Chart appearance the user can change: candle colours and which grid lines show. Stored in the workspace; applied by setting the same CSS
// variables the rest of the app already reads (--up / --down / --up-soft / --down-soft), so prices in the watchlist match the candles.

export type GridMode = 'both' | 'horz' | 'vert' | 'none';
export const GRID_MODES: ReadonlyArray<{ id: GridMode; label: string }> = [
  { id: 'both', label: 'Both' },
  { id: 'horz', label: 'Horizontal' },
  { id: 'vert', label: 'Vertical' },
  { id: 'none', label: 'None' },
];

export interface Appearance {
  /** rising candle colour as #rrggbb, or null for the theme's own */
  up: string | null;
  /** falling candle colour, same rules */
  down: string | null;
  grid: GridMode;
}

export const DEFAULT_APPEARANCE: Appearance = { up: null, down: null, grid: 'both' };

export const HEX_RE = /^#[0-9a-f]{6}$/i;

export interface ColorScheme {
  id: string;
  label: string;
  up: string | null;
  down: string | null;
}

export const COLOR_SCHEMES: readonly ColorScheme[] = [
  { id: 'default', label: 'Default', up: null, down: null },
  { id: 'classic', label: 'Classic', up: '#089981', down: '#f23645' },
  // blue/orange stays distinguishable for the common kinds of red-green colour blindness
  { id: 'cb', label: 'Colour-blind safe', up: '#2962ff', down: '#ff9800' },
  { id: 'mono', label: 'Light & dark', up: '#e6eaf2', down: '#6b7894' },
];

export function normalizeAppearance(raw: unknown): Appearance {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const color = (v: unknown): string | null => (typeof v === 'string' && HEX_RE.test(v) ? v.toLowerCase() : null);
  const grid = GRID_MODES.some((g) => g.id === r.grid) ? (r.grid as GridMode) : 'both';
  return { up: color(r.up), down: color(r.down), grid };
}

/** which preset these colours are (the custom colours match none) */
export function schemeOf(a: Appearance): string {
  return COLOR_SCHEMES.find((s) => s.up === a.up && s.down === a.down)?.id ?? 'custom';
}

export const showVertGrid = (g: GridMode): boolean => g === 'both' || g === 'vert';
export const showHorzGrid = (g: GridMode): boolean => g === 'both' || g === 'horz';

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** put the choices on the page: CSS variables for the colours (removed again for "default"), a data attribute for the grid */
export function applyAppearance(root: HTMLElement, a: Appearance): void {
  const set = (name: string, value: string | null): void => {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  };
  const soft = root.dataset.theme === 'light' ? 0.12 : 0.14;
  set('--up', a.up);
  set('--down', a.down);
  set('--up-soft', a.up ? rgba(a.up, soft) : null);
  set('--down-soft', a.down ? rgba(a.down, soft) : null);
  root.dataset.grid = a.grid;
}
