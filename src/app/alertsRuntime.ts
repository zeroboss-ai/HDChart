// Wires the pure AlertEngine to live data: persistence, quote watchers, indicator-on-bar-close checks, and
// notifications (toast + beep + browser notification). IMPORTANT: alerts only run while this tab is open.

import { effect, signal } from '@preact/signals';
import { AlertEngine, usableAsBaseline, type Alert, type AlertFired } from '../engine/alerts';
import { computeIndicator, getBuiltin, toCandleArrays } from '../indicators/registry';
import { INTERVAL_SECONDS, type Interval } from '../types';
import { data, ensureSymbol, toast } from './store';
import type { ManagedSeries } from '../data/hub';

const KEY = 'zt.alerts.v1';

function load(): Alert[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter((a): a is Alert => typeof a === 'object' && a !== null && typeof (a as Alert).id === 'string' && typeof (a as Alert).symbolId === 'string' && typeof (a as Alert).cond === 'object').slice(0, 200);
  } catch {
    return [];
  }
}

function save(list: Alert[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable */
  }
}

export const engine = new AlertEngine(load());
export const alertList = signal<Alert[]>(engine.list());
export const firedLog = signal<AlertFired[]>([]);

engine.onChange(() => {
  alertList.value = engine.list().slice();
  save(engine.list());
});

let actx: AudioContext | null = null;
export function beep(): void {
  try {
    actx ??= new AudioContext();
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = 'sine';
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.08, actx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.35);
    o.connect(g);
    g.connect(actx.destination);
    o.start();
    o.stop(actx.currentTime + 0.4);
  } catch {
    /* audio blocked until user gesture */
  }
}

export async function askNotificationPermission(): Promise<void> {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
  } catch {
    /* ignore */
  }
}

engine.onFire((ev) => {
  firedLog.value = [ev, ...firedLog.value].slice(0, 50);
  toast(`Alert · ${ev.alert.symbolId.split(':')[1] ?? ev.alert.symbolId}`, `${ev.detail}${ev.alert.note ? ` — ${ev.alert.note}` : ''}`, 'warn', 12000);
  if (ev.alert.sound) beep();
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(`HD Chart alert · ${ev.alert.symbolId}`, { body: ev.detail });
  } catch {
    /* ignore */
  }
});

interface Watcher {
  dispose(): void;
}

export function startAlertRuntime(): () => void {
  const quoteW = new Map<string, Watcher>();
  const indW = new Map<string, Watcher>();
  let stopped = false;

  const sync = () => {
    if (stopped) return;
    const active = engine.list().filter((a) => a.status === 'active');

    // --- price / line alerts → one quote watcher per symbol
    const wantQuote = new Set(active.filter((a) => a.cond.type !== 'indicator').map((a) => a.symbolId));
    for (const [id, w] of quoteW) {
      if (!wantQuote.has(id)) {
        w.dispose();
        quoteW.delete(id);
      }
    }
    for (const id of wantQuote) {
      if (quoteW.has(id)) continue;
      quoteW.set(id, { dispose() {} }); // reserve (async resolve below)
      void ensureSymbol(id).then((sym) => {
        if (!sym || stopped || !quoteW.has(id)) return;
        const h = data.hub.watchQuote(sym);
        const startedAt = Date.now();
        const stop = effect(() => {
          const q = h.quote.value;
          // a price the shared feed already held (it may have been running for the watchlist, even a minute after the watchlist closed)
          // starts the alert off only if it is recent; every price that arrives after the watch began always counts
          if (q && usableAsBaseline(q.rx, startedAt)) engine.onPrice(sym.id, q.last, q.rx);
        });
        quoteW.set(id, {
          dispose() {
            stop();
            h.release();
            engine.resetBaseline(sym.id);
          },
        });
      });
    }

    // --- indicator alerts → evaluate on each new bar
    const wantInd = new Map(active.filter((a) => a.cond.type === 'indicator').map((a) => [a.id, a]));
    for (const [id, w] of indW) {
      if (!wantInd.has(id)) {
        w.dispose();
        indW.delete(id);
      }
    }
    for (const [id, alert] of wantInd) {
      if (indW.has(id)) continue;
      indW.set(id, { dispose() {} });
      void ensureSymbol(alert.symbolId).then((sym) => {
        if (!sym || stopped || !indW.has(id)) return;
        const interval = (alert.interval ?? '15m') as Interval;
        const m: ManagedSeries = data.hub.acquire(sym, interval);
        const off = m.on((e) => {
          if (e.type !== 'bar' || !e.isNew) return;
          const cond = alert.cond;
          if (cond.type !== 'indicator') return;
          const def = getBuiltin(cond.defId);
          if (!def) return;
          const closed = m.candles.slice(0, -1); // the bar that just opened is not closed yet
          if (closed.length < 3) return;
          const res = computeIndicator(def, toCandleArrays(closed, INTERVAL_SECONDS[interval], 'UTC'), cond.inputs);
          const plot = res.plots.find((p) => p.id === cond.plotId) ?? res.plots[0];
          if (!plot) return;
          const n = closed.length;
          engine.onIndicator(alert.id, plot.data[n - 2], plot.data[n - 1], closed[n - 1].c, Date.now());
        });
        indW.set(id, {
          dispose() {
            off();
            data.hub.release(m);
          },
        });
      });
    }
  };

  const off = engine.onChange(sync);
  sync();
  return () => {
    stopped = true;
    off();
    for (const w of quoteW.values()) w.dispose();
    for (const w of indW.values()) w.dispose();
  };
}
