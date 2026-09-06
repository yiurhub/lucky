// OS window drag. The custom-drag pattern (mousedown → track → IPC
// moveBy → mouseup) is more reliable than `-webkit-app-region: drag`
// for frameless windows stacked above other OS surfaces.

import { useEffect, useRef } from 'react';

const DRAG_THRESHOLD_PX = 2;

interface DragState {
  active: boolean;
  moved: boolean;
  lastX: number;
  lastY: number;
  startX: number;
  startY: number;
}

/**
 * Attach mouse-driven OS window drag to the returned ref's element
 * (typically the titlebar). Drag state is held in a ref so the
 * listeners never re-bind on re-render.
 *
 * Drag starts only after a 2px threshold to avoid jitter on simple
 * clicks. Drags that began on an interactive child (input, button,
 * select, textarea, anything with `data-no-drag`) are ignored.
 *
 * The `window:moveBy` IPC moves the SENDER's window, so the same
 * channel works for the pet and every secondary window — each
 * window moves itself.
 *
 * `enabled: false` (titlebar variants that use the native
 * `-webkit-app-region: drag` instead) skips the listener binding
 * while keeping the ref usable.
 */
export function useDragWindow<T extends HTMLElement>(enabled = true): React.RefObject<T> {
  const ref = useRef<T>(null);
  const drag = useRef<DragState>({ active: false, moved: false, lastX: 0, lastY: 0, startX: 0, startY: 0 });

  useEffect(() => {
    if (!enabled) return;
    const onDown = (e: MouseEvent): void => {
      if (e.button !== 0) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, button, select, textarea, [data-no-drag]')) return;
      drag.current = {
        active: true,
        moved: false,
        lastX: e.screenX,
        lastY: e.screenY,
        startX: e.screenX,
        startY: e.screenY,
      };
    };
    const onMove = (e: MouseEvent): void => {
      const d = drag.current;
      if (!d.active) return;
      if (!d.moved) {
        const dx = e.screenX - d.startX;
        const dy = e.screenY - d.startY;
        if (Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) {
          d.lastX = e.screenX;
          d.lastY = e.screenY;
          return;
        }
        d.moved = true;
      }
      const dx = e.screenX - d.lastX;
      const dy = e.screenY - d.lastY;
      d.lastX = e.screenX;
      d.lastY = e.screenY;
      if (dx === 0 && dy === 0) return;
      void window.lucky.window.moveBy(dx, dy);
    };
    const onUp = (): void => {
      if (!drag.current.active) return;
      drag.current.active = false;
      drag.current.moved = false;
      void window.lucky.window.dragEnd();
    };
    const el = ref.current;
    if (!el) return;
    el.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      el.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [enabled]);

  return ref;
}
