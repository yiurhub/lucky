import { memo, useEffect, useRef, useState } from 'react'
import { live2dModelUrl } from '@lucky/client-runtime/apis/live2d.js'
import { createStage, setActiveStage } from '@lucky/live2d-stage/stage.js'
import type { StageController } from '@lucky/live2d-stage/stage.js'
export type { StageController } from '@lucky/live2d-stage/stage.js'
import { ttsQueue } from '@lucky/client-runtime/tts/queue.js'
import { prefersReducedMotion } from '@lucky/client-runtime/utils/animations/index.js'
import type { Live2DConfig, Persona } from '@lucky/contracts/types.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import createLog from '@lucky/client-runtime/logging.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const log = createLog('stage')

interface Props {
  personaId: string | null
  /** The persona whose `live2d_config` should drive this stage. */
  persona: Persona | null
  onReady?: (ctrl: StageController) => void
  /** Called whenever the model's center on screen changes (initial fit, resize). */
  onAnchor?: (anchor: { x: number; y: number }) => void
}

// Built-in fallback when the persona has no `live2d_config` (e.g. a
// third-party persona.json written by hand).
const FALLBACK_LIVE2D: Required<Live2DConfig> = {
  expressions: {},
  idleMotionGroups: [],
  clickActions: {},
  idleTriggerMs: 12_000,
  lipSyncParam: '',
}

/** Coerce a (possibly stale / partial) live2d_config into a full one. Handles
 *  an on-disk persona.json seeded before `clickActions` existed (missing
 *  field) so the click handler doesn't crash on `undefined`. */
function normalizeLive2DConfig(c: Partial<Live2DConfig> | undefined): Required<Live2DConfig> {
  return {
    expressions: c?.expressions ?? {},
    idleMotionGroups: c?.idleMotionGroups ?? [],
    clickActions: c?.clickActions ?? {},
    idleTriggerMs: c?.idleTriggerMs ?? FALLBACK_LIVE2D.idleTriggerMs,
    lipSyncParam: c?.lipSyncParam ?? FALLBACK_LIVE2D.lipSyncParam,
  }
}

/** Upper bound on the post-load anchor poll (~5s at 60fps); a model whose mesh
 *  never produces bounds must not leave the rAF poll spinning forever. */
const ANCHOR_POLL_MAX_FRAMES = 300

/** Flatten the registry shape (flat array OR map of categories) to a flat
 *  list of names. The categories are a prompt-side concern; the runtime
 *  only cares about which names exist. */
function flattenExpressions(e: Live2DConfig['expressions']): string[] {
  return Array.isArray(e) ? e : Object.values(e).flat()
}

/** Build the subset the StageController needs from a full Live2DConfig.
 *  `expressionNames` is the flat registry the runtime registers. */
function stageConfigFrom(c: Required<Live2DConfig>): {
  lipSyncParam: string
  idleMotionGroups: string[]
  expressionNames: string[]
} {
  return {
    lipSyncParam: c.lipSyncParam,
    idleMotionGroups: c.idleMotionGroups,
    expressionNames: flattenExpressions(c.expressions),
  }
}

