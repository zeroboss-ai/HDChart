// Small shared UI primitives: popover menus, dialogs, feed badge.

import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { X } from 'lucide-preact';
import type { FeedStatus } from '../types';
import { STATE_LABEL } from './store';

export function usePopover() {
  const [rect, setRect] = useState<DOMRect | null>(null);
  return {
    open: rect !== null,
    rect,
    toggle: (e: Event) => {
      const el = e.currentTarget as HTMLElement;
      setRect((r) => (r ? null : el.getBoundingClientRect()));
    },
    close: () => setRect(null),
  };
}

export function Popover({ rect, onClose, children, align = 'left', width }: { rect: DOMRect | null; onClose: () => void; children: ComponentChildren; align?: 'left' | 'right'; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!rect || !ref.current) return;
    const w = ref.current.offsetWidth;
    const h = ref.current.offsetHeight;
    let left = align === 'right' ? rect.right - w : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = rect.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, rect.top - h - 6);
    setPos({ left, top });
  }, [rect, align]);

  useEffect(() => {
    if (!rect) return;
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    // defer so the click that opened the popover doesn't immediately close it
    const id = setTimeout(() => document.addEventListener('pointerdown', down, true), 0);
    document.addEventListener('keydown', key);
    return () => {
      clearTimeout(id);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key);
    };
  }, [rect, onClose]);

  if (!rect) return null;
  return (
    <div ref={ref} class="popover" style={{ left: `${pos?.left ?? -9999}px`, top: `${pos?.top ?? -9999}px`, width: width ? `${width}px` : undefined, visibility: pos ? 'visible' : 'hidden' }} /* Preact 11 does not add 'px' to numbers */>
      {children}
    </div>
  );
}

export function MenuItem(props: { icon?: JSX.Element; on?: boolean; k?: string; disabled?: boolean; onClick: () => void; children: ComponentChildren }) {
  return (
    <button class={`menu-item${props.on ? ' on' : ''}`} disabled={props.disabled} title={props.disabled ? 'Unavailable while comparing — remove the comparison first' : undefined} onClick={props.onClick}>
      {props.icon}
      <span>{props.children}</span>
      {props.k ? <span class="k">{props.k}</span> : null}
    </button>
  );
}

/** `full`: on a phone (or a landscape phone) the dialog fills the whole screen instead of floating as a small card — for screens that need the room, like the option chain.
 *  `side`: compact non-blocking popup docked to one side (bottom-right on desktop, bottom sheet on mobile) with an × close button. */
export function Dialog({ title, onClose, wide, full, side, children }: { title: string; onClose: () => void; wide?: boolean; full?: boolean; side?: boolean; children: ComponentChildren }) {
  // a layout effect, so Escape works from the first moment the dialog is on screen (a passive effect only runs after the next paint, and a key
  // pressed in between was lost and left the dialog open)
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  if (side) {
    return (
      <div class="dialog side" role="dialog" aria-label={title}>
        <div class="dialog-head">
          <h2>{title}</h2>
          <button class="ibtn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    );
  }
  return (
    <div class={`scrim${full ? ' full' : ''}`} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class={`dialog${wide ? ' wide' : ''}${full ? ' full' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div class="dialog-head">
          <h2>{title}</h2>
          <button class="ibtn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function FeedBadge({ status, onClick }: { status: FeedStatus | undefined; onClick?: () => void }) {
  if (!status) return null;
  const el = (
    <span class={`badge ${status.state}`} title={status.warning ? `${status.detail} — ${status.warning}` : status.detail}>
      {STATE_LABEL[status.state]}
    </span>
  );
  return onClick ? (
    <button onClick={onClick} aria-label={`${STATE_LABEL[status.state]}: ${status.detail}`}>
      {el}
    </button>
  ) : (
    el
  );
}
