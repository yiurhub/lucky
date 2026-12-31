/** Global click feedback for icons inside interactive controls.
 *
 *  One delegated pointerdown listener per document plays a short spring pop
 *  (Web Animations API when available, CSS-class fallback) on the pressed
 *  control's icon. Mounted by `applyDshTheme()`, so every lucky window and
 *  entry gets the same motion without per-component wiring; reduced motion
 *  disables it. Transform-only, so it never shifts layout. */

const CLICKABLE = 'button, [role="button"], [role="menuitem"], [role="tab"], [role="option"], [role="switch"], a[href], summary, label[for], [data-clickable]'
const POP_CLASS = 'icon-click-pop'
const POP_DURATION_MS = 320
const POP_EASING = 'cubic-bezier(0.34, 1.56, 0.64, 1)'

const POP_KEYFRAMES: Keyframe[] = [
  { transform: 'scale(1)', offset: 0 },
  { transform: 'scale(0.82)', offset: 0.32 },
  { transform: 'scale(1.14)', offset: 0.68 },
  { transform: 'scale(1)', offset: 1 },
]

let installed = false

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Install the delegated listener once per document (idempotent). */
export function installIconFeedback(): void {
  if (typeof document === 'undefined' || installed) return
  installed = true
  const running = new WeakMap<Element, Animation>()
  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element) || target.closest('[inert]') !== null) return
    const host = target.closest(CLICKABLE)
    if (host instanceof HTMLButtonElement && host.disabled) return
    if (host?.getAttribute('aria-disabled') === 'true') return
    const direct = target.closest('svg[data-icon], img[data-icon]')
    const icon = direct ?? host?.querySelector('svg, img[data-icon], .ui-btn.icon-only img') ?? null
    if (icon === null || !(icon instanceof SVGElement || icon instanceof HTMLImageElement)) return
    if (icon.closest('[data-dsh-icon-sprite]') !== null) return
    if (prefersReducedMotion()) return
    const previous = running.get(icon)
    if (previous !== undefined) previous.cancel()
    if (typeof icon.animate === 'function') {
      const animation = icon.animate(POP_KEYFRAMES, { duration: POP_DURATION_MS, easing: POP_EASING }) as Animation | undefined
      if (animation !== undefined && typeof animation.addEventListener === 'function') {
        running.set(icon, animation)
        animation.addEventListener('finish', () => {
          if (running.get(icon) === animation) running.delete(icon)
        }, { once: true })
      }
      return
    }
    icon.classList.remove(POP_CLASS)
    // Force a reflow so a rapid second click restarts the fallback animation.
    void icon.getBoundingClientRect()
    icon.classList.add(POP_CLASS)
  }, { passive: true })
  document.addEventListener('animationend', (event) => {
    const target = event.target
    if (target instanceof Element && target.classList.contains(POP_CLASS)) {
      target.classList.remove(POP_CLASS)
    }
  }, true)
}
