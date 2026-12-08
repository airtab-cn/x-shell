import { useEffect, useRef } from 'react';
import type { PointerEvent, HTMLAttributes } from 'react';

type Entry = { group: string; id?: string };
type Drop = Entry & { after: boolean };
type Drag = { pointer: number; startX: number; startY: number; source: Entry; active: boolean };

export function useSidebarDrag(enabled: boolean, drop: (source: Entry, target: Drop) => void): HTMLAttributes<HTMLDivElement> {
  const drag = useRef<Drag>(undefined);
  const indicator = useRef<HTMLElement>(undefined);
  const scrollFrame = useRef(0);
  const ignoreClick = useRef(false);

  function highlight(row?: HTMLElement, position?: string) {
    if (indicator.current !== row) indicator.current?.removeAttribute('data-drop');
    if (row && position) row.dataset.drop = position;
    indicator.current = row;
  }

  function clear() {
    drag.current = undefined;
    cancelAnimationFrame(scrollFrame.current);
    highlight();
  }
  useEffect(() => clear, []);

  function locate(tree: HTMLDivElement, source: Entry, x: number, y: number) {
    const hit = document.elementFromPoint(x, y);
    const section = hit?.closest<HTMLElement>('[data-sidebar-group]');
    if (!section || !tree.contains(section)) return;
    const group = section.dataset.sidebarGroup!;
    const header = section.querySelector<HTMLElement>('.group-header')!;
    const row = source.id === undefined ? header : hit?.closest<HTMLElement>('.session-entry') ?? header;
    const id = row.dataset.sidebarSession;
    if (source.id === undefined ? !group || source.group === group : source.id === id && source.group === group) return;
    const { top, height } = row.getBoundingClientRect();
    const after = y >= top + height / 2;
    const position = source.id !== undefined && id === undefined ? 'inside' : after ? 'after' : 'before';
    return { row, position, target: { group, id, after } };
  }

  function end(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const tree = event.currentTarget;
    const destination = commit && current.active && locate(tree, current.source, event.clientX, event.clientY);
    clear();
    delete tree.dataset.dragging;
    if (tree.hasPointerCapture(event.pointerId)) tree.releasePointerCapture(event.pointerId);
    if (destination) drop(current.source, destination.target);
  }

  return {
    onPointerDown(event) {
      ignoreClick.current = false;
      const hit = (event.target as HTMLElement).closest<HTMLElement>('.group-row, .session-row');
      const group = hit?.closest<HTMLElement>('[data-sidebar-group]')?.dataset.sidebarGroup;
      if (!enabled || event.pointerType !== 'mouse' || event.button !== 0 || group === undefined) return;
      const id = hit?.closest<HTMLElement>('[data-sidebar-session]')?.dataset.sidebarSession;
      if (!group && id === undefined) return;
      drag.current = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, source: { group, id }, active: false };
    },
    onPointerMove(event) {
      const current = drag.current;
      if (!current || current.pointer !== event.pointerId) return;
      const tree = event.currentTarget;
      const { clientX: x, clientY: y } = event;
      const { source } = current;
      if (!current.active) {
        if (Math.hypot(x - current.startX, y - current.startY) < 6) return;
        current.active = true;
        ignoreClick.current = true;
        tree.dataset.dragging = '';
        tree.setPointerCapture(event.pointerId);
      }
      event.preventDefault();
      cancelAnimationFrame(scrollFrame.current);
      const { left, right, top, bottom } = tree.getBoundingClientRect();
      const step = x < left || x > right || y < top || y > bottom ? 0 : y < top + 20 ? -8 : y > bottom - 20 ? 8 : 0;
      function reveal() {
        const destination = locate(tree, source, x, y);
        highlight(destination?.row, destination?.position);
        if (!step) return;
        const previous = tree.scrollTop;
        tree.scrollTop += step;
        if (tree.scrollTop !== previous) scrollFrame.current = requestAnimationFrame(reveal);
      }
      reveal();
    },
    onPointerLeave() { if (!drag.current?.active) clear(); },
    onPointerUp: event => end(event, true),
    onPointerCancel: event => end(event, false),
    onLostPointerCapture: event => end(event, false),
    onKeyDownCapture(event) {
      if (event.key !== 'Escape' || !drag.current) return;
      const { pointer } = drag.current;
      clear();
      delete event.currentTarget.dataset.dragging;
      if (event.currentTarget.hasPointerCapture(pointer)) event.currentTarget.releasePointerCapture(pointer);
    },
    onClickCapture(event) {
      if (ignoreClick.current && event.detail) event.stopPropagation();
    },
  };
}
