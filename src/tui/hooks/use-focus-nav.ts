import { useState } from "react";
import { useInput } from "ink";

export type FocusNavOptions = { enabled?: boolean; onDownAtBottom?: () => void; [key: string]: any };

/** Pure focus-index transition. Exported so the nav math is unit-testable
 *  without ink's TTY-bound keypress routing. ↑ wraps; ↓ increments and clamps
 *  at the last row (caller fires `onDownAtBottom` there). */
export function nextFocusIdx(
  key: { upArrow?: boolean; downArrow?: boolean },
  idx: number,
  count: number,
): number {
  if (count <= 0) return 0;
  if (key.upArrow) return (idx - 1 + count) % count;
  if (key.downArrow) return idx >= count - 1 ? idx : idx + 1;
  return idx;
}

/** Arrow-key focus index over `count` items. ↑ wraps; ↓ increments and, at the
 *  last row, fires `onDownAtBottom` (so a parent can hand focus to a custom-
 *  input row) instead of moving. Gated by `enabled` so a parent that owns its
 *  own input mode (SelectList's "write your own" row) can mute navigation.
 *  Drives SelectList (the `ask` picker) + PermissionOptions (the approval
 *  card). The previous body was a no-op stub returning idx 0, so ↑/↓ was dead
 *  and Enter always picked the first row — only 1-9 hotkeys worked. */
export function useFocusNav(count: number, options?: FocusNavOptions): [number, (n: number) => void, any] {
  const [idx, setIdx] = useState(0);
  const enabled = options?.enabled !== false;
  useInput((_char, key) => {
    if (!enabled || count <= 0) return;
    if (!key.upArrow && !key.downArrow) return;
    const next = nextFocusIdx(key, idx, count);
    if (next !== idx) setIdx(next);
    else if (key.downArrow) options?.onDownAtBottom?.();
  });
  // Clamp if the options list shrank below the current index.
  const safe = count > 0 ? Math.min(idx, count - 1) : 0;
  return [safe, setIdx, { idx: safe }];
}
