// How the text looks on THIS device: size, number font, contrast. Kept apart from the saved chart layout (a big screen and a phone want
// different sizes) and saved in this browser only. The choices are put on the page as a CSS variable and two data attributes
// (styles/theme.css reads them); chart axis text follows through `chartFontPx()`.

import { signal } from '@preact/signals';

export type TextSize = 'small' | 'default' | 'large' | 'xlarge';
export type NumberFont = 'clean' | 'mono';
export type Contrast = 'normal' | 'high';

export interface Display {
  size: TextSize;
  num: NumberFont;
  contrast: Contrast;
}

export const DEFAULT_DISPLAY: Display = { size: 'default', num: 'clean', contrast: 'normal' };

/** the multiplier every font size in the stylesheets is scaled by (`--ts`) */
export const TEXT_SCALE: Record<TextSize, number> = { small: 0.92, default: 1, large: 1.15, xlarge: 1.3 };

export const TEXT_SIZES: { id: TextSize; label: string }[] = [
  { id: 'small', label: 'Small' },
  { id: 'default', label: 'Default' },
  { id: 'large', label: 'Large' },
  { id: 'xlarge', label: 'Extra large' },
];

const KEY = 'hdc.display.v1';

const isSize = (v: unknown): v is TextSize => v === 'small' || v === 'default' || v === 'large' || v === 'xlarge';
const isNum = (v: unknown): v is NumberFont => v === 'clean' || v === 'mono';
const isContrast = (v: unknown): v is Contrast => v === 'normal' || v === 'high';

/** whatever was saved, with anything unknown or damaged replaced by the default (never throws) */
export function parseDisplay(raw: string | null | undefined): Display {
  if (!raw) return { ...DEFAULT_DISPLAY };
  try {
    const o = JSON.parse(raw) as Record<string, unknown> | null;
    if (!o || typeof o !== 'object') return { ...DEFAULT_DISPLAY };
    return {
      size: isSize(o.size) ? o.size : DEFAULT_DISPLAY.size,
      num: isNum(o.num) ? o.num : DEFAULT_DISPLAY.num,
      contrast: isContrast(o.contrast) ? o.contrast : DEFAULT_DISPLAY.contrast,
    };
  } catch {
    return { ...DEFAULT_DISPLAY };
  }
}

export function loadDisplay(): Display {
  try {
    return parseDisplay(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULT_DISPLAY }; // storage blocked: the defaults, for this visit
  }
}

export const display = signal<Display>(DEFAULT_DISPLAY);

/** put the choices on the page (`root` is <html>) */
export function applyDisplay(root: HTMLElement, d: Display): void {
  root.style.setProperty('--ts', String(TEXT_SCALE[d.size]));
  root.dataset.ts = d.size;
  root.dataset.num = d.num;
  root.dataset.contrast = d.contrast;
}

/** read the saved choices and put them on the page — call once, before the first paint */
export function initDisplay(root: HTMLElement = document.documentElement): void {
  display.value = loadDisplay();
  applyDisplay(root, display.value);
}

export function setDisplay(patch: Partial<Display>, root: HTMLElement = document.documentElement): void {
  const next = { ...display.value, ...patch };
  display.value = next;
  applyDisplay(root, next);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: the choice lasts until the tab is closed */
  }
}

/** the chart's own axis / label text size in px: 12 at the default, following the text-size choice */
export function chartFontPx(d: Display = display.value): number {
  return Math.round(12 * TEXT_SCALE[d.size]);
}
