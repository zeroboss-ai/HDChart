// "Smart back" for phones. The phone's Back button must not close the app from the chart; it goes to the watchlist
// first, and only a Back from the watchlist leaves the app.
//
// How: every layer above the watchlist (see phone.ts) owns one browser-history entry, tagged {zt: n}. The page keeps
// `depth` = the number of such entries it believes are on the history stack. Two directions keep them in step:
//   UI → history: a layer opens   → pushState;  a layer is closed by a tap (X, nav button) → history.go(-k)
//   history → UI: the user presses Back (popstate) → close layers until the UI matches the entry that is now current
// `go()` is asynchronous, so while one of OUR OWN navigations is in flight (`ignore`) new UI changes wait for its
// popstate (with a timeout so a lost event cannot freeze the logic).
//
// On a wide screen none of this runs (layerCount is 0), so a desktop browser's history is left alone.

import { batch, effect } from '@preact/signals';
import { isPhone, layerCount, PHONE_QUERY, popLayer, restoredDepth, type NavState } from './phone';
import { dialog, mobileDraw, sideTab, type DialogId } from './store';

const read = (): NavState => ({ tab: sideTab.peek(), draw: mobileDraw.peek(), dialog: dialog.peek() });
const write = (s: NavState): void =>
  batch(() => {
    sideTab.value = s.tab;
    mobileDraw.value = s.draw;
    dialog.value = s.dialog as DialogId;
  });

const entryDepth = (state: unknown): number => {
  const z = (state as { zt?: unknown } | null)?.zt;
  return typeof z === 'number' && z > 0 && Number.isFinite(z) ? Math.floor(z) : 0;
};

export function startSmartBack(): () => void {
  if (typeof window === 'undefined' || typeof history === 'undefined') return () => {};

  // a page (re)loaded on a deeper history entry: sideTab already opened on the chart (store.ts) → that is layer 1
  let depth = isPhone() ? restoredDepth() : 0;
  if (!isPhone() && restoredDepth() > 0) {
    try {
      history.replaceState({ zt: 0 }, '');
    } catch {
      /* ignore */
    }
  }
  let ignore = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const settle = (): void => {
    ignore = false;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  const sync = (): void => {
    if (ignore) return;
    const want = layerCount(read(), isPhone());
    try {
      if (want > depth) {
        for (let i = depth + 1; i <= want; i++) history.pushState({ zt: i }, '');
        depth = want;
      } else if (want < depth) {
        const k = depth - want;
        depth = want;
        ignore = true;
        timer = setTimeout(() => {
          settle();
          sync();
        }, 700);
        history.go(-k);
      }
    } catch {
      // history can be unavailable (sandboxed frame): the app simply behaves like a normal page
      settle();
    }
  };

  const onPop = (e: PopStateEvent): void => {
    if (ignore) {
      // the popstate of a history.go() we asked for: the UI is already where we wanted it
      settle();
      sync();
      return;
    }
    const phone = isPhone();
    if (!phone) {
      depth = 0;
      return;
    }
    // the user pressed Back (or Forward): the entry that is current now says how many layers should be open
    const z = entryDepth(e.state);
    depth = z;
    let s = read();
    while (layerCount(s, true) > z) {
      const n = popLayer(s);
      if (n === s) break;
      s = n;
    }
    write(s);
    sync(); // Forward onto an entry deeper than the UI → step back to match; otherwise a no-op
  };

  const stop = effect(() => {
    // subscribe to the three pieces of navigation state; sync() reads them again with peek()
    void sideTab.value;
    void mobileDraw.value;
    void dialog.value;
    sync();
  });
  window.addEventListener('popstate', onPop);
  const mq = window.matchMedia?.(PHONE_QUERY);
  mq?.addEventListener?.('change', sync);

  return () => {
    stop();
    window.removeEventListener('popstate', onPop);
    mq?.removeEventListener?.('change', sync);
    settle();
  };
}
