// The Trader page's screen: panels in a tree of splits. Drag the line between two panels to make one bigger and the other smaller (or use the
// arrow keys on it); each panel has ⋯ (swap it for another, or add one beside it), maximize and ✕ (take it off the screen). "Add panel" brings
// back any panel that is not shown. Every change is remembered on this device, and Undo takes the last ones back.

import { useEffect, useRef, useState } from 'preact/hooks';
import { Layers, Maximize2, MoreHorizontal, Plus, Undo2, X, Minimize2 } from 'lucide-preact';
import { MenuItem, Popover, usePopover } from '../ui';
import {
  PRESETS,
  WIDGETS,
  WIDGET_INFO,
  addWidget,
  defaultLayout,
  findLeaf,
  hiddenWidgets,
  removeLeaf,
  replaceLeaf,
  setRatio,
  splitLeaf,
  widgetsIn,
  type Leaf,
  type Node,
  type Split,
} from '../../trader/layout';
import { useSize } from './charts';
import { commitTree, finishDrag, previewTree, resetLayout, traderTree, undoDepth, undoLayout } from './state';
import { WIDGET_VIEWS } from './widgets';

const GAP = 6;

interface Ctx {
  setMax: (id: string | null) => void;
}

function Divider({ node }: { node: Split }) {
  const row = node.dir === 'row';
  const start = useRef<{ tree: Node | null } | null>(null);
  const kb = useRef<{ tree: Node | null } | null>(null);
  const [drag, setDrag] = useState(false);

  const ratioAt = (e: PointerEvent, parent: HTMLElement): number => {
    const r = parent.getBoundingClientRect();
    return row ? (e.clientX - r.left - GAP / 2) / Math.max(1, r.width - GAP) : (e.clientY - r.top - GAP / 2) / Math.max(1, r.height - GAP);
  };
  const down = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    start.current = { tree: traderTree.peek() };
    setDrag(true);
    document.body.classList.add('dk-dragging', row ? 'dk-col' : 'dk-row');
  };
  const move = (e: PointerEvent): void => {
    if (!start.current) return;
    const parent = (e.currentTarget as HTMLElement).parentElement as HTMLElement;
    previewTree(setRatio(traderTree.peek(), node.id, ratioAt(e, parent)));
  };
  const up = (): void => {
    if (!start.current) return;
    finishDrag(start.current.tree);
    start.current = null;
    setDrag(false);
    document.body.classList.remove('dk-dragging', 'dk-col', 'dk-row');
  };
  const key = (e: KeyboardEvent): void => {
    const big = e.shiftKey ? 0.1 : 0.02;
    const dec = row ? 'ArrowLeft' : 'ArrowUp';
    const inc = row ? 'ArrowRight' : 'ArrowDown';
    let next: number | null = null;
    if (e.key === dec) next = node.ratio - big;
    else if (e.key === inc) next = node.ratio + big;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 1;
    else if (e.key === 'Enter' || e.key === ' ') next = 0.5;
    if (next === null) return;
    e.preventDefault();
    if (!kb.current) kb.current = { tree: traderTree.peek() };
    previewTree(setRatio(traderTree.peek(), node.id, next));
  };
  const endKey = (): void => {
    if (!kb.current) return;
    finishDrag(kb.current.tree);
    kb.current = null;
  };
  return (
    <div
      class={`dk-div${drag ? ' drag' : ''}`}
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label={row ? 'Resize: drag left or right (arrow keys work too)' : 'Resize: drag up or down (arrow keys work too)'}
      aria-valuemin={8}
      aria-valuemax={92}
      aria-valuenow={Math.round(node.ratio * 100)}
      tabIndex={0}
      data-testid={`dk-div-${node.id}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDblClick={() => commitTree(setRatio(traderTree.peek(), node.id, 0.5))}
      onKeyDown={key}
      onKeyUp={endKey}
      onBlur={endKey}
    />
  );
}

function LeafView({ leaf, ctx, maximized }: { leaf: Leaf; ctx: Ctx; maximized?: boolean }) {
  const V = WIDGET_VIEWS[leaf.w];
  const info = WIDGET_INFO[leaf.w];
  const menu = usePopover();
  const tree = traderTree.value;
  const hidden = hiddenWidgets(tree);
  const act = (f: () => void): void => {
    menu.close();
    f();
  };
  return (
    <section class={`dk-leaf${maximized ? ' max' : ''}`} data-widget={leaf.w} data-testid={`dk-${leaf.w}`} aria-label={info.title}>
      <header class="dk-head">
        <span class="dk-title">{info.title}</span>
        {V.Extra ? <V.Extra /> : null}
        <span class="spacer" />
        <button class="ibtn dk-btn" aria-label={`${info.title}: change or add panels`} title="Swap this panel for another, or add one beside it" data-testid={`dk-menu-${leaf.w}`} onClick={menu.toggle}>
          <MoreHorizontal size={16} />
        </button>
        <button class="ibtn dk-btn" aria-label={maximized ? `Restore ${info.title}` : `Make ${info.title} fill the page`} title={maximized ? 'Back to the layout (Esc)' : 'Fill the whole page'} data-testid={`dk-max-${leaf.w}`} onClick={() => ctx.setMax(maximized ? null : leaf.id)}>
          {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        <button
          class="ibtn dk-btn"
          aria-label={`Remove ${info.title} from this screen`}
          title="Take this panel off the screen (Add panel brings it back)"
          data-testid={`dk-remove-${leaf.w}`}
          onClick={() => {
            ctx.setMax(null);
            commitTree(removeLeaf(traderTree.peek(), leaf.id));
          }}
        >
          <X size={16} />
        </button>
      </header>
      <Popover rect={menu.rect} onClose={menu.close} align="right">
        <div class="dk-menu" data-testid="dk-panel-menu">
          <div class="menu-title">Show here instead</div>
          {WIDGETS.filter((w) => w !== leaf.w).map((w) => (
            <MenuItem key={w} onClick={() => act(() => commitTree(replaceLeaf(traderTree.peek(), leaf.id, w)))}>
              <span data-testid={`dk-replace-${w}`}>
                {WIDGET_INFO[w].title}
                {widgetsIn(tree).includes(w) ? <span class="muted"> · swap places</span> : null}
              </span>
            </MenuItem>
          ))}
          {hidden.length > 0 ? (
            <>
              <div class="menu-title">Add to the right</div>
              {hidden.map((w) => (
                <MenuItem key={w} onClick={() => act(() => commitTree(splitLeaf(traderTree.peek(), leaf.id, 'row', w)))}>
                  <span data-testid={`dk-right-${w}`}>{WIDGET_INFO[w].title}</span>
                </MenuItem>
              ))}
              <div class="menu-title">Add below</div>
              {hidden.map((w) => (
                <MenuItem key={w} onClick={() => act(() => commitTree(splitLeaf(traderTree.peek(), leaf.id, 'col', w)))}>
                  <span data-testid={`dk-below-${w}`}>{WIDGET_INFO[w].title}</span>
                </MenuItem>
              ))}
            </>
          ) : null}
        </div>
      </Popover>
      <div class="dk-body">
        <V.Body />
      </div>
    </section>
  );
}

function NodeView({ node, ctx }: { node: Node; ctx: Ctx }) {
  if (node.t === 'leaf') return <LeafView leaf={node} ctx={ctx} />;
  return (
    <div class={`dk-split ${node.dir}`}>
      <div class="dk-cell" style={{ flex: `${node.ratio} 1 0%` }}>
        <NodeView node={node.a} ctx={ctx} />
      </div>
      <Divider node={node} />
      <div class="dk-cell" style={{ flex: `${1 - node.ratio} 1 0%` }}>
        <NodeView node={node.b} ctx={ctx} />
      </div>
    </div>
  );
}

/** the row above the panels: add a panel, pick a ready-made layout, undo */
function DockBar({ box }: { box: { w: number; h: number } }) {
  const add = usePopover();
  const lay = usePopover();
  const tree = traderTree.value;
  const hidden = hiddenWidgets(tree);
  const undo = undoDepth.value;
  return (
    <div class="dk-bar" data-testid="dk-bar">
      <button class="btn" data-testid="dk-add" onClick={add.toggle} disabled={hidden.length === 0} title={hidden.length === 0 ? 'Every panel is already on the screen' : 'Put another panel on the screen'}>
        <Plus size={15} /> Add panel
      </button>
      <Popover rect={add.rect} onClose={add.close}>
        <div class="dk-menu" data-testid="dk-add-menu">
          {hidden.map((w) => (
            <MenuItem
              key={w}
              onClick={() => {
                add.close();
                commitTree(addWidget(traderTree.peek(), w, box));
              }}
            >
              <span class="dk-opt" data-testid={`dk-add-${w}`}>
                <b>{WIDGET_INFO[w].title}</b>
                <span class="muted">{WIDGET_INFO[w].blurb}</span>
              </span>
            </MenuItem>
          ))}
        </div>
      </Popover>
      <button class="btn" data-testid="dk-layouts" onClick={lay.toggle} title="Ready-made layouts">
        <Layers size={15} /> Layouts
      </button>
      <Popover rect={lay.rect} onClose={lay.close}>
        <div class="dk-menu" data-testid="dk-layouts-menu">
          {PRESETS.map((p) => (
            <MenuItem
              key={p.id}
              onClick={() => {
                lay.close();
                commitTree(p.build());
              }}
            >
              <span class="dk-opt" data-testid={`dk-preset-${p.id}`}>
                <b>{p.label}</b>
                <span class="muted">{p.blurb}</span>
              </span>
            </MenuItem>
          ))}
          <div class="menu-title" />
          <MenuItem
            onClick={() => {
              lay.close();
              resetLayout();
            }}
          >
            <span data-testid="dk-reset">Reset to the default layout</span>
          </MenuItem>
        </div>
      </Popover>
      <button class="btn" data-testid="dk-undo" onClick={undoLayout} disabled={undo === 0} title="Undo the last layout change">
        <Undo2 size={15} /> Undo
      </button>
      <span class="dk-hint hide-sm">Drag the lines between panels to resize · ⋯ swaps a panel · ✕ removes it</span>
    </div>
  );
}

export function Dock() {
  const tree = traderTree.value;
  const [ref, size] = useSize<HTMLDivElement>();
  const [maxId, setMaxId] = useState<string | null>(null);
  const ctx: Ctx = { setMax: setMaxId };
  const maxLeaf = maxId ? findLeaf(tree, maxId) : null;

  useEffect(() => {
    if (!maxLeaf) return;
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMaxId(null);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [maxLeaf?.id]);

  return (
    <div class="dock" data-testid="dock">
      <DockBar box={size} />
      <div class="dk-area" ref={ref}>
        {maxLeaf ? (
          <LeafView leaf={maxLeaf} ctx={ctx} maximized />
        ) : tree ? (
          <NodeView node={tree} ctx={ctx} />
        ) : (
          <div class="dk-empty" data-testid="dk-empty">
            <b>Nothing on the screen</b>
            <span class="muted">Pick a ready-made layout, or add panels one by one.</span>
            <div class="row">
              {PRESETS.map((p) => (
                <button key={p.id} class="btn" onClick={() => commitTree(p.build())} title={p.blurb}>
                  {p.label}
                </button>
              ))}
              <button class="btn" onClick={() => commitTree(defaultLayout())}>
                Default
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
