// Phone layout helpers and the "smart back" rules. Pure (no store, no DOM writes) so the rules can be unit-tested.
//
// On a phone the app is a stack: the WATCHLIST is the landing page, everything else (the chart, alerts, settings, the
// drawing sheet, a dialog) sits on top of it. The phone's Back button peels one layer off. From the watchlist itself
// there is nothing left to peel, so Back leaves the app as usual.

export const PHONE_QUERY = '(max-width: 820px)'; // keep in step with the @media rule in app.css

export function isPhone(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;
}

/** how many layers deep the history entry the page was loaded on is (0 = the watchlist), see startSmartBack */
export function restoredDepth(): number {
  if (typeof window === 'undefined') return 0;
  const z = (window.history.state as { zt?: unknown } | null)?.zt;
  return typeof z === 'number' && z > 0 && Number.isFinite(z) ? Math.floor(z) : 0;
}

export type NavTab = 'watch' | 'oi' | 'positions' | 'alerts' | 'trade' | 'settings';
export interface NavState {
  /** which side panel is open (null = none, i.e. the chart is showing) */
  tab: NavTab | null;
  /** the phone's drawing-tools sheet */
  draw: boolean;
  /** any dialog (search, alert, connect, …) */
  dialog: string | null;
}

/** layers above the watchlist: a screen other than the watchlist, the drawing sheet, a dialog */
export function layerCount(s: NavState, phone: boolean): number {
  if (!phone) return 0;
  return (s.tab === 'watch' ? 0 : 1) + (s.draw ? 1 : 0) + (s.dialog ? 1 : 0);
}

/** what the Back button does: close a dialog, else the drawing sheet, else go to the watchlist (and then nothing) */
export function popLayer(s: NavState): NavState {
  if (s.dialog) return { ...s, dialog: null };
  if (s.draw) return { ...s, draw: false };
  if (s.tab !== 'watch') return { ...s, tab: 'watch' };
  return s;
}
