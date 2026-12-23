// Pieces the option chain (a dialog) and the Open interest tab (a side panel / phone page) share: the "what went wrong" box, the list of
// underlyings, the Qty / Lots choice and the loop that keeps a snapshot of open interest fresh.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Lock, Search } from 'lucide-preact';
import type { FnoChain, FnoOi, FnoUnderlying } from '../../shared/protocol';
import { HubHttpError } from '../data/connect';
import type { Unit } from '../data/oi';
import { brokerEpoch, data, dialog } from './store';

export type Problem = { code: string; message: string };

/** open interest changes slowly and every broker rations its calls: look again this often (the hub keeps an answer for ~15 s anyway) */
export const OI_REFRESH_MS = 20_000;
export const OI_STRIKES = 40;

export const loadUnit = (): Unit => {
  try {
    return localStorage.getItem('hdc.oi.unit') === 'lots' ? 'lots' : 'qty';
  } catch {
    return 'qty';
  }
};
export const saveUnit = (u: Unit): void => {
  try {
    localStorage.setItem('hdc.oi.unit', u);
  } catch {
    /* private window: the choice just lasts until the dialog closes */
  }
};

export const problemOf = (e: unknown): Problem => (e instanceof HubHttpError ? { code: e.code, message: e.message } : { code: 'error', message: e instanceof Error ? e.message : 'Something went wrong.' });

export function Trouble({ p, retry }: { p: Problem; retry: () => void }) {
  const login = p.code === 'login_required' || p.code === 'unlock_required' || p.code === 'not_configured';
  return (
    <div class="empty" data-testid="chain-problem" data-code={p.code}>
      {login ? <Lock size={20} /> : null}
      <div style="margin:6px 0 10px">{p.message}</div>
      {login || p.code === 'fno_unavailable' ? (
        <button class="btn primary" onClick={() => (dialog.value = 'connect')}>
          Connect a broker
        </button>
      ) : (
        <button class="btn" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Underlyings({ onPick }: { onPick: (name: string) => void }) {
  const [list, setList] = useState<FnoUnderlying[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [q, setQ] = useState('');
  const [attempt, setAttempt] = useState(0);
  const epoch = brokerEpoch.value;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    setList(null);
    setProblem(null);
    data.india.client.fnoUnderlyings().then(
      (r) => live && setList(r),
      (e) => live && setProblem(problemOf(e)),
    );
    return () => {
      live = false;
    };
  }, [attempt, epoch]);
  useEffect(() => inputRef.current?.focus(), []);

  const shown = useMemo(() => {
    const t = q.trim().toUpperCase();
    if (!list) return [];
    const hit = t ? list.filter((u) => u.name.includes(t)) : list;
    return hit.slice(0, 120);
  }, [list, q]);

  return (
    <>
      <div class="search">
        <Search size={17} />
        <input
          ref={inputRef}
          value={q}
          placeholder="Search NIFTY, BANKNIFTY, GOLD, CRUDEOIL, NATURALGAS…"
          aria-label="Search underlyings"
          spellcheck={false}
          autocomplete="off"
          onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => e.key === 'Enter' && shown[0] && onPick(shown[0].name)}
        />
        {!list && !problem ? <span class="spinner" style="width:16px;height:16px" /> : null}
      </div>
      <div class="list" style="min-height:240px;overflow:auto">
        {problem ? <Trouble p={problem} retry={() => setAttempt((n) => n + 1)} /> : null}
        {shown.map((u) => (
          <div key={u.name} class="row-item" role="button" tabIndex={0} data-testid={`oc-under-${u.name}`} onClick={() => onPick(u.name)} onKeyDown={(e) => e.key === 'Enter' && onPick(u.name)}>
            <div style="min-width:0;flex:1">
              <div class="t">{u.name}</div>
              <div class="d">
                {u.lotSize ? `lot ${u.lotSize} · ` : ''}
                {u.expiries} expir{u.expiries === 1 ? 'y' : 'ies'}
              </div>
            </div>
            <span class="tag">{u.kind}</span>
          </div>
        ))}
        {list && shown.length === 0 ? <div class="empty">No underlying matches “{q}”. Only names your broker lists futures or options for are shown.</div> : null}
      </div>
    </>
  );
}


/** the Qty / Lots choice, remembered on this device */
export function useOiUnit(): [Unit, (u: Unit) => void] {
  const [unit, setUnitState] = useState<Unit>(loadUnit);
  const setUnit = (u: Unit): void => {
    setUnitState(u);
    saveUnit(u);
  };
  return [unit, setUnit];
}

/**
 * Open interest for a loaded chain: asked once the underlying's price is known (or a moment has passed), then every ~45 s while the page is
 * visible. `spot` reads the latest price of the underlying when each request goes out; `spotKnown` flips true when the first price arrives.
 */
export function useOiFeed(chain: FnoChain | null, spot: () => number | undefined, spotKnown: boolean): { oi: FnoOi | null; problem: Problem | null; refreshing: boolean; retry: () => void } {
  const client = data.india.client;
  const [oi, setOi] = useState<FnoOi | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [go, setGo] = useState(false);
  const [again, setAgain] = useState(0);
  const spotRef = useRef(spot);
  spotRef.current = spot;

  useEffect(() => {
    setOi(null);
    setProblem(null);
    setRefreshing(false);
    setGo(false);
    if (!chain) return;
    const t = setTimeout(() => setGo(true), 400);
    return () => clearTimeout(t);
  }, [chain]);
  useEffect(() => {
    if (spotKnown) setGo(true);
  }, [spotKnown]);
  useEffect(() => {
    if (!chain || !go) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = (): void => {
      if (document.hidden) {
        timer = setTimeout(load, OI_REFRESH_MS);
        return;
      }
      setRefreshing(true);
      client.fnoOi(chain.underlying, chain.expiry, spotRef.current(), OI_STRIKES).then(
        (r) => {
          if (!live) return;
          setOi(r);
          setProblem(null);
          setRefreshing(false);
          // Poll faster while the broker's full-day previous-close OI is still warming up or partially synced (6s avoids hammering quote limits)
          timer = setTimeout(load, r.hasPrev && !r.prevPartial ? OI_REFRESH_MS : 6_000);
        },
        (e) => {
          if (!live) return;
          const p = problemOf(e);
          setProblem(p);
          setRefreshing(false);
          if (p.code === 'oi_unavailable' || p.code === 'fno_unavailable' || p.code === 'login_required') return; // asking again will not change that
          timer = setTimeout(load, OI_REFRESH_MS);
        },
      );
    };
    load();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [chain, go, again]);
  return { oi, problem, refreshing, retry: () => setAgain((n) => n + 1) };
}
