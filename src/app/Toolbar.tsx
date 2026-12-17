// Left drawing toolbar (desktop) — also reused inside the mobile "Draw" sheet.

import { ArrowLeftRight, ArrowUpDown, ArrowUpRight, Brush, ChartNoAxesGantt, Circle, Eye, EyeOff, GitFork, Magnet, Minus, MousePointer2, MoveUpRight, Redo2, Ruler, SeparatorVertical, Shapes, Square, Trash2, TrendingDown, TrendingUp, Type, Undo2, Rows3, ListOrdered, Pin } from 'lucide-preact';
import type { JSX } from 'preact';
import { TOOL_DEFS, type ToolId } from '../drawings/model';
import { patchWorkspace, workspace, type Magnet as MagnetMode } from '../state/workspace';
import { activeManager, activeTool, drawingHint, drawingsTick, stayInTool } from './drawingsHook';
import { MenuItem, Popover, usePopover } from './ui';

const ICONS: Record<ToolId, JSX.Element> = {
  cursor: <MousePointer2 size={18} />,
  trendline: <TrendingUp size={18} />,
  ray: <MoveUpRight size={18} />,
  hline: <Minus size={18} />,
  vline: <SeparatorVertical size={18} />,
  rect: <Square size={17} />,
  channel: <Rows3 size={18} />,
  fib: <ListOrdered size={18} />,
  long: <TrendingUp size={18} color="var(--up)" />,
  short: <TrendingDown size={18} color="var(--down)" />,
  text: <Type size={18} />,
  measure: <Ruler size={18} />,
  arrow: <ArrowUpRight size={18} />,
  ellipse: <Circle size={17} />,
  brush: <Brush size={17} />,
  fibext: <ChartNoAxesGantt size={18} />,
  pitchfork: <GitFork size={18} />,
  pricerange: <ArrowUpDown size={18} />,
  daterange: <ArrowLeftRight size={18} />,
};

/** the newer tools live in one flyout so the toolbar keeps its size */
export const MORE_TOOLS: ToolId[] = ['arrow', 'ellipse', 'brush', 'pitchfork', 'fibext', 'pricerange', 'daterange'];

const ORDER: (ToolId | '|')[] = ['cursor', '|', 'trendline', 'ray', 'hline', 'vline', 'channel', '|', 'rect', 'fib', 'measure', '|', 'long', 'short', '|', 'text'];
const NEXT_MAGNET: Record<MagnetMode, MagnetMode> = { off: 'weak', weak: 'strong', strong: 'off' };

export function DrawingToolbar({ vertical = true }: { vertical?: boolean }) {
  void drawingsTick.value; // re-render when history/selection changes
  const tool = activeTool.value;
  const ws = workspace.value;
  const m = activeManager();
  const hidden = m?.hiddenAll ?? false;
  const more = usePopover();
  const moreOn = MORE_TOOLS.includes(tool);

  return (
    <div class={vertical ? 'toolbar' : 'toolbar-h'} role="toolbar" aria-label="Drawing tools">
      {ORDER.map((t, i) =>
        t === '|' ? (
          <div class="divider" key={`d${i}`} />
        ) : (
          <button key={t} class={`ibtn${tool === t ? ' on' : ''}`} title={t === 'cursor' ? 'Cursor / select (Esc)' : TOOL_DEFS[t].label} aria-label={t === 'cursor' ? 'Cursor' : TOOL_DEFS[t].label} aria-pressed={tool === t} onClick={() => (activeTool.value = t)}>
            {ICONS[t]}
          </button>
        ),
      )}
      <button class={`ibtn${moreOn ? ' on' : ''}`} title={moreOn ? TOOL_DEFS[tool as Exclude<ToolId, 'cursor'>].label : 'More drawing tools'} aria-label="More drawing tools" aria-haspopup="menu" data-testid="more-tools" onClick={more.toggle}>
        {moreOn ? ICONS[tool] : <Shapes size={18} />}
        <span class="mini">▾</span>
      </button>
      <Popover rect={more.rect} onClose={more.close}>
        <div data-testid="more-tools-menu">
          <div class="menu-title">More drawing tools</div>
          {MORE_TOOLS.map((t) => (
            <MenuItem
              key={t}
              icon={ICONS[t]}
              on={tool === t}
              onClick={() => {
                activeTool.value = t;
                more.close();
              }}
            >
              {TOOL_DEFS[t as Exclude<ToolId, 'cursor'>].label}
            </MenuItem>
          ))}
        </div>
      </Popover>
      <div class="divider" />
      <button class={`ibtn${ws.magnet !== 'off' ? ' on' : ''}`} title={`Magnet: ${ws.magnet} (click to change)`} aria-label={`Magnet ${ws.magnet}`} onClick={() => patchWorkspace({ magnet: NEXT_MAGNET[ws.magnet] })}>
        <Magnet size={17} />
        {ws.magnet === 'strong' ? <span class="mini">S</span> : null}
      </button>
      <button class={`ibtn${stayInTool.value ? ' on' : ''}`} title="Stay in drawing mode" aria-label="Stay in drawing mode" onClick={() => (stayInTool.value = !stayInTool.value)}>
        <Pin size={16} />
      </button>
      <button class="ibtn" title="Undo (Ctrl/⌘ Z)" aria-label="Undo" disabled={!m?.canUndo} onClick={() => m?.undo()}>
        <Undo2 size={16} />
      </button>
      <button class="ibtn" title="Redo (Ctrl/⌘ ⇧ Z)" aria-label="Redo" disabled={!m?.canRedo} onClick={() => m?.redo()}>
        <Redo2 size={16} />
      </button>
      <button class={`ibtn${hidden ? ' on' : ''}`} title={hidden ? 'Show drawings' : 'Hide all drawings'} aria-label="Toggle drawings" onClick={() => (m?.toggleAllHidden(), drawingsTick.value++)}>
        {hidden ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
      <button class="ibtn" title="Delete all drawings on this symbol" aria-label="Delete all drawings" disabled={!m || m.getDrawings().length === 0} onClick={() => confirmClear(m)}>
        <Trash2 size={16} />
      </button>
    </div>
  );
}

function confirmClear(m: ReturnType<typeof activeManager>): void {
  if (!m) return;
  const n = m.getDrawings().length;
  if (n > 0 && window.confirm(`Delete all ${n} drawing${n === 1 ? '' : 's'} on this symbol? (Ctrl/⌘ Z restores them)`)) m.clear();
}

/** thin hint strip shown while a drawing tool is active */
export function DrawingHint() {
  const h = drawingHint.value;
  const tool = activeTool.value;
  if (tool === 'cursor' || !h) return null;
  return <div class="draw-hint">{h}</div>;
}
