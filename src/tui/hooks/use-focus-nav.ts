import { useRef, useState } from "react";
import { useInput } from "ink";

/** Shared focus movement for a `count`-item keyboard list: ↑/↓ move a clamped
 *  focus index, with optional edge hooks (`onUpAtTop`/`onDownAtBottom`) so a
 *  caller can hand focus off at the boundary (e.g. into a custom-input row).
 *  `enabled` gates the hook so a list that shares the screen with another
 *  focus mode (typing) can suspend arrow capture. Owns only arrows — pick /
 *  toggle / submit stay in the caller. */
export function useFocusNav(
  count: number,
  opts: {
    enabled?: boolean;
    onUpAtTop?: () => void;
    onDownAtBottom?: () => void;
  } = {},
) {
  const [idx, setIdx] = useState(0);
  const idxRef = useRef(0);
  idxRef.current = idx;
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useInput(
    (_char, key) => {
      if (key.upArrow) {
        if (idxRef.current <= 0) optsRef.current.onUpAtTop?.();
        else setIdx(idxRef.current - 1);
      } else if (key.downArrow) {
        if (idxRef.current >= count - 1) optsRef.current.onDownAtBottom?.();
        else setIdx(idxRef.current + 1);
      }
    },
    { isActive: opts.enabled ?? true },
  );

  return [idx, setIdx] as const;
}
