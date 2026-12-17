// Command-palette style symbol search (Ctrl/⌘ K). Searches all providers in parallel; empty query shows the watchlist.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Layers, Search, Star } from 'lucide-preact';
import { FEATURED, marketSymbol } from '../../shared/markets';
import { providerIdOf } from '../data/registry';
import type { ProviderId, SymbolInfo } from '../types';
import { MAX_SYMBOLS, symbolsOf } from '../state/watchlist';
import { activeWatchList, isWatched, toggleWatch, updatePanel, workspace } from '../state/workspace';
import { cacheSymbol, data, dialog, getCachedSymbol, openChain, panelById, searchMode, setPanelSymbol, toast } from './store';
import { Dialog } from './ui';

type Tab = 'all' | ProviderId;
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'binance', label: 'Crypto' },
  { id: 'india', label: 'India' },
  { id: 'us', label: 'US' },
  { id: 'world', label: 'World' },
  { id: 'fx', label: 'Forex' },
  { id: 'sim', label: 'Demo' },
];

interface Row {
  id: string;
  ticker: string;
  name: string;
  exchange: string;
  kind?: string;
}

/** suggestions for an empty search box on the US / World tabs: the main indices and household-name stocks */
const featuredRows = (tab: Tab): Row[] => {
  if (tab !== 'us' && tab !== 'world') return [];
  const rows: Row[] = [];
  for (const id of FEATURED[tab]) {
    const m = marketSymbol(id);
    if (m) rows.push({ id: m.id, ticker: m.ticker, name: m.name, exchange: m.ex, kind: m.kind });
  }
  return rows;
};

const fromId = (id: string): Row => {
  const c = getCachedSymbol(id);
  if (c) return { id, ticker: c.ticker, name: c.name, exchange: c.exchange, kind: c.kind };
  const [ex, t] = id.split(':');
  return { id, ticker: t ?? id, name: '', exchange: ex ?? '' };
};