// Memoized: the pet's slot consumer passes a persona object and stable
// callbacks, so unrelated window state changes must not re-render the stage
// host (its render runs config normalization and layout reads).
export const Stage = memo(function Stage({ personaId, persona, onReady, onAnchor }: Props): React.JSX.Element {
  const t = useT(NS)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const ctrlRef = useRef<StageController | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [, setStatus] = useState<string>('init')
  const loadedIdRef = useRef<string | null>(null)
  const loadSeqRef = useRef(0)
  const loadChainRef = useRef<Promise<void>>(Promise.resolve())
  const personaConfigRef = useRef<Required<Live2DConfig>>(FALLBACK_LIVE2D)
  // The persona's stored model id, not the persona id: a character may bind
  // any directory under ~/.lucky/live2d/.
  const modelId = persona?.live2d_model || personaId

  // DRAG_THRESHOLD_PX: only count as a "drag" once the cursor has moved at
  // least this many pixels between mousedown and mouseup. Anything smaller
  // is treated as a click so taps on the model fire reactions instead of
  // nudging the window by 1-2 pixels.
  const DRAG_THRESHOLD_PX = 5
  const dragRef = useRef<{
    active: boolean
    lastX: number
    lastY: number
    startX: number
    startY: number
    moved: boolean
  }>({
    active: false,
    lastX: 0,
    lastY: 0,
    startX: 0,
    startY: 0,
    moved: false,
  })

  const idleTimerRef = useRef<number | null>(null)
  // Latest persona reference for the idle-timer callback (avoid stale closure).
  const idlePersonaRef = useRef<typeof persona>(persona)
  idlePersonaRef.current = persona
  // The shell parks the pet off-screen while hidden, so Chromium never
  // backgrounds the page; visibility arrives as a shell signal instead.
  const pausedRef = useRef(false)
  const pendingAnchorRef = useRef<(() => void) | null>(null)

  // Mount: create the stage + bind mouse interactions
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let alive = true
    /** Opaque read — the cleanup closure flips the flag outside this flow. */
    const isAlive = (): boolean => alive
    let ctrl: StageController | null = null
    const applyPaused = (): void => {
      ctrl?.setPaused(pausedRef.current)
      if (!pausedRef.current) pendingAnchorRef.current?.()
    }
    const offVisibility = onShellEvent('pet:visibility', (visible) => {
      pausedRef.current = visible !== true
      applyPaused()
    })
    if (shell !== null) {
      void shell.window.isPetVisible()
        .then((visible) => {
          if (!isAlive()) return
          pausedRef.current = !visible
          applyPaused()
        })
        .catch(() => { /* keep rendering when the shell cannot answer */ })
    }
    // The model route is a backend round-trip; start it alongside the Cubism
    // core/PIXI boot instead of only after the stage exists.
    const earlyModel = modelId === null ? null : live2dModelUrl(modelId).catch(() => null)

    void (async () => {
      try {
        log.info(
          { personaId, width: containerRef.current?.clientWidth, height: containerRef.current?.clientHeight },
          'creating stage',
        )
        setStatus('creating stage')
        ctrl = await createStage(container)
        log.info('stage created')
        if (!isAlive()) {
          log.info('unmounted during createStage, destroying ctrl')
          ctrl.destroy()
          return
        }
        ctrlRef.current = ctrl
        applyPaused()
        // Make the controller available to the renderer-side tools
        // (live2d_expression / play_motion) which read it via the module
        // singleton in @renderer/live2d/stage. Detached on unmount below.
        setActiveStage(ctrl)
        canvasRef.current = container.querySelector('canvas')
        // Push the initial persona config into the stage.
        ctrl.setLive2DConfig(stageConfigFrom(personaConfigRef.current))
        onReady?.(ctrl)
        if (modelId) {
          await tryLoad(modelId, ctrl, earlyModel)
        }
      } catch (e) {
        log.error({ err: e }, 'error')
        if (isAlive()) {
          setError(localizedError(e))
          setStatus(`stage error: ${localizedError(e)}`)
        }
      }
    })()

    function onMouseDown(e: MouseEvent): void {
      if (e.button !== 0) return
      const target = e.target as HTMLElement
      // Interactive chrome owns its own pointer gestures. The input pill is
      // matched by its <form> rather than a class: its class comes from a CSS
      // module, so a literal name here silently stops matching after a rename
      // and dragging inside the field starts moving the window.
      if (target.closest('form, .menu, .toast, .action-panel, .action-icon')) {
        return
      }
      dragRef.current = {
        active: true,
        lastX: e.screenX,
        lastY: e.screenY,
        startX: e.screenX,
        startY: e.screenY,
        moved: false,
      }
    }
    function onMouseMove(e: MouseEvent): void {
      if (!dragRef.current.active) return
      const d = dragRef.current
      // Until we cross the threshold, don't actually move the window — 1-2px
      // jitter on every click was triggering moveBy, which made the model
      // "flash" / window jump on every tap.
      if (!d.moved) {
        const totalDx = e.screenX - d.startX
        const totalDy = e.screenY - d.startY
        if (Math.abs(totalDx) < DRAG_THRESHOLD_PX && Math.abs(totalDy) < DRAG_THRESHOLD_PX) {
          d.lastX = e.screenX
          d.lastY = e.screenY
          return
        }
        d.moved = true
      }
      const dx = e.screenX - d.lastX
      const dy = e.screenY - d.lastY
      d.lastX = e.screenX
      d.lastY = e.screenY
      if (dx === 0 && dy === 0) return
      void shell?.window.moveBy(dx, dy)
    }
    function onMouseUp(): void {
      dragRef.current.active = false
      dragRef.current.moved = false
      // Reset the main-process drag target so the next drag re-seeds from
      // the real position (no stale accumulated target).
      void shell?.window.dragEnd()
    }
    // When the pointer leaves the window, lerp the gaze back to
    // neutral. centerFocus() drives the runtime's focus controller
    // to (0, 0) without the `instant` flag, so the spring physics
    // smoothly settles. Other params (mouth, expressions, etc.) keep
    // whatever state the rest of the renderer put them in.
    function onWindowLeave(): void {
      ctrlRef.current?.centerFocus()
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    document.addEventListener('mouseleave', onWindowLeave)
    window.addEventListener('blur', onWindowLeave)

    function scheduleIdleAction(): void {
      if (idleTimerRef.current !== null) clearTimeout(idleTimerRef.current)
      const p = idlePersonaRef.current
      const cfg = normalizeLive2DConfig(p?.live2d_config)
      const triggerMs = cfg.idleTriggerMs > 0 ? cfg.idleTriggerMs : FALLBACK_LIVE2D.idleTriggerMs
      idleTimerRef.current = window.setTimeout(() => {
        const ctrl = ctrlRef.current
        const m = ctrl?.getCurrentModel()
        // Auto-triggered idle motion is decorative, so a reduced-motion
        // user keeps a still pet. User-driven reactions, hotkeys and
        // lip-sync are direct responses and stay unaffected.
        if (!pausedRef.current && ctrl && m && ctrl.isIdleEnabled() && !prefersReducedMotion()) {
          // Only play what the persona explicitly configures (motionGroups).
          // No fallback to outfit/expression pools — those are user-triggered
          // and randomizing them was an unsolicited behaviour.
          if (cfg.idleMotionGroups.length > 0) {
            const g = cfg.idleMotionGroups[Math.floor(Math.random() * cfg.idleMotionGroups.length)]
            try {
              void m.motion(g)
            } catch {
              // group not in model — silent skip
            }
          }
        }
        scheduleIdleAction()
      }, triggerMs)
    }
    scheduleIdleAction()

    return () => {
      alive = false
      pendingAnchorRef.current = null
      offVisibility()
      ctrl?.destroy()
      ctrlRef.current = null
      // Detach the controller from the tools' module-level reference.
      setActiveStage(null)
      // Detach the TTS lip-sync handle so a late-arriving segment doesn't
      // drive a destroyed ctrl's setMouthOpen.
      ttsQueue.setLipSync(null)
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('mouseleave', onWindowLeave)
      window.removeEventListener('blur', onWindowLeave)
      if (idleTimerRef.current !== null) clearTimeout(idleTimerRef.current)
    }
  }, [])

  // When persona changes, push the new live2d_config into the stage and
  // reload. We depend on `personaId` (stable string) only — depending on
  // the `persona` object reference would re-fire this effect on EVERY
  // persona-store update (e.g. set-list / set-models / set-current create
  // new object references even when nothing changed), which can cause the
  // stage to thrash and the model to flicker / disappear.
  const configKey = JSON.stringify(normalizeLive2DConfig(persona?.live2d_config))
  useEffect(() => {
    const cfg = normalizeLive2DConfig(persona?.live2d_config)
    personaConfigRef.current = cfg
    const ctrl = ctrlRef.current
    if (ctrl) ctrl.setLive2DConfig(stageConfigFrom(cfg))
    if (modelId && modelId !== loadedIdRef.current) {
      void tryLoad(modelId, ctrl)
    }
  }, [personaId, modelId, configKey])

  function tryLoad(
    id: string,
    ctrl: StageController | null,
    preloaded: Promise<string | null> | null = null,
  ): Promise<void> {
    if (!ctrl) return Promise.resolve()
    const seq = ++loadSeqRef.current
    // Switching models clears the current character at once — the stage shows
    // the loader instead of leaving the previous model rendering underneath.
    if (loadedIdRef.current !== null) {
      ctrl.unloadModel()
      loadedIdRef.current = null
    }
    setLoading(true)
    setError(null)
    setStatus(`loading model for ${id}`)
    const stale = (): boolean => seq !== loadSeqRef.current || ctrlRef.current !== ctrl
    const run = async (): Promise<void> => {
      if (stale()) return
      try {
        const modelUrl = await (preloaded ?? live2dModelUrl(id))
        // The component may have unmounted (or a newer load superseded this
        // one) while we were awaiting the modelUrl; bail before touching
        // stage state so a stale model never paints over the incoming one.
        if (stale()) {
          log.debug('tryLoad: stale load during url resolve, aborting')
          return
        }
        setStatus(`url = ${modelUrl ?? 'null'}`)
        if (!modelUrl) {
          ctrl.unloadModel()
          setError(t('error.modelNotFound', { id }))
          loadedIdRef.current = null
          setStatus('no model url')
          return
        }
        await ctrl.loadModel(modelUrl)
        if (stale()) {
          log.debug('tryLoad: stale load after loadModel, aborting')
          return
        }
        loadedIdRef.current = id
        setStatus('loaded')
        // Report the model's REAL head position so bubbles anchor above the
        // head. Earlier this used the canvas center, which parked bubbles in
        // the middle of the window — wrong, because the canvas fills the
        // whole window while the model sits inside it. fitModel runs on the
        // next ticker frame after load, so poll until the model has non-zero
        // bounds, then report its horizontal center + a point near the crown.
        // Cap at 300 frames (~5s @ 60fps) instead of the old 30 — large
        // models on slow disks can take seconds before PIXI computes their
        // mesh bounds. Poll until the bounds exist: giving up drops the anchor
        // and the overlay parks the stack at the screen center.
        let anchorFrames = 0
        const reportAnchor = (): void => {
          // Abort if a newer load started (persona switch) — don't paint a
          // stale anchor over the incoming model.
          if (stale()) return
          // While parked the ticker is stopped; hold the poll until the shell
          // reports the pet visible again so a hidden pet runs no rAF loop.
          if (pausedRef.current) {
            pendingAnchorRef.current = reportAnchor
            return
          }
          pendingAnchorRef.current = null
          anchorFrames += 1
          const m = ctrl.getCurrentModel()
          const canvas = canvasRef.current
          if (!m || !canvas) {
            if (anchorFrames < ANCHOR_POLL_MAX_FRAMES) requestAnimationFrame(reportAnchor)
            return
          }
          let b: { x: number; y: number; width: number; height: number }
          try {
            b = m.getBounds()
          } catch {
            b = { x: 0, y: 0, width: 0, height: 0 }
          }
          if (b.width > 0 && b.height > 0) {
            const r = canvas.getBoundingClientRect()
            onAnchor?.({ x: r.left + b.x + b.width / 2, y: r.top + b.y + b.height * 0.06 })
            return
          }
          if (anchorFrames < ANCHOR_POLL_MAX_FRAMES) requestAnimationFrame(reportAnchor)
        }
        requestAnimationFrame(reportAnchor)
      } catch (e) {
        if (stale()) return
        const msg = localizedError(e)
        setError(msg)
        setStatus(`load error: ${msg}`)
        loadedIdRef.current = null
      } finally {
        if (seq === loadSeqRef.current) setLoading(false)
      }
    }
    // Serialize loads: a rapid persona switch queues behind the in-flight
    // load and only the newest request actually swaps the model.
    loadChainRef.current = loadChainRef.current.then(run, run)
    return loadChainRef.current
  }

  // Click → resolve the Cubism PART ancestor chain under the cursor (the
  // renderer picks the topmost drawable hit, then walks parent → grandparent
  // → … → root) → walk the chain leaf-first and play the FIRST configured
  // clickActions[partId] we find. Most-specific wins (a leaf eye mapping
  // beats a broader "head" mapping for the same click). If nothing in the
  // chain is configured, OR the click missed the model entirely, do
  // nothing — random playback was the source of the "why random??"
  // complaint. Idle / on-demand variety still comes from the idle timer +
  // action-panel submenus.
  function onCanvasClick(e: React.MouseEvent<HTMLDivElement>): void {
    if (dragRef.current.moved) return
    // Hard guard: a click handler must NEVER throw, otherwise the next
    // click after a thrown one can be lost (React's synthetic event
    // bookkeeping) and the model "stops responding". Wrap the whole
    // pipeline so any failure logs and exits cleanly.
    try {
      const ctrl = ctrlRef.current
      if (!ctrl) return
      const cfg = personaConfigRef.current
      const canvas = canvasRef.current
      if (!canvas) return
      const r = canvas.getBoundingClientRect()
      const chain = ctrl.hitTestPart(e.clientX - r.left, e.clientY - r.top)
      if (chain.length === 0) return
      // First ancestor with a configured action wins — leaf-most specificity.
      for (const partId of chain) {
        if (!Object.hasOwn(cfg.clickActions, partId)) continue
        const action = cfg.clickActions[partId]
        let acted = false
        if (action.expressions && action.expressions.length > 0) {
          for (const name of action.expressions) {
            try {
              ctrl.setExpression(name, { mode: 'stack' })
            } catch (err) {
              log.warn({ err }, 'setExpression threw')
            }
          }
          acted = true
        }
        if (action.params && action.params.length > 0 && action.value != null) {
          try {
            ctrl.blipParams(action.params, action.value, action.durationMs ?? 0)
          } catch (err) {
            log.warn({ err }, 'blipParams threw')
          }
          acted = true
        }
        if (acted) return
      }
    } catch (err) {
      log.error({ err }, 'onCanvasClick unhandled error')
    }
  }

  return (
    <div className="stage">
      <div ref={containerRef} className="stage-canvas" onClick={onCanvasClick} />
      {error && (
        <div className="stage-placeholder">
          <div style={{ fontWeight: 500 }}>{t('error.loadFailed')}</div>
          <div style={{ maxWidth: 260, whiteSpace: 'pre-wrap' }}>{error}</div>
        </div>
      )}
      {loading && !error && (
        <div className="stage-placeholder">
          {/* ✶ glyph with breath animation — claude-code's spinner
              replacement. No system spinner / rotating ring. */}
          <div className="compaction-progress-glyph">✶</div>
          <div>{t('loading')}</div>
        </div>
      )}
    </div>
  )
})
