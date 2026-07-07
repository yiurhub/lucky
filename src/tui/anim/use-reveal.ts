import { useRef, useState } from "react";
import { useFrameLoop } from "./use-frame-loop.js";

/** Progressive line reveal for a block of `total` lines. On mount the visible
 *  count grows from 0 to `total` over ~30 ticks (step adapts to the size so a
 *  big block doesn't take longer than a small one), then the loop clears —
 *  nothing ticks once the block is fully shown. Disabled (returns `total`
 *  immediately) for single-line blocks and very large ones where the sweep
 *  would read as jank rather than motion. */
export function useReveal(total: number): number {
  const disabled = total <= 1 || total > 120;
  const [visible, setVisible] = useState(disabled ? total : 0);
  const totalRef = useRef(total);
  totalRef.current = total;
  const step = Math.max(2, Math.ceil(total / 30));
  useFrameLoop(
    !disabled && visible < totalRef.current,
    16,
    () => setVisible((v) => Math.min(totalRef.current, v + step)),
  );
  return visible;
}
