// Animation for the tool-status bubble markup (built in tool-bubble-html.ts):
// the running phase spins a macOS-style 12-tick spinner and the done phase
// draws a ring + checkmark with an outBack bloom and a gold sparkle.
//
// The HTML string rides the bubble IPC opaque (see chat-store -> app.tsx ->
// bubble-overlay -> Bubble), so it must be a self-contained string. Animation
// binding is by convention: `playBubbleAnime(root)` queries these fixed
// classes and drives them with anime.js, so the producer (here) and the
// consumer (Bubble) stay in sync without serialising script.

import { animate } from 'animejs'
import { prefersReducedMotion } from './animations'

/** Bind anime.js to the conventional `.ta-*` classes inside a bubble's anime
 *  root. Returns a cleanup that pauses every started animation (call on
 *  React unmount / anime-content change). No-ops (and reveals static end
 *  states) under `prefers-reduced-motion`. */
export function playBubbleAnime(root: HTMLElement): () => void {
  if (prefersReducedMotion()) {
    root.querySelectorAll<HTMLElement>('.ta-spin i').forEach((i) => {
      i.style.opacity = '0.5'
    })
    root.querySelectorAll<HTMLElement>('.ta-ring, .ta-check').forEach((e) => {
      e.style.strokeDashoffset = '0'
    })
    const sparkle = root.querySelector<HTMLElement>('.ta-sparkle')
    if (sparkle) {
      sparkle.style.opacity = '0.7'
      sparkle.style.transform = 'none'
    }
    const nm = root.querySelector<HTMLElement>('.ta-name')
    if (nm) nm.style.opacity = '1'
    return () => {}
  }

  const anims: ReturnType<typeof animate>[] = []

  const name = root.querySelector<HTMLElement>('.ta-name')
  if (name) {
    anims.push(animate(name, { opacity: [0, 1], translateX: [-4, 0], duration: 260, easing: 'outQuad' }))
  }

  const ticks = root.querySelectorAll<HTMLElement>('.ta-spin i')
  if (ticks.length) {
    for (const tick of ticks) tick.style.animationPlayState = 'running'
  }

  const doneSvg = root.querySelector<HTMLElement>('.ta-done-svg')
  const ring = root.querySelector<HTMLElement>('.ta-ring')
  const check = root.querySelector<HTMLElement>('.ta-check')
  const sparkle = root.querySelector<HTMLElement>('.ta-sparkle')
  if (doneSvg) {
    anims.push(animate(doneSvg, { scale: [0.8, 1.05, 1], duration: 380, easing: 'outBack' }))
  }
  if (ring) {
    anims.push(animate(ring, { strokeDashoffset: [1, 0], duration: 360, easing: 'outQuad' }))
  }
  if (check) {
    anims.push(animate(check, { strokeDashoffset: [1, 0], duration: 300, delay: 160, easing: 'outQuad' }))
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
      }),
    )
  }

  return () => {
    for (const a of anims) a.pause()
    for (const tick of ticks) tick.style.animationPlayState = 'paused'
  }
}
