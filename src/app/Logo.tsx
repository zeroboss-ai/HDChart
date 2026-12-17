import { BRAND } from '../brand';
import { LOGO_MARK as M } from './logoMarks';

/** The HD Chart mark: the letters "HD" with a blue accent. Drawn inline (no extra request, fine under the strict CSP); the letters take the
 *  text colour, so they are white on the dark theme and black on the light one. `size` is the height in px. The bottom margin is pulled up
 *  by whatever hangs below the letters, so the word beside it can sit on the same baseline. */
export function Logo({ size = 24 }: { size?: number }) {
  const hang = ((M.vb.y + M.vb.h - M.baseline) / M.vb.h) * size;
  return (
    <svg
      class="logo"
      viewBox={`${M.vb.x} ${M.vb.y} ${M.vb.w} ${M.vb.h}`}
      width={(size * M.vb.w) / M.vb.h}
      height={size}
      style={hang > 0 ? `margin-bottom:-${hang.toFixed(2)}px` : undefined}
      role="img"
      aria-label={BRAND.mark}
    >
      <path d={M.ink} fill="currentColor" fill-rule="evenodd" />
      <path d={M.accent} fill={M.blue} />
    </svg>
  );
}

/** The word after the mark ("Chart", in Inter Medium) — the mark itself already says "HD". */
export function BrandName() {
  return <span class="brand-name">{BRAND.word}</span>;
}
