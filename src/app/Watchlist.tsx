// Watchlist panel (sidebar): several named lists, section headers, reordering (drag, menu, Alt+↑/↓), colour flags, sorting,
// copy to another list, and text import/export. State and the pure list logic live in state/workspace.ts and state/watchlist.ts.

import { effect } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ArrowDown, ArrowUp, Layers, ChevronDown, ChevronRight, Download, FolderPlus, GripVertical, ListPlus, MoreHorizontal, Pencil, Plus, Trash2, X, ArrowUpDown, Copy } from 'lucide-preact';
import { formatChange, formatPctSigned, formatPrice } from '../chart/format';
import { providerIdOf } from '../data/registry';
import type { LastQuote } from '../data/hub';
import type { Quote } from '../types';
import {
  FLAGS,
  FLAG_COLORS,
  MAX_NAME,
  MAX_SYMBOLS,
  addSection,
  addSym,
  exportList,
  hasSym,
  importInto,
  moveItem,
  moveSection,
  parseImport,
  removeSection,
  removeSym,
  renameSection,
  setFlag,
  sortSymbols,
  symbolCount,
  toggleSection,
  type FlagColor,
  type SortBy,
  type WatchItem,
} from '../state/watchlist';
import { activeWatchList, createList, deleteList, renameList, setActiveList, updateWatchList, workspace } from '../state/workspace';
import { data, openChain, openSearch, pickSymbol, toast, useSymbol } from './store';
import { MenuItem, Popover, usePopover } from './ui';

/** latest % change of the rows on screen — read when the list is sorted by change */
const pctCache = new Map<string, number>();

type SymItem = Extract<WatchItem, { kind: 'sym' }>;
type SecItem = Extract<WatchItem, { kind: 'sec' }>;

/** the round badge in front of a row: the ticker's first letters on a colour taken from the ticker, so every row is easy to tell apart at a glance */
function badgeOf(ticker: string): { text: string; hue: number } {
  const t = ticker.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || '?';
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
  return { text: t.slice(0, 2), hue: (h >>> 0) % 360 };
}

