// Shared animejs helpers — the surfaces that own an enter/exit motion
// (action panel, toasts) route through these so we get one
// `prefers-reduced-motion` fallback, one timing/easing vocabulary, and
// no per-surface CSS keyframe soup.
//
// `prefers-reduced-motion` users get an instant snap — no animation,
// no perceived lag. Detection is per-call (cheap read of the media
// query) so a user toggling the OS setting mid-session takes effect
// without remount.

import { animate } from 'animejs';

/** Snapshot the OS-level reduce-motion preference. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

interface AnimateInOptions {
  /** ms. Defaults to 220 — feels snappy without rushing text. */
  durationMs?: number;
  /** px to translate from below. Defaults to 8. */
  fromY?: number;
  easing?: string;
}

/** Fade + slide-up entrance. Pairs with `animateOut` for symmetric exit. */
export function animateIn(el: HTMLElement | null, opts: AnimateInOptions = {}): void {
  if (!el) return;
  if (prefersReducedMotion()) return;
  animate(el, {
    opacity: [0, 1],
    translateY: [opts.fromY ?? 8, 0],
    duration: opts.durationMs ?? 220,
    easing: opts.easing ?? 'outQuad',
  });
}

/** Fade + slide-down exit. The caller is responsible for unmounting
 *  AFTER the animation completes (otherwise the element vanishes mid-
 *  flight). `onDone` fires when the animation reaches its end. */
export function animateOut(el: HTMLElement | null, opts: AnimateInOptions & { onDone?: () => void } = {}): void {
  if (!el) {
    opts.onDone?.();
    return;
  }
  if (prefersReducedMotion()) {
    opts.onDone?.();
    return;
  }
  animate(el, {
    opacity: [1, 0],
    translateY: [0, -(opts.fromY ?? 8)],
    duration: opts.durationMs ?? 180,
    easing: opts.easing ?? 'inQuad',
    onComplete: () => opts.onDone?.(),
  });
}
