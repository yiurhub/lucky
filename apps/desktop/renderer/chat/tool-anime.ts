// Tool-status bubble content as animated HTML. Replaces the old text
// representation ("name · 执行中…" / "name · ✓ 完成") with a macOS-style
// spinner for the running phase and a ring + checkmark draw-in for the
// done phase. Hairline strokes, muted greys, macOS system green on the
// check — the motion stays within the frosted-bubble aesthetic (a small
// outBack bloom + a muted gold sparkle carry the 二次元 accent).
//
// The HTML string rides the bubble IPC opaque (see chat-store -> app.tsx ->
// bubble-overlay -> Bubble), so it must be a self-contained string. Animation
// binding is by convention: `playBubbleAnime(root)` queries these fixed
// classes and drives them with anime.js, so the producer (here) and the
// consumer (Bubble) stay in sync without serialising script.

import { animate, stagger } from 'animejs';
import { prefersReducedMotion } from '@renderer/ui/animations';

/** Escape a tool name for safe interpolation into the anime HTML string. */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
  );
}

// 12-tick radial spinner = the iconic macOS wait indicator. Each tick is
// phased by `--i` (CSS rotates it to its angle); anime.js staggers the
// opacity pulse so a brightness wave sweeps the ring.
const SPIN_TICKS = 12;
const SPIN_DURATION = 960; // == SPIN_TICKS * stagger(80) -> one clean sweep per cycle

/** Build the animated HTML for a tool-status bubble.
 *  `name` is the tool name (escaped); `status` picks the running/done scene. */
export function toolBubbleAnime(name: string, status: 'running' | 'done'): string {
  const safe = escapeHtml(name);
  const ticks = Array.from({ length: SPIN_TICKS }, (_, i) => `<i style="--i:${i}"></i>`).join('');
  if (status === 'running') {
    return `<span class="ta-name">${safe}</span>` + `<span class="ta-spin" aria-label="执行中">${ticks}</span>`;
  }
  return (
    `<span class="ta-name">${safe}</span>` +
    `<span class="ta-done" aria-label="完成">` +
    `<svg class="ta-done-svg" viewBox="0 0 24 24">` +
    `<circle class="ta-ring" cx="12" cy="12" r="10" pathLength="1"></circle>` +
    `<path class="ta-check" d="M7 12.6l3.1 3.1 6.9-6.9" pathLength="1"></path>` +
    `</svg>` +
    `<span class="ta-sparkle" aria-hidden="true">✦</span>` +
    `</span>`
  );
}

/** Bind anime.js to the conventional `.ta-*` classes inside a bubble's anime
 *  root. Returns a cleanup that pauses every started animation (call on
 *  React unmount / anime-content change). No-ops (and reveals static end
 *  states) under `prefers-reduced-motion`. */
export function playBubbleAnime(root: HTMLElement): () => void {
  if (prefersReducedMotion()) {
    root.querySelectorAll<HTMLElement>('.ta-spin i').forEach((i) => {
      i.style.opacity = '0.5';
    });
    root.querySelectorAll<HTMLElement>('.ta-ring, .ta-check').forEach((e) => {
      e.style.strokeDashoffset = '0';
    });
    const sparkle = root.querySelector<HTMLElement>('.ta-sparkle');
    if (sparkle) {
      sparkle.style.opacity = '0.7';
      sparkle.style.transform = 'none';
    }
    const nm = root.querySelector<HTMLElement>('.ta-name');
    if (nm) nm.style.opacity = '1';
    return () => {};
  }

  const anims: ReturnType<typeof animate>[] = [];

  const name = root.querySelector<HTMLElement>('.ta-name');
  if (name) {
    anims.push(animate(name, { opacity: [0, 1], translateX: [-4, 0], duration: 260, easing: 'outQuad' }));
  }

  const ticks = root.querySelectorAll<HTMLElement>('.ta-spin i');
  if (ticks.length) {
    anims.push(
      animate(ticks, {
        opacity: [0.25, 1, 0.25],
        duration: SPIN_DURATION,
        delay: stagger(80),
        loop: true,
        easing: 'outQuad',
      })
    );
  }

  const doneSvg = root.querySelector<HTMLElement>('.ta-done-svg');
  const ring = root.querySelector<HTMLElement>('.ta-ring');
  const check = root.querySelector<HTMLElement>('.ta-check');
  const sparkle = root.querySelector<HTMLElement>('.ta-sparkle');
  if (doneSvg) {
    anims.push(animate(doneSvg, { scale: [0.8, 1.05, 1], duration: 380, easing: 'outBack' }));
  }
  if (ring) {
    anims.push(animate(ring, { strokeDashoffset: [1, 0], duration: 360, easing: 'outQuad' }));
  }
  if (check) {
    anims.push(animate(check, { strokeDashoffset: [1, 0], duration: 300, delay: 160, easing: 'outQuad' }));
  }
  if (sparkle) {
    anims.push(
      animate(sparkle, {
        scale: [0, 1.15, 0.9],
        rotate: [-20, 8, 0],
        opacity: [0, 1, 0.7],
        duration: 600,
        delay: 220,
        easing: 'outQuad',
      })
    );
  }

  return () => {
    for (const a of anims) a.pause();
  };
}