export function SymbolSearch() {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const [results, setResults] = useState<SymbolInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const mode = searchMode.value;
  const ws = workspace.value;

  useEffect(() => inputRef.current?.focus(), []);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setResults(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    let live = true;
    const id = setTimeout(() => {
      // one request per provider, merged as each answers — a slow or offline feed never blocks the others
      const ids: ProviderId[] = tab === 'all' ? ['sim', 'binance', 'india', 'us', 'world', 'fx'] : [tab];
      const parts = new Map<ProviderId, SymbolInfo[]>();
      let pending = ids.length;
      const publish = () => {
        const merged = ids.flatMap((p) => parts.get(p) ?? []);
        // On the All tab a ticker typed in by hand ("US:TCS" for a US search) is only a last resort: it must not push the real matches
        // of other markets down, so it shows up only when every provider has answered and nothing real was found.
        const real = merged.filter((s) => s.meta?.custom !== 1);
        setResults(tab === 'all' ? (real.length > 0 || pending > 0 ? real : merged) : merged);
        setCursor(0);
      };
      for (const pid of ids) {
        const timeout = new Promise<SymbolInfo[]>((r) => setTimeout(() => r([]), 6000));
        void Promise.race([data.registry.search(query, { providers: [pid], limit: 40 }), timeout]).then((r) => {
          if (!live) return;
          r.forEach(cacheSymbol);
          parts.set(pid, r);
          pending--;
          publish();
          if (pending === 0) setBusy(false);
        });
      }
    }, 160);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, tab]);

  const rows: Row[] = useMemo(() => {
    if (results) return results.map((s) => ({ id: s.id, ticker: s.ticker, name: s.name, exchange: s.exchange, kind: s.kind }));
    if (tab === 'us' || tab === 'world') return featuredRows(tab);
    const ids = symbolsOf(activeWatchList(ws)).filter((id) => tab === 'all' || providerIdOf(id) === tab);
    return ids.map(fromId);
  }, [results, ws.lists, ws.activeList, tab]);

  const pick = (r: Row) => {
    if (mode.kind === 'panel') setPanelSymbol(mode.panelId, r.id);
    else if (mode.kind === 'compare') {
      if (panelById(mode.panelId)?.symbolId === r.id) {
        toast('That is the chart’s own symbol', 'Pick a different one to compare with');
        return;
      }
      updatePanel(mode.panelId, { compare: r.id });
      toast('Comparing with ' + r.ticker, 'The price scale now shows % change');
    } else {
      const had = isWatched(workspace.value, r.id);
      if (!had) toggleWatch(r.id);
      const list = activeWatchList(workspace.value);
      if (had) toast(`Already in ${list.name}`, r.ticker);
      else if (isWatched(workspace.value, r.id)) toast(`Added to ${list.name}`, r.ticker);
      else toast('Watchlist is full', `A list holds at most ${MAX_SYMBOLS} symbols — make another list`);
    }
    dialog.value = null;
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(rows.length - 1, c + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === 'Enter' && rows[cursor]) pick(rows[cursor]);
  };

  return (
    <Dialog title={mode.kind === 'panel' ? 'Change symbol' : mode.kind === 'compare' ? 'Compare with another symbol' : 'Add to watchlist'} onClose={() => (dialog.value = null)}>
      <div class="search">
        <Search size={17} />
        <input ref={inputRef} value={q} placeholder="Search BTC, NIFTY, AAPL, Toyota…" onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)} onKeyDown={onKey} aria-label="Search symbols" spellcheck={false} autocomplete="off" />
        {busy ? <span class="spinner" style="width:16px;height:16px" /> : null}
      </div>
      <div class="tabs scroll" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} class={tab === t.id ? 'on' : ''} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {(tab === 'all' || tab === 'india') && mode.kind !== 'compare' ? (
        <button class="oc-link" data-testid="search-chain" onClick={() => openChain(null, mode.kind === 'panel' ? mode.panelId : null)}>
          <Layers size={15} /> Futures &amp; options — browse the option chain
        </button>
      ) : null}
      <div class="list" role="listbox" style="min-height:220px">
        {!results && rows.length > 0 ? <div class="menu-title">{tab === 'us' ? 'Popular US indices & stocks' : tab === 'world' ? 'Popular world indices & stocks' : 'Watchlist'}</div> : null}
        {rows.map((r, i) => (
          <div key={r.id} class={`row-item${i === cursor ? ' sel' : ''}`} role="option" aria-selected={i === cursor} onMouseEnter={() => setCursor(i)} onClick={() => pick(r)}>
            <div style="min-width:0;flex:1">
              <div class="t">{r.ticker}</div>
              <div class="d">{r.name || r.id}</div>
            </div>
            {r.kind ? <span class="tag">{r.kind}</span> : null}
            <span class="tag">{r.exchange}</span>
            <button
              class={`ibtn${isWatched(ws, r.id) ? ' on' : ''}`}
              style="width:28px;height:28px"
              aria-label={isWatched(ws, r.id) ? 'Remove from watchlist' : 'Add to watchlist'}
              onClick={(e) => {
                e.stopPropagation();
                toggleWatch(r.id);
              }}
            >
              <Star size={15} fill={isWatched(ws, r.id) ? 'currentColor' : 'none'} />
            </button>
          </div>
        ))}
        {results && results.length === 0 && !busy ? (
          <div class="empty">
            No matches for “{q}”.
            {tab === 'india' || tab === 'fx' || tab === 'all' ? <div style="margin-top:6px">Indian, forex, US and world symbols come through the HD Chart server (Settings → Indian market feed).</div> : null}
            {tab === 'us' || tab === 'world' ? (
              <div style="margin-top:6px">
                Not in the built-in list. Type the exchange and ticker to open any symbol Yahoo Finance carries — <b>US:AMD</b>, <b>LSE:SHEL</b>, <b>TSE:7203</b>, <b>HKEX:0700</b>, or Yahoo style like <b>VOD.L</b>.
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