/** "14:32" for today, "Mon 14:32" within a week, a date beyond — how old a saved price is, for the hover text */
function ageText(ms: number): string {
  const d = new Date(ms);
  const ageDays = (Date.now() - ms) / 86_400_000;
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (ageDays < 1 && d.getDate() === new Date().getDate()) return hm;
  if (ageDays < 7) return `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`;
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function WatchRow({ item, current, onPick, onKey }: { item: SymItem; current: boolean; onPick: () => void; onKey: (e: KeyboardEvent) => void }) {
  const id = item.id;
  const sym = useSymbol(id);
  // The row starts from the newest price already held — a feed that is still running, or the one saved from the last visit — so it never
  // shows a blank while the feed answers. A saved price is dimmed ("not refreshed") until a real tick of this visit replaces it.
  const [view, setView] = useState<LastQuote | undefined>(() => data.hub.lastQuote(id));
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);
  const prev = useRef<number | undefined>(undefined);
  const q = view?.quote;

  useEffect(() => {
    if (!sym) return;
    const h = data.hub.watchQuote(sym);
    // only a real price is taken: "no price yet" must not wipe the one on screen
    const stop = effect(() => {
      const v = h.quote.value;
      if (v) setView({ quote: v, fresh: true });
    });
    return () => {
      stop();
      h.release();
    };
  }, [sym]);

  useEffect(() => {
    const last = q?.last;
    if (last !== undefined && prev.current !== undefined && last !== prev.current) {
      setFlash(last > prev.current ? 'up' : 'down');
      const t = setTimeout(() => setFlash(null), 450);
      prev.current = last;
      return () => clearTimeout(t);
    }
    prev.current = last;
  }, [q?.last]);

  const stale = !!view && !view.fresh;
  const pr = sym?.precision ?? view?.precision ?? 2;
  const pct = q?.prevClose ? ((q.last - q.prevClose) / q.prevClose) * 100 : undefined;
  const delta = q?.prevClose ? q.last - q.prevClose : undefined;
  if (pct !== undefined) pctCache.set(id, pct);
  const ticker = sym?.ticker ?? id.split(':')[1] ?? id;
  const badge = badgeOf(ticker);
  const staleTip = stale && q ? `Last price from ${ageText(q.rx)} — updating…` : undefined;
  const dir = pct === undefined ? 'muted' : pct >= 0 ? 'up' : 'down';
  return (
    <div
      class={`wl-row${current ? ' cur' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onPick}
      onKeyDown={(e) => (e.key === 'Enter' ? onPick() : onKey(e))}
    >
      <i class="wl-ic" style={{ background: `hsl(${badge.hue} 50% 30%)` }} aria-hidden="true">
        {badge.text}
      </i>
      <div class="wl-id">
        <div class="sym">
          {item.flag ? <i class="flag-dot" data-flag={item.flag} style={{ background: FLAG_COLORS[item.flag] }} /> : null}
          {ticker}
        </div>
        <div class="nm">{sym?.name ?? id.split(':')[0]}</div>
      </div>
      <div class="wl-q">
        <div class={`px num${flash ? ` flash-${flash}` : ''}${stale ? ' stale' : ''}`} title={staleTip}>{q ? formatPrice(q.last, pr) : '—'}</div>
        <div class={`chg num ${dir}${stale ? ' stale' : ''}`} title={staleTip}>
          {pct === undefined ? null : (
            <>
              <span class="chg-n">{formatChange(delta, pr)}</span>{' '}
              <span class="chg-p">{formatPctSigned(pct)}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

type Edit = { mode: 'new-list' | 'rename-list' | 'new-section'; value: string } | { mode: 'rename-section'; uid: string; value: string } | { mode: 'delete-list' };
type RowMenu = { rect: DOMRect; index: number };

export function Watchlist() {
  const ws = workspace.value;
  const list = activeWatchList(ws);
  const active = ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0];
  const listMenu = usePopover();
  const [rowMenu, setRowMenu] = useState<RowMenu | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [ie, setIe] = useState<string | null>(null); // import/export text, null = closed
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const apply = (fn: (l: typeof list) => typeof list): void => updateWatchList(list.uid, fn);
  const syms = symbolCount(list);

  // which items are on screen: a collapsed section hides its symbols (they also stop receiving live prices)
  const visible: number[] = [];
  let hidden = false;
  list.items.forEach((it, i) => {
    if (it.kind === 'sec') {
      hidden = it.collapsed === true;
      visible.push(i);
    } else if (!hidden) visible.push(i);
  });

  const closeAll = (): void => {
    setRowMenu(null);
    listMenu.close();
  };

  // ---- drag to reorder (pointer events, so it works with a finger as well as a mouse)
  const overIndex = (clientY: number): number | null => {
    const rows = bodyRef.current?.querySelectorAll<HTMLElement>('[data-wl-idx]');
    if (!rows || rows.length === 0) return null;
    let best: number | null = null;
    let bestDist = Infinity;
    rows.forEach((el) => {
      const r = el.getBoundingClientRect();
      const d = clientY >= r.top && clientY <= r.bottom ? 0 : Math.min(Math.abs(clientY - r.top), Math.abs(clientY - r.bottom));
      if (d < bestDist) {
        bestDist = d;
        best = Number(el.dataset.wlIdx);
      }
    });
    return best;
  };
  const startDrag = (e: PointerEvent, from: number): void => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({ from, over: from });
  };
  const moveDrag = (e: PointerEvent): void => {
    if (!drag) return;
    const over = overIndex(e.clientY);
    if (over !== null && over !== drag.over) setDrag({ from: drag.from, over });
  };
  const endDrag = (e: PointerEvent, cancel = false): void => {
    if (!drag) return;
    const over = cancel ? drag.from : (overIndex(e.clientY) ?? drag.over);
    const from = drag.from;
    setDrag(null);
    if (over !== from) apply((l) => moveItem(l, from, over));
  };

  const move = (index: number, to: 'up' | 'down' | 'top' | 'bottom'): void => {
    const last = list.items.length - 1;
    const dest = to === 'up' ? index - 1 : to === 'down' ? index + 1 : to === 'top' ? 0 : last;
    apply((l) => moveItem(l, index, dest));
  };
  const rowKey = (e: KeyboardEvent, index: number): void => {
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      move(index, e.key === 'ArrowUp' ? 'up' : 'down');
      // keep keyboard focus on the moved row
      requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>(`[data-wl-idx="${Math.max(0, Math.min(list.items.length - 1, index + (e.key === 'ArrowUp' ? -1 : 1)))}"] .wl-row`)?.focus());
    } else if (e.key === 'Delete') {
      const it = list.items[index];
      if (it?.kind === 'sym') apply((l) => removeSym(l, it.id));
    }
  };

  // ---- inline editing bar (new list / rename / new section / delete list)
  const submitEdit = (): void => {
    if (!edit) return;
    if (edit.mode === 'delete-list') {
      const name = list.name;
      if (deleteList(list.uid)) toast('List deleted', name);
    } else if (edit.mode === 'new-list') {
      if (createList(edit.value) === null) toast('Too many lists', 'Delete one before making another');
    } else if (edit.mode === 'rename-list') renameList(list.uid, edit.value);
    else if (edit.mode === 'new-section') apply((l) => addSection(l, edit.value));
    else if (edit.mode === 'rename-section') {
      const uid = edit.uid;
      apply((l) => renameSection(l, uid, edit.value));
    }
    setEdit(null);
  };

  // ---- import / export
  const doImport = (asNewList: boolean): void => {
    const { items, skipped } = parseImport(ie ?? '', (id) => providerIdOf(id) !== null);
    if (items.length === 0) {
      toast('Nothing to import', skipped.length ? `Not recognised: ${skipped.slice(0, 3).join(', ')}` : 'Paste symbols like NSE:RELIANCE, separated by commas or lines', 'warn');
      return;
    }
    let target = list;
    if (asNewList) {
      const uid = createList('Imported');
      if (uid === null) return void toast('Too many lists', 'Delete one before importing as a new list', 'warn');
      target = workspace.value.lists.find((l) => l.uid === uid) ?? list;
    }
    const r = importInto(target, items);
    updateWatchList(target.uid, () => r.list);
    const parts = [`${r.addedSymbols} added`];
    if (r.addedSections) parts.push(`${r.addedSections} section${r.addedSections === 1 ? '' : 's'}`);
    if (r.duplicates) parts.push(`${r.duplicates} already there`);
    if (r.overLimit) parts.push(`${r.overLimit} over the ${MAX_SYMBOLS}-symbol limit`);
    if (skipped.length) parts.push(`${skipped.length} not recognised (${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '…' : ''})`);
    toast('Import finished', parts.join(' · '), skipped.length || r.overLimit ? 'warn' : 'info');
    setIe(null);
  };
  const copyText = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(ie ?? '');
      toast('Copied', 'The list is on your clipboard');
    } catch {
      toast('Could not copy', 'Select the text and copy it yourself', 'warn');
    }
  };

  const sortBy = (by: SortBy, dir: 'asc' | 'desc'): void => {
    apply((l) => sortSymbols(l, by, dir, (id) => pctCache.get(id)));
    closeAll();
  };

  const others = ws.lists.filter((l) => l.uid !== list.uid);
  const menuItem = rowMenu ? list.items[rowMenu.index] : undefined;

  return (
    <div class="wl" ref={bodyRef}>
      <div class="wl-head">
        <button class="wl-title" aria-haspopup="menu" aria-label={`Watchlist: ${list.name}. Switch or manage lists`} onClick={listMenu.toggle}>
          <span class="wl-name">{list.name}</span>
          <ChevronDown size={14} />
        </button>
        <span class="wl-count" title={`${syms} of ${MAX_SYMBOLS} symbols`}>
          {syms}
        </span>
        <span style="flex:1" />
        <button class="ibtn" aria-label="Futures and options" title="Futures & options — option chain" data-testid="wl-chain" onClick={() => openChain(null, active.id)}>
          <Layers size={16} />
        </button>
        <button class="ibtn" aria-label="Add symbol" title="Add symbol" onClick={() => openSearch({ kind: 'watch' })}>
          <Plus size={16} />
        </button>
      </div>

      <Popover rect={listMenu.rect} onClose={listMenu.close} width={250}>
        <div class="menu-title">Your lists</div>
        {ws.lists.map((l) => (
          <MenuItem key={l.uid} on={l.uid === list.uid} k={String(symbolCount(l))} onClick={() => (setActiveList(l.uid), closeAll())}>
            {l.name}
          </MenuItem>
        ))}
        <div class="menu-title">This list</div>
        <MenuItem icon={<ListPlus size={15} />} onClick={() => (setEdit({ mode: 'new-list', value: '' }), closeAll())}>
          New list…
        </MenuItem>
        <MenuItem icon={<Pencil size={15} />} onClick={() => (setEdit({ mode: 'rename-list', value: list.name }), closeAll())}>
          Rename list…
        </MenuItem>
        {ws.lists.length > 1 ? (
          <MenuItem icon={<Trash2 size={15} />} onClick={() => (setEdit({ mode: 'delete-list' }), closeAll())}>
            Delete list…
          </MenuItem>
        ) : null}
        <MenuItem icon={<FolderPlus size={15} />} onClick={() => (setEdit({ mode: 'new-section', value: '' }), closeAll())}>
          Add section…
        </MenuItem>
        <div class="menu-title">Sort</div>
        <MenuItem icon={<ArrowUpDown size={15} />} onClick={() => sortBy('name', 'asc')}>
          Symbol A → Z
        </MenuItem>
        <MenuItem icon={<ArrowUpDown size={15} />} onClick={() => sortBy('name', 'desc')}>
          Symbol Z → A
        </MenuItem>
        <MenuItem icon={<ArrowUpDown size={15} />} onClick={() => sortBy('change', 'desc')}>
          Change % high → low
        </MenuItem>
        <MenuItem icon={<ArrowUpDown size={15} />} onClick={() => sortBy('change', 'asc')}>
          Change % low → high
        </MenuItem>
        <MenuItem icon={<ArrowUpDown size={15} />} onClick={() => sortBy('flag', 'asc')}>
          Flagged first
        </MenuItem>
        <div class="menu-title">Share</div>
        <MenuItem icon={<Download size={15} />} onClick={() => (setIe(exportList(list)), closeAll())}>
          Import / export…
        </MenuItem>
      </Popover>

      {edit ? (
        edit.mode === 'delete-list' ? (
          <div class="wl-edit" role="alertdialog" aria-label="Delete list">
            <span style="flex:1">
              Delete “{list.name}” and its {syms} symbol{syms === 1 ? '' : 's'}?
            </span>
            <button class="btn" onClick={submitEdit}>
              Delete
            </button>
            <button class="btn" onClick={() => setEdit(null)}>
              Cancel
            </button>
          </div>
        ) : (
          <form
            class="wl-edit"
            onSubmit={(e) => {
              e.preventDefault();
              submitEdit();
            }}
          >
            <input
              class="input"
              style="flex:1"
              autoFocus
              maxLength={MAX_NAME}
              aria-label={edit.mode === 'new-list' ? 'New list name' : edit.mode === 'rename-list' ? 'List name' : edit.mode === 'new-section' ? 'Section name' : 'Section name'}
              placeholder={edit.mode === 'new-list' ? 'List name' : 'Section name'}
              value={edit.value}
              onInput={(e) => setEdit({ ...edit, value: (e.currentTarget as HTMLInputElement).value })}
              onKeyDown={(e) => e.key === 'Escape' && setEdit(null)}
            />
            <button class="btn primary" type="submit">
              Save
            </button>
            <button class="btn" type="button" onClick={() => setEdit(null)}>
              Cancel
            </button>
          </form>
        )
      ) : null}

      {ie !== null ? (
        <div class="wl-ie">
          <textarea
            class="textarea"
            rows={8}
            spellcheck={false}
            aria-label="Watchlist as text"
            value={ie}
            onInput={(e) => setIe((e.currentTarget as HTMLTextAreaElement).value)}
          />
          <div class="hint">
            Symbols like NSE:RELIANCE, separated by commas or new lines. A line starting with ### is a section. Works with lists exported from TradingView for the same symbols.
          </div>
          <div class="wl-ie-actions">
            <button class="btn primary" onClick={() => doImport(false)}>
              Add to this list
            </button>
            <button class="btn" onClick={() => doImport(true)}>
              As a new list
            </button>
            <button class="btn" aria-label="Copy text" onClick={() => void copyText()}>
              <Copy size={14} /> Copy
            </button>
            <button class="btn" onClick={() => setIe(null)}>
              Close
            </button>
          </div>
        </div>
      ) : null}

      {list.items.length === 0 ? <div class="empty">This list is empty. Add symbols with +.</div> : null}

      {visible.map((idx) => {
        const it = list.items[idx];
        const dropClass = drag && drag.over === idx && drag.from !== idx ? (drag.over < drag.from ? ' drop-above' : ' drop-below') : '';
        if (it.kind === 'sec') {
          return (
            <div key={it.uid} class={`wl-wrap wl-sec${drag?.from === idx ? ' dragging' : ''}${dropClass}`} data-wl-idx={idx} data-wl-sec={it.name}>
              <button class="grip" aria-label={`Drag section ${it.name}`} title="Drag to reorder" onPointerDown={(e) => startDrag(e, idx)} onPointerMove={moveDrag} onPointerUp={(e) => endDrag(e)} onPointerCancel={(e) => endDrag(e, true)}>
                <GripVertical size={14} />
              </button>
              <button class="sec-toggle" aria-expanded={!it.collapsed} aria-label={`${it.collapsed ? 'Expand' : 'Collapse'} section ${it.name}`} onClick={() => apply((l) => toggleSection(l, it.uid))}>
                {it.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                <span class="sec-name">{it.name}</span>
              </button>
              <button class="more" aria-label={`Options for section ${it.name}`} onClick={(e) => setRowMenu({ rect: (e.currentTarget as HTMLElement).getBoundingClientRect(), index: idx })}>
                <MoreHorizontal size={14} />
              </button>
            </div>
          );
        }
        const ticker = it.id.split(':')[1] ?? it.id;
        return (
          <div key={it.id} class={`wl-wrap${drag?.from === idx ? ' dragging' : ''}${dropClass}`} data-wl-idx={idx} data-wl-id={it.id}>
            <button class="grip" aria-label={`Drag ${ticker} to reorder`} title="Drag to reorder (or Alt + ↑ / ↓)" onPointerDown={(e) => startDrag(e, idx)} onPointerMove={moveDrag} onPointerUp={(e) => endDrag(e)} onPointerCancel={(e) => endDrag(e, true)}>
              <GripVertical size={14} />
            </button>
            <WatchRow item={it} current={active.symbolId === it.id} onPick={() => pickSymbol(active.id, it.id)} onKey={(e) => rowKey(e, idx)} />
            <button class="more" aria-label={`Options for ${ticker}`} onClick={(e) => setRowMenu({ rect: (e.currentTarget as HTMLElement).getBoundingClientRect(), index: idx })}>
              <MoreHorizontal size={14} />
            </button>
            <button class="x" aria-label={`Remove ${it.id}`} onClick={() => apply((l) => removeSym(l, it.id))}>
              <X size={13} />
            </button>
          </div>
        );
      })}

      <Popover rect={rowMenu?.rect ?? null} onClose={() => setRowMenu(null)} align="right" width={230}>
        {menuItem && rowMenu && menuItem.kind === 'sym' ? (
          <SymMenu
            item={menuItem}
            index={rowMenu.index}
            total={list.items.length}
            others={others.map((o) => ({ uid: o.uid, name: o.name, has: hasSym(o, menuItem.id) }))}
            onMove={(to) => (move(rowMenu.index, to), setRowMenu(null))}
            onFlag={(f) => (apply((l) => setFlag(l, menuItem.id, f)), setRowMenu(null))}
            onCopy={(uid, name) => {
              const before = workspace.value.lists.find((l) => l.uid === uid);
              updateWatchList(uid, (l) => addSym(l, menuItem.id));
              const after = workspace.value.lists.find((l) => l.uid === uid);
              toast(after !== before ? `Copied to ${name}` : `Not copied to ${name}`, after !== before ? menuItem.id.split(':')[1] : 'It is already there, or that list is full', after !== before ? 'info' : 'warn');
              setRowMenu(null);
            }}
            onRemove={() => (apply((l) => removeSym(l, menuItem.id)), setRowMenu(null))}
          />
        ) : null}
        {menuItem && rowMenu && menuItem.kind === 'sec' ? (
          <SecMenu
            item={menuItem}
            onRename={() => (setEdit({ mode: 'rename-section', uid: menuItem.uid, value: menuItem.name }), setRowMenu(null))}
            onMove={(d) => (apply((l) => moveSection(l, menuItem.uid, d)), setRowMenu(null))}
            onDelete={() => (apply((l) => removeSection(l, menuItem.uid)), setRowMenu(null))}
          />
        ) : null}
      </Popover>
    </div>
  );
}

function SymMenu(props: {
  item: SymItem;
  index: number;
  total: number;
  others: Array<{ uid: string; name: string; has: boolean }>;
  onMove: (to: 'up' | 'down' | 'top' | 'bottom') => void;
  onFlag: (f: FlagColor | undefined) => void;
  onCopy: (uid: string, name: string) => void;
  onRemove: () => void;
}) {
  const { item, index, total } = props;
  return (
    <div>
      <div class="menu-title">{item.id.split(':')[1] ?? item.id}</div>
      <MenuItem icon={<ArrowUp size={15} />} k="Alt+↑" onClick={() => (index > 0 ? props.onMove('up') : undefined)}>
        Move up
      </MenuItem>
      <MenuItem icon={<ArrowDown size={15} />} k="Alt+↓" onClick={() => (index < total - 1 ? props.onMove('down') : undefined)}>
        Move down
      </MenuItem>
      <MenuItem onClick={() => (index > 0 ? props.onMove('top') : undefined)}>Move to top</MenuItem>
      <MenuItem onClick={() => (index < total - 1 ? props.onMove('bottom') : undefined)}>Move to bottom</MenuItem>
      <div class="menu-title">Flag</div>
      <div class="flag-row" role="group" aria-label="Flag colour">
        {FLAGS.map((f) => (
          <button key={f} class={`flag-pick${item.flag === f ? ' on' : ''}`} data-flag={f} aria-label={`Flag ${f}`} title={f} style={{ background: FLAG_COLORS[f] }} onClick={() => props.onFlag(item.flag === f ? undefined : f)} />
        ))}
        <button class="flag-pick none" aria-label="No flag" title="No flag" onClick={() => props.onFlag(undefined)}>
          <X size={11} />
        </button>
      </div>
      {props.others.length > 0 ? <div class="menu-title">Copy to list</div> : null}
      {props.others.map((o) => (
        <MenuItem key={o.uid} icon={<Copy size={15} />} k={o.has ? 'there' : undefined} onClick={() => props.onCopy(o.uid, o.name)}>
          {o.name}
        </MenuItem>
      ))}
      <MenuItem icon={<Trash2 size={15} />} onClick={props.onRemove}>
        Remove from list
      </MenuItem>
    </div>
  );
}

function SecMenu(props: { item: SecItem; onRename: () => void; onMove: (d: -1 | 1) => void; onDelete: () => void }) {
  return (
    <div>
      <div class="menu-title">{props.item.name}</div>
      <MenuItem icon={<Pencil size={15} />} onClick={props.onRename}>
        Rename section…
      </MenuItem>
      <MenuItem icon={<ArrowUp size={15} />} onClick={() => props.onMove(-1)}>
        Move section up
      </MenuItem>
      <MenuItem icon={<ArrowDown size={15} />} onClick={() => props.onMove(1)}>
        Move section down
      </MenuItem>
      <MenuItem icon={<Trash2 size={15} />} onClick={props.onDelete}>
        Delete section (keeps its symbols)
      </MenuItem>
    </div>
  );
}
