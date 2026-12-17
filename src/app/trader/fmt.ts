// Number formatting for the Trader page (Indian digit grouping, a sign where it matters).

const grouped = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const grouped2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** rupees, no decimals: 12,34,567 */
export const inr = (n: number | undefined): string => (n === undefined || !Number.isFinite(n) ? '–' : grouped.format(Math.round(n)));
export const inr2 = (n: number | undefined): string => (n === undefined || !Number.isFinite(n) ? '–' : grouped2.format(n));
/** +12,345 / −12,345 (a real minus sign) */
export const signed = (n: number | undefined): string => {
  if (n === undefined || !Number.isFinite(n)) return '–';
  const r = Math.round(n);
  return r === 0 ? '0' : `${r > 0 ? '+' : '−'}${grouped.format(Math.abs(r))}`;
};
export const signedPct = (n: number | undefined, digits = 2): string => (n === undefined || !Number.isFinite(n) ? '–' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(digits)}%`);
export const tone = (n: number | undefined): 'up' | 'down' | '' => (n === undefined || !Number.isFinite(n) || Math.round(n) === 0 ? '' : n > 0 ? 'up' : 'down');
/** "3 lots" / "−1 lot" from units and the lot size */
export const lotsOf = (units: number, lot: number | undefined): string => {
  if (!lot || lot < 1 || units % lot !== 0) return `${units > 0 ? '+' : units < 0 ? '−' : ''}${Math.abs(units)}`;
  const n = units / lot;
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`;
};
export const hhmm = (tSec: number): string => {
  const d = new Date((tSec + 19_800) * 1000); // Indian time on any device
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
