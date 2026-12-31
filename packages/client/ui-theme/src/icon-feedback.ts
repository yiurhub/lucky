/** Global click feedback for icons inside interactive controls.
 *
 *  One delegated pointerdown listener per document restarts the CSS pop
 *  animation (transform only) on the pressed control's icon. Mounted by
 *  `applyDshTheme()`, so every lucky window and entry gets the same motion
 *  without per-component wiring; reduced motion is handled in `system.css`. */

const CLICKABLE = 'button, [role="button"], a[href], summary, label[for], [data-clickable]'
const POP_CLASS = 'icon-click-pop'

let installed = false

/** Install the delegated listener once per document (idempotent). */
export function installIconFeedback(): void {
  if (typeof document === 'undefined' || installed) return
  installed = true
  document.addEventListener('pointerdown', (event) => {
    const target = event.target
    if (!(target instanceof Element) || target.closest('[inert]') !== null) return
    const host = target.closest(CLICKABLE)
    const icon = host !== null
      ? host.querySelector<SVGElement>('svg')
      : target.closest<SVGElement>('svg[data-icon]')
    if (icon === null || icon.closest('[data-dsh-icon-sprite]') !== null) return
    icon.classList.remove(POP_CLASS)
    // Force a reflow so a rapid second click restarts the animation.
    void icon.getBoundingClientRect()
    icon.classList.add(POP_CLASS)
  }, { passive: true })
  document.addEventListener('animationend', (event) => {
    const target = event.target
    if (target instanceof SVGElement && target.classList.contains(POP_CLASS)) {
      target.classList.remove(POP_CLASS)
    }
  }, true)
}
