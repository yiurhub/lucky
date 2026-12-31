import React, { useEffect, useRef, useState } from 'react'
import { animate } from 'animejs'
import { Icon } from '@lucky/ui-primitives'
import { animateIn, animateOut, prefersReducedMotion } from '@lucky/client-runtime/utils/animations/index.js'
import type { ToastMsg } from '@lucky/client-runtime/core/types.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

interface Props {
  toast: ToastMsg
  /** True once the toast has been told to leave — triggers the exit anim. */
  fading: boolean
  /** Begin the leave animation (retry click, manual dismiss). The store
   *  keeps the node mounted while the animation plays out. */
  onFadeOut: (id: string) => void
  /** Final unmount — fired by animateOut's onDone (or instantly under
   *  reduced-motion, where the helper calls onDone immediately). */
  onRemove: (id: string) => void
}

/** One error/notice toast. Hard-bounded by CSS — a line clamp caps height
 *  and overflow-wrap keeps long / unbreakable tokens inside the width — so
 *  a verbose error never overflows the small pet window. Enter and exit
 *  route through the shared anime.js helpers, so prefers-reduced-motion
 *  snaps instantly and the motion vocabulary stays uniform across chrome. */
export function ToastItem({ toast, fading, onFadeOut, onRemove }: Props): React.JSX.Element {
  const t = useT(NS)
  const ref = useRef<HTMLDivElement | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  const onRemoveRef = useRef(onRemove)
  onRemoveRef.current = onRemove
  const fadeStartedRef = useRef(false)
  const [allowMotion] = useState(() => !prefersReducedMotion())
  const [expanded, setExpanded] = useState(false)
  const isCompactionProgress = toast.kind === 'compaction-progress'
  const isCompactionDone = toast.kind === 'compaction-done'

  // Slide + fade in from the top edge, once on mount.
  useEffect(() => {
    animateIn(ref.current, { fromY: -10, durationMs: 220 })
  }, [])

  // Animate compaction progress bar fill (animejs, CC ProgressBar parity).
  // Ramps from 0% to 95% over ~8s, mirroring the backend's setInterval
  // tick in compactContext (nodes.ts). The bar uses animejs `animate()`
  // from `@renderer/utils/animations` — same helpers the rest of
  // the chrome uses.
  useEffect(() => {
    if (!isCompactionProgress || !barRef.current) return
    if (prefersReducedMotion()) {
      barRef.current.style.width = '95%'
      return
    }
    const anim = animate(barRef.current, {
      width: ['0%', '95%'],
      duration: 8000,
      easing: 'outQuad',
    })
    return () => {
      anim.pause()
    }
  }, [isCompactionProgress])

  // Exit: play the out-animation, then drop.
  useEffect(() => {
    if (!fading || fadeStartedRef.current) return
    fadeStartedRef.current = true
    animateOut(ref.current, { fromY: 10, durationMs: 180, onDone: () => { onRemoveRef.current(toast.id) } })
  }, [fading, toast.id])

  // Compaction / success variant CSS classes — drive the distinct card styles
  const cls =
    isCompactionProgress || isCompactionDone
      ? 'toast toast--compaction'
      : toast.kind === 'success'
        ? 'toast toast--success'
        : 'toast'

  return (
    <div
      ref={ref}
      className={cls}
      role={toast.onRetry ? 'alert' : 'status'}
      style={allowMotion ? { opacity: 0 } : undefined}
    >
      <div className="toast-main">
        <Icon className="toast-icon" name={toast.kind === 'success' ? 'check' : 'alert-triangle'} size={15} />
        <span className="toast-text" title={toast.text}>
          {toast.text}
        </span>
        {isCompactionDone && toast.summary && toast.summary.length > 200 && (
          <button
            type="button"
            className="toast-expand"
            onClick={() => { setExpanded(v => !v) }}
            aria-label={expanded ? t('toast.collapse') : t('toast.expand')}
            aria-expanded={expanded}
          >
            {expanded ? '—' : '…'}
          </button>
        )}
      </div>
      {/* Compaction progress: animated shimmer bar (CC ProgressBar parity) */}
      {isCompactionProgress && (
        <div
          className="toast-progress toast-progress--compaction"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div ref={barRef} className="toast-progress-fill toast-progress-fill--compaction" />
          <div className="toast-progress-shimmer" />
        </div>
      )}
      {/* Generic progress bar (voice download) */}
      {toast.progress !== undefined && !isCompactionProgress && (
        <div
          className="toast-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(toast.progress * 100)}
        >
          <div className="toast-progress-fill" style={{ width: `${Math.round(toast.progress * 100)}%` }} />
        </div>
      )}
      {/* Compaction done: full summary in expandable area */}
      {isCompactionDone && toast.summary && (
        <div
          className="toast-compaction-summary"
          style={!expanded ? ({ maxHeight: '3.6em', overflow: 'hidden' }) : undefined}
        >
          {toast.summary}
        </div>
      )}
      {toast.onRetry ? (
        <button
          type="button"
          className="toast-retry"
          onClick={(e) => {
            e.stopPropagation()
            toast.onRetry?.()
            onFadeOut(toast.id)
          }}
        >
          {t('toast.retry')}
        </button>
      ) : null}
    </div>
  )
}
