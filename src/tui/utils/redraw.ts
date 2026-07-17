import type { Instance } from "ink";

let instance: Instance | null = null;

export function registerInkInstance(inst: Instance): void {
  instance = inst;
}

/**
 * CC `app:redraw` (ctrl+l): clear the visible screen + scrollback, then force
 * Ink to do a full repaint of its last frame. Stock Ink's public `clear()` only
 * erases and re-syncs (so the next render no-ops); it doesn't repaint. The
 * faithful equivalent of CC's forked `forceRedraw` is Ink's own `resized()`
 * reset — wipe the tracked `lastOutput` so the next `onRender` can't diff-skip,
 * then schedule that render. Preserves all component state (no remount).
 */
export function redrawScreen(): void {
  const inst = instance as Instance & {
    lastOutput?: string;
    lastOutputToRender?: string;
    lastOutputHeight?: number;
    onRender?: () => void;
  } | null;
  if (!inst) return;
  // Clear visible terminal + scrollback, home cursor.
  process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
  if (inst.lastOutput !== undefined) inst.lastOutput = "";
  if (inst.lastOutputToRender !== undefined) inst.lastOutputToRender = "";
  if (inst.lastOutputHeight !== undefined) inst.lastOutputHeight = 0;
  inst.onRender?.();
}
