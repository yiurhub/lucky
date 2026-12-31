// PIXI Application + Live2D model hosting. Exports StageController used by
// the React component.

// The Cubism 4 Core is injected on demand by ensureCubismCore() below —
// NOT a global <script> in index.html — so non-pet windows never reach this
// module and pay nothing for the 200 KB core on boot. Models are Cubism 4
// only, so the SDK's Cubism 4 entry is the one loaded (no Cubism 2 runtime).

import { onShellEvent } from '@lucky/client-runtime/host.js'
import { MODEL_FIT_SCALE } from '@lucky/client-runtime/core/config.js'
import { attachStage } from '@lucky/live2d/tools.js'
import type { Application as PixiApplication } from '@pixi/app'
import type { Live2DModel, ExpressionManager, MotionManager } from 'pixi-live2d-display/cubism4'
import type { Point } from 'pixi.js'
import type { RuntimeModel, StageController } from '@lucky/live2d/stage-types.js'
import createLog from '@lucky/client-runtime/logging.js'
import {
  resolveExpressionDefinitions,
  resolveMotionTarget,
  type ConfiguredExpression,
  type RuntimeExpressionDef,
} from './resolvers.js'
export type { StageController } from '@lucky/live2d/stage-types.js'

const log = createLog('stage')

// Subset of EventEmitter surface we actually call on an ExpressionManager
// (runtime types it as EventEmitter, but the d.ts only exposes a narrow
// `definitions` field; the on/off surface is inherited from utils.EventEmitter
// which isn't re-exported with a usable type).
interface EmitterLike {
  on?(event: string, cb: (...args: never[]) => void): unknown
}

let cubismReady: Promise<void> | null = null

/** Ensure the Cubism 4 Core is loaded. The core ships as a UMD <script>
 *  that assigns `window.Live2DCubismCore`; we inject it lazily here so the
 *  200 KB core is paid only by the pet window (the only one that imports
 *  this module), instead of every window via a global index.html script.
 *  Idempotent — concurrent callers share the one injection promise. */

/** Start the core + PIXI/SDK downloads before the React stage mounts. The SDK
 *  entry waits for the core (it checks `window.Live2DCubismCore` at module
 *  evaluation), but PIXI and the unsafe-eval shim overlap the persona fetch. */
export function preloadStageRuntime(): void {
  void import('@pixi/unsafe-eval')
    .catch((e: unknown) => { log.warn(`stage runtime preload failed: ${String(e)}`) })
  void ensureCubismCore()
    .then(() => import('pixi-live2d-display/cubism4'))
    .catch((e: unknown) => { log.warn(`cubism4 preload failed: ${String(e)}`) })
}

interface CubismCoreModel {
  drawables?: Record<string, unknown>
  renderOrders?: unknown
}
interface CubismCore {
  Model?: {
    fromMoc?: (moc: unknown) => CubismCoreModel | null
    __luckyCompat?: boolean
  }
}

/** Core 6 moved drawable render orders from `drawables.renderOrders` to
 *  `model.renderOrders`; pixi-live2d-display's Cubism 4 framework still reads
 *  the old field each frame, so alias it onto the model's live array. */
function patchCubismCoreCompat(core: CubismCore | undefined): void {
  const Model = core?.Model
  if (!Model?.fromMoc || Model.__luckyCompat) return
  const fromMoc = Model.fromMoc
  Model.fromMoc = (moc) => {
    const model = fromMoc(moc)
    const drawables = model?.drawables
    if (drawables && !('renderOrders' in drawables)) {
      Object.defineProperty(drawables, 'renderOrders', { get: () => model.renderOrders })
    }
    return model
  }
  Model.__luckyCompat = true
}

async function ensureCubismCore(): Promise<void> {
  if (cubismReady) return cubismReady
  cubismReady = (async () => {
    const g = globalThis as unknown as { Live2DCubismCore?: CubismCore }
    if (!g.Live2DCubismCore) {
      await new Promise<void>((resolve, reject) => {
        const s = document.createElement('script')
        s.src = 'live2dcubismcore.min.js'
        s.onload = () => { resolve() }
        s.onerror = () => { reject(new Error(`failed to load Cubism 4 Core: ${s.src}`)) }
        document.head.appendChild(s)
      })
    }
    patchCubismCoreCompat(g.Live2DCubismCore)
  })()
  return cubismReady
}

// Module-level slot for the renderer's currently-live StageController. The
// stage component sets this on mount (and null on unmount). The rest of the
// renderer reads it through `activeStage` instead of threading the controller
// through every callsite; the Live2D tool bodies get the same controller
// through their own handle, which follows this one. Desktop pet = exactly one
// stage at a time.
export let activeStage: StageController | null = null
export function setActiveStage(s: StageController | null): void {
  activeStage = s
  attachStage(s)
}

export async function createStage(
  container: HTMLElement,
  opts?: { preserveDrawingBuffer?: boolean; maxFps?: number },
): Promise<StageController> {
  await ensureCubismCore()
  // Installs a `new Function`-free shader path on pixi's ShaderSystem prototype;
  // it must land before PIXI/SDK. The Cubism 4 entry is the only SDK imported.
  await import('@pixi/unsafe-eval')
  const [{ Application }, { Live2DModel, MotionPreloadStrategy, Cubism4ExpressionManager, MotionPriority }] =
    await Promise.all([import('@pixi/app'), import('pixi-live2d-display/cubism4')])

  const w = Math.max(container.clientWidth, 1)
  const h = Math.max(container.clientHeight, 1)

  const app: PixiApplication = new Application({
    backgroundAlpha: 0,
    width: w,
    height: h,
    // Off by default: snapshot callers draw via renderNow() and read the
    // canvas in the same task, avoiding the per-frame preserved-buffer copy.
    preserveDrawingBuffer: opts?.preserveDrawingBuffer ?? false,
    // MSAA off — Live2D edges are texture-driven (alpha borders), so the
    // coverage sampling buys little visible quality but a real chunk of GPU
    // bandwidth every frame. The model's own feathered mask keeps edges soft.
    antialias: false,
    autoStart: true,
    // No `powerPreference: 'high-performance'` — the pet's slow idle motion
    // is trivial work and looks identical on the integrated GPU, but the
    // hint forces the discrete GPU awake on dual-GPU laptops and inflates
    // idle GPU% / power for no visual gain.
    eventFeatures: { globalMove: false, move: false, click: false, wheel: false },
  })
  // Cap the render/update rate — the model's slow idle motion is perceptually
  // identical at 60fps, and uncapped it just tracks the panel's full refresh
  // rate (burning GPU/CPU every frame for no visible gain). On a panel whose
  // refresh isn't an integer multiple of 60 (144/165Hz), pick a clean divisor
  // (165÷3=55) instead or frames pace unevenly.
  const MAX_FPS = 60
  app.ticker.maxFPS = opts?.maxFps ?? MAX_FPS
  // `app.view` is typed as PIXI.ICanvas (the runtime's environment-agnostic
  // canvas interface) but in the browser — and we only ever run inside the
  // Electron renderer — the runtime instantiates it as a real
  // HTMLCanvasElement, so we cast to feed it into the DOM parent.
  container.appendChild(app.view as HTMLCanvasElement)

  // Gaze follows the GLOBAL cursor. Main forwards screen.getCursorScreenPoint()
  // (the whole virtual desktop) plus this window's own screen origin, decoupled
  // from whether the pointer is inside this window — so the pet tracks the mouse
  // anywhere on screen and there is no "left the window → reset gaze" path. We
  // map the global point into canvas-local pixel coords; out-of-window points
  // land beyond the canvas bounds, which model.focus clamps to a max gaze in
  // that direction. Coalesce into at most one model.focus() per frame via rAF.
  const canvas = app.view as HTMLCanvasElement
  let paused = false
  let pendingFocus: { x: number; y: number } | null = null
  let focusRaf = 0
  const flushFocus = (): void => {
    focusRaf = 0
    const p = pendingFocus
    pendingFocus = null
    if (p && currentModel) currentModel.focus(p.x, p.y)
  }
  const onScreenCursor = (cx: number, cy: number, wx: number, wy: number): void => {
    if (paused) return
    const r = canvas.getBoundingClientRect()
    pendingFocus = { x: cx - wx - r.left, y: cy - wy - r.top }
    if (!focusRaf) focusRaf = requestAnimationFrame(flushFocus)
  }
  const offCursor = onShellEvent('cursor:screen', (payload) => {
    const d = payload as { cx: number; cy: number; wx: number; wy: number }
    onScreenCursor(d.cx, d.cy, d.wx, d.wy)
  })

  let currentModel: RuntimeModel | null = null
  let idleEnabled = true

  // Defaults only used until the React layer pushes the persona's
  // live2d_config (always happens before any reaction / lip-sync fires).
  // Only lip-sync param + idle motion groups are renderer-driven; eye blink
  // / breath / mouse tracking / physics are runtime-driven.
  let lipSyncParam = ''
  let idleMotionGroups: string[] = []
  // Expression definitions to register with the runtime. Models with no
  // Expressions in model3.json ship an empty list, so without registering
  // these, model.expression(name) is a no-op. Registered at load (and
  // re-registered when the config changes) by registerExpressions().
  let expressionNames: string[] = []
  let configuredExpressionDefs: ConfiguredExpression[] = []
  // The model's own declared Expressions (model3.json), captured before the
  // first registration overwrites settings.expressions.
  let modelOwnExpressionDefs: RuntimeExpressionDef[] = []
  // Mirror of the SDK expression queue (just the names, in enqueue order) —
  // drives the undo stack and lets restoreLastExpressionStack know what to
  // re-enqueue. Reset on model swap and on resetExpressionStack.
  const stackMirror: string[] = []
  // Snapshots of `stackMirror` taken right before each `mode: 'stack'`
  // setExpression; pop the most recent one for restore. Reset mode never
  // pushes here (it replaces).
  const stackHistory: string[][] = []
  // Serial promise chain — SDK's ExpressionManager has a single-slot
  // `reserveExpressionIndex` that cancels any in-flight load when a new
  // setExpression enters. Concurrent calls (click handler stacking N names
  // in a for-loop, restore re-enqueueing M) would otherwise have all but
  // the last fail silently. Every setExpression / restore chains on.
  let setExprChain: Promise<void> = Promise.resolve()
  // Track which ExpressionManagers already have diagnostic listeners bound,
  // so re-registering expressions (on config change) doesn't stack duplicate
  // listeners on the same instance.
  const expListenersBound = new WeakSet()

  /** Read every motion group the loaded model declares. Tries every
   *  known location pixi-live2d-display stores them — cubism4 settings,
   *  motion-manager settings, the manager's own definitions /
   *  motionGroups (post-load). Empty until the first loadModel()
   *  resolves and a group registry exists. */
  function readMotionGroups(): string[] {
    try {
      const m = currentModel as unknown as {
        internalModel?: {
          settings?: { motions?: Record<string, unknown> }
          motionManager?: {
            settings?: { motions?: Record<string, unknown> }
            definitions?: Record<string, unknown> | unknown[]
            motionGroups?: Record<string, unknown>
          }
        }
      } | null
      const im = m?.internalModel
      const mm = im?.motionManager
      const candidates: Array<Record<string, unknown> | undefined> = [
        im?.settings?.motions,
        mm?.settings?.motions,
        mm && (mm.definitions as Record<string, unknown> | undefined),
        mm?.motionGroups,
      ]
      for (const raw of candidates) {
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length > 0) {
          // Filter out empty-string keys (Live2D default/unnamed group with no files).
          const keys = Object.keys(raw).filter(k => k.length > 0)
          if (keys.length > 0) return keys
        }
      }
      return []
    } catch (e) {
      log.warn({ err: e }, 'readMotionGroups threw')
      return []
    }
  }
  /** Read every registered expression on the loaded model. Mirrors
   *  the live ExpressionManager.definitions — populated by
   *  registerExpressions() right after load. Falls back to the in-memory
   *  `expressionNames` cache so the flyout still shows a sensible list
   *  when the model ships no ExpressionManager at all. */
  function readExpressions(): string[] {
    try {
      const em = (
        currentModel?.internalModel as
          { motionManager?: { expressionManager?: { definitions?: Array<{ Name?: string }> } } } | undefined
      )?.motionManager?.expressionManager
      if (em?.definitions && em.definitions.length > 0) {
        return em.definitions.map(d => d.Name ?? '').filter(n => n.length > 0)
      }
    } catch {
      /* ignore */
    }
    // Fall back to persona config.
    if (expressionNames.length > 0) return [...expressionNames]
    // Last resort: read expressions from the model's own settings (model3.json).
    try {
      const settings = currentModel?.internalModel.settings as { expressions?: Array<{ Name?: string }> } | undefined
      if (settings?.expressions && settings.expressions.length > 0) {
        return settings.expressions.map(e => e.Name ?? '').filter(n => n.length > 0)
      }
    } catch {
      /* ignore */
    }
    return []
  }

  function fitModel(m: RuntimeModel): { scale: number } | null {
    const sw = app.screen.width
    const sh = app.screen.height
    if (sw === 0 || sh === 0) return null

    // The .internalModel / .coreModel accessors are typed on
    // Cubism4InternalModel, so this no longer needs `as unknown as`.
    const internal = m.internalModel
    let iw = 0
    let ih = 0
    // getLocalBounds lives on the public PIXI Container — typed.
    try {
      const b = m.getLocalBounds()
      if (b.width > 0 && b.height > 0) {
        iw = b.width
        ih = b.height
      }
    } catch {
      // ignore
    }
    if (iw === 0 || ih === 0) {
      // Cubism4InternalModel exposes typed width/height (readonly number).
      iw = m.width || internal.width || 4096
      ih = m.height || internal.height || 4096
    }
    if (iw === 0 || ih === 0) return null

    const scale = Math.min(sw / iw, sh / ih) * MODEL_FIT_SCALE
    m.scale.set(scale)
    m.anchor.set(0.5, 0.5)
    m.x = sw / 2
    m.y = sh / 2
    return { scale }
  }

  // Typed core accessor — Cubism4InternalModel.coreModel is the CubismModel
  // wrapper that exposes setParameterValueById / getParameterValueById.
  // The d.ts only types it as `object`, so we bridge once with a narrow
  // interface instead of re-casting at every call site.
  function getCore(): {
    setParameterValueById?: (id: string, v: number) => void
    getParameterValueById?: (id: string) => number
  } | null {
    const internal = currentModel?.internalModel
    if (!internal) return null
    return internal.coreModel
  }

  // Register the config's expression names with the runtime. Two gotchas:
  //
  // 1. The runtime only creates an ExpressionManager when model3.json declares
  //    Expressions (`if (settings.expressions) this.expressionManager = new ...`).
  //    Models that declare NONE ship no manager at all, and Live2DModel.expression()
  //    — which guards on `if (motionManager.expressionManager)` — silently no-ops.
  //    That's why "expression never plays" used to happen. Fix: inject the list
  //    into settings and create the manager ourselves when it's missing.
  //
  // 2. _loadExpression (the .exp3.json loader) lives on ExpressionManager.prototype
  //    and delegates to Live2DFactory.loadExpression, so a freshly constructed
  //    manager loads files exactly like a native one — no extra wiring.
  //
  // Field names are capitalized (Name/File): the lookup matches `def.Name` and
  // reads `definition.File`. The runtime SWALLOWS load failures (emits
  // "expressionLoadError" + warns, never throws), so we bind listeners to
  // surface the real cause (404 / URL encoding) — otherwise "nothing happened"
  // is un-diagnosable.
  /** The model's own Expressions as declared in model3.json (pre-registration). */
  function readOwnExpressionDefs(m: RuntimeModel): RuntimeExpressionDef[] {
    try {
      const raw = (m.internalModel.settings as { expressions?: unknown } | undefined)?.expressions
      if (!Array.isArray(raw)) return []
      return raw
        .filter((d): d is RuntimeExpressionDef =>
          typeof (d as RuntimeExpressionDef | undefined)?.Name === 'string'
          && typeof (d as RuntimeExpressionDef | undefined)?.File === 'string')
        .map(d => ({ Name: d.Name, File: d.File }))
    } catch {
      return []
    }
  }

  function registerExpressions(m: RuntimeModel): void {
    try {
      const internalModel = m.internalModel
      const mm = internalModel.motionManager as MotionManager | undefined
      if (!mm) return
      // settings.json's expressions array — typed as `unknown[]` on the
      // abstract ModelSettings; Cubism4 narrows it to CubismSpec.Expression[].
      const settings = internalModel.settings as { expressions?: unknown } | undefined
      const defs: RuntimeExpressionDef[] = resolveExpressionDefinitions(
        configuredExpressionDefs,
        expressionNames,
        modelOwnExpressionDefs,
      )
      const em: ExpressionManager | undefined = mm.expressionManager
      if (defs.length === 0) {
        if (em && (em.definitions as unknown[]).length > 0) {
          const mutable = em as unknown as { definitions: RuntimeExpressionDef[]; expressions: unknown[] }
          mutable.definitions = []
          mutable.expressions = []
          if (settings) settings.expressions = []
        }
        return
      }
      if (settings) settings.expressions = defs
      let manager: ExpressionManager
      // Create the manager the runtime skipped when model3.json had no
      // Expressions. The constructor builds definitions from settings, and we
      // overwrite them right after to guarantee they match `defs` regardless.
      if (!em) {
        const created = new Cubism4ExpressionManager(settings as never)
        mm.expressionManager = created
        manager = created
      } else {
        manager = em
        const current = em.definitions as RuntimeExpressionDef[]
        const same = current.length === defs.length
          && current.every((d, i) => d.Name === defs[i]?.Name && d.File === defs[i]?.File)
        if (!same) {
          // Loaded expressions are cached per definition index; changing the
          // definitions invalidates that cache and the current expression
          // reference, so reset both and let the next setExpression load fresh.
          const mutable = em as unknown as {
            definitions: RuntimeExpressionDef[]
            expressions: unknown[]
            reserveExpressionIndex: number
            currentExpression?: unknown
            defaultExpression?: unknown
          }
          mutable.definitions = defs
          mutable.expressions = []
          mutable.reserveExpressionIndex = -1
          if (mutable.defaultExpression !== undefined) mutable.currentExpression = mutable.defaultExpression
        }
      }
      // Bind the diagnostic listeners once per ExpressionManager.
      if (!expListenersBound.has(manager)) {
        expListenersBound.add(manager);
        (manager as unknown as EmitterLike).on?.('expressionLoaded', (index: number) => {
          const def = manager.definitions[index] as RuntimeExpressionDef | undefined
          log.debug({ name: def?.Name, index }, 'expression loaded')
        });
        (manager as unknown as EmitterLike).on?.('expressionLoadError', (index: number, e: unknown) => {
          const def = manager.definitions[index] as RuntimeExpressionDef | undefined
          log.warn({ name: def?.Name, index, err: e }, 'expression load failed')
        })
      }
    } catch (e) {
      log.warn({ err: e }, 'registerExpressions error')
    }
  }

  // No manual idle animation here — eye-blink / random motions are driven via
  // the configured persona.live2d_config (see scheduleIdleAction in
  // stage-component.tsx). This layer only exposes setIdleEnabled as a toggle
  // for the TTS pipeline.

  // Async body of setExpression, split out so restoreLastExpressionStack can
  // await the same per-call work inside its serial loop (SDK's
  // reserveExpressionIndex mutex isn't tripped by the re-enqueue either).
  // Catches its own errors so a bad name doesn't poison setExprChain.
  async function doSetExpression(name: string, mode: 'replace' | 'stack', file?: string): Promise<void> {
    if (!currentModel) {
      log.warn({ name }, 'setExpression: no model loaded, dropping')
      return
    }
    let em: ExpressionManager | undefined
    try {
      em = currentModel.internalModel.motionManager.expressionManager ?? undefined
    } catch (e) {
      log.warn({ err: e }, 'setExpression: internal accessor threw')
      return
    }
    if (!em?.setExpression) {
      log.warn('setExpression: expressionManager.setExpression unavailable')
      return
    }
    const defs = [...(em.definitions as RuntimeExpressionDef[])]
    const idx = defs.findIndex(definition => definition.Name === name)
    if (idx < 0 && !file) {
      log.warn({ name }, 'setExpression: expression not registered')
      return
    }
    if (file && (idx < 0 || defs[idx]?.File !== file)) {
      if (idx < 0) defs.push({ Name: name, File: file })
      else defs[idx] = { Name: name, File: file }
      const mutable = em as unknown as { definitions: RuntimeExpressionDef[]; expressions?: unknown[] }
      mutable.definitions = defs
      const settings = currentModel.internalModel.settings as { expressions?: unknown } | undefined
      if (settings) settings.expressions = defs
      // A changed file invalidates the cached (possibly failed) load at that index.
      if (idx >= 0 && Array.isArray(mutable.expressions)) mutable.expressions[idx] = undefined
    }
    try {
      const ret = em.setExpression(name)
      if (mode === 'stack') {
        // Snapshot the stack BEFORE the SDK enqueues the new motion; the
        // restore step rolls back to this point. push happens before await
        // so the order is the exact reverse of undo.
        stackHistory.push([...stackMirror])
        const ok = await Promise.resolve(ret)
        if (!ok) {
          // load failed or deduped — revert the snapshot we just pushed.
          stackHistory.pop()
          return
        }
        // Undo SDK's auto fade-out trigger on every prior entry so the
        // whole stack stays at weight=1. The new motion still fades in
        // per its .exp3.json FadeInTime, and overlapping params
        // accumulate per the model's own Blend (Add / Multiply /
        // Overwrite) rules. No new blend logic — we just suppress the
        // SDK's replace behavior at enqueue time.
        const qm = (
          em as unknown as {
            queueManager?: { _motions?: Array<{ _endTimeSeconds?: number; _isTriggeredFadeOut?: boolean }> }
          }
        ).queueManager
        const motions = qm?._motions
        if (motions) {
          for (let i = 0; i < motions.length - 1; i++) {
            motions[i]._endTimeSeconds = -1
            motions[i]._isTriggeredFadeOut = false
          }
          stackMirror.push(name)
          log.debug({ name, queued: motions.length, history: stackHistory.length }, 'setExpression mode=stack')
        }
        return
      }
      const ok = await Promise.resolve(ret)
      log.debug({ name, applied: ok }, 'setExpression mode=replace')
    } catch (e) {
      log.warn({ name, err: e }, 'setExpression failed')
    }
  }

  // Resize only the PIXI renderer when the container actually changes size.
  // ResizeObserver can fire several times for the same size, and each
  // app.renderer.resize() clears the canvas — redundant calls were a
  // source of flicker during drags (the window emits spurious resize events
  // while moving on Windows).
  let lastRW = 0
  let lastRH = 0
  const ro = new ResizeObserver(() => {
    const ww = container.clientWidth
    const hh = container.clientHeight
    if (ww > 0 && hh > 0 && (ww !== lastRW || hh !== lastRH)) {
      lastRW = ww
      lastRH = hh
      app.renderer.resize(ww, hh)
    }
  })
  ro.observe(container)

  return {
    async loadModel(modelUrl: string): Promise<RuntimeModel> {
      // Removing the outgoing model first means the old character never keeps
      // rendering underneath the incoming one while its assets load.
      if (currentModel) {
        try {
          app.stage.removeChild(currentModel)
          currentModel.destroy()
        } catch {
          // ignore
        }
        currentModel = null
      }
      // Live2DModel.from returns the base Live2DModel<InternalModel>; we
      // runtime-load a Cubism 4 model so the concrete internalModel is
      // Cubism4InternalModel. The generic parameter is a compile-time hint,
      // not a runtime guarantee, so this is the one place the cast is unavoidable.
      const model = (await Live2DModel.from(modelUrl, {
        // IDLE preloads only the idle-group motions on load — ALL used
        // here previously blocked model load until every motion JSON
        // (often 30+) had fetched + decoded. That added seconds to
        // persona switches and to first boot. Non-idle motions lazy-
        // load on first play (single sub-100ms hitch, amortised to 0
        // across a session).
        motionPreload: MotionPreloadStrategy.IDLE,
        // THE FIX for the "dead model": pixi-live2d-display's Automator only
        // calls model.update() each frame if it has a ticker — that update
        // drives the built-in eye blink / breath / physics / mouse tracking.
        // With no ticker the model is static. Our app's ticker is guaranteed
        // running, so hand it over.
        ticker: app.ticker,
        autoUpdate: true,
      })) as unknown as RuntimeModel
      log.info({ width: model.width, height: model.height }, 'model loaded')
      fitModel(model)
      app.stage.addChild(model)
      currentModel = model
      // Capture the model's own declared expressions before registration
      // replaces settings.expressions, then register the effective set.
      modelOwnExpressionDefs = readOwnExpressionDefs(model)
      registerExpressions(currentModel)
      // Publish the live motion + expression lists to main so any open
      // flyout (motion/exp picker) re-renders with the new model's vocab.
      // Done after registerExpressions so the expression manager's
      // definitions are populated when listExpressions reads them.
      // Re-fit next frame — by then PIXI has computed mesh bounds so
      // getLocalBounds() returns the real model size.
      requestAnimationFrame(() => {
        if (currentModel === model) {
          fitModel(currentModel)
          currentModel._baseScale = currentModel.scale.x
        }
      })
      // Try idle motion groups from persona config (skip if model has none).
      for (const g of idleMotionGroups) {
        try {
          await currentModel.motion(g)
          break
        } catch {
          // group doesn't exist in this model, try next
        }
      }
      // Re-fit in case container was 0×0 at first call
      const ww = container.clientWidth
      const hh = container.clientHeight
      if (ww > 0 && hh > 0) {
        app.renderer.resize(ww, hh)
        fitModel(currentModel)
      }
      return model
    },
    unloadModel(): void {
      if (currentModel) {
        try {
          app.stage.removeChild(currentModel)
          currentModel.destroy()
        } catch {
          // ignore
        }
        currentModel = null
        modelOwnExpressionDefs = []
      }
    },
    renderNow(): void {
      try {
        app.renderer.render(app.stage)
      } catch (e) {
        log.warn({ err: e }, 'renderNow failed')
      }
    },
    setMouthOpen(value: number): void {
      const core = getCore()
      if (!core?.setParameterValueById || !lipSyncParam) return
      try {
        core.setParameterValueById(lipSyncParam, Math.max(0, Math.min(1, value)))
      } catch {
        // parameter may not exist on this model
      }
    },
    setLive2DConfig(cfg): void {
      lipSyncParam = cfg.lipSyncParam
      idleMotionGroups = cfg.idleMotionGroups
      expressionNames = cfg.expressionNames
      configuredExpressionDefs = Array.isArray(cfg.expressions)
        ? cfg.expressions.map(e => ({ name: e.name, file: e.file }))
        : []
      // Guard against calls after destroy() (e.g. persona-store update
      // landing during unmount) — currentModel is null and re-registering
      // would re-init the destroyed manager. The next load picks up the
      // new config on its own.
      if (!currentModel) return
      // (Re)register expressions now if the model is loaded; otherwise
      // loadModel() registers them once it resolves.
      registerExpressions(currentModel)
    },
    setParam(paramId: string, value: number): void {
      const core = getCore()
      if (!core?.setParameterValueById) return
      try {
        core.setParameterValueById(paramId, value)
      } catch {
        // ignore
      }
    },
    getParam(paramId: string): number {
      const core = getCore()
      if (!core?.getParameterValueById) return 0
      try {
        return core.getParameterValueById(paramId)
      } catch {
        return 0
      }
    },
    blipParams(params: string[], value: number, durationMs: number): void {
      const core = getCore()
      if (!core?.setParameterValueById) return
      // Snapshot each param's current value, then push it to `value`.
      const originals = params.map((id) => {
        let orig = 0
        try {
          orig = core.getParameterValueById?.(id) ?? 0
        } catch {
          // param may not exist
        }
        try {
          core.setParameterValueById?.(id, value)
        } catch {
          // param may not exist
        }
        return orig
      })
      if (durationMs > 0) {
        // Restore each param to its pre-click value after the hold. The core
        // ref is captured; if the model unloads before the timeout fires,
        // the calls are no-ops (caught).
        setTimeout(() => {
          params.forEach((id, i) => {
            try {
              core.setParameterValueById?.(id, originals[i])
            } catch {
              // ignore
            }
          })
        }, durationMs)
      }
    },
    setRotation(rad: number): void {
      // Cubism4InternalModel inherits from PIXI.Container, so `rotation` is
      // the standard Container rotation (radians). Narrow bridge cast —
      // d.ts only models a subset of the runtime surface.
      const internal = currentModel?.internalModel as unknown as { rotation?: number } | undefined
      if (internal) internal.rotation = rad
    },
    centerFocus(): void {
      // Cancel any queued edge-point focus so it can't flush next frame and
      // override the reset; then drive focus to (0,0). The runtime's
      // FocusController lerps toward the target, so this is a spring — not a
      // snap to center.
      if (focusRaf) {
        cancelAnimationFrame(focusRaf)
        focusRaf = 0
      }
      pendingFocus = null
      if (currentModel) currentModel.focus(0, 0)
    },
    setExpression(name: string, opts?: { mode?: 'replace' | 'stack'; file?: string }): void {
      const mode = opts?.mode ?? 'replace'
      // Chain onto the serial queue. Externally fire-and-forget (signature
      // is `void` for tool bodies and click handlers); internally each call
      // awaits the previous one. The chain never throws — doSetExpression
      // catches its own errors so a bad name doesn't poison the chain.
      setExprChain = setExprChain
        .then(() => doSetExpression(name, mode, opts?.file))
        .catch((e: unknown) => {
          log.warn({ err: e }, 'setExpression chain caught')
        })
    },
    resetExpressionStack(): void {
      // Truly empty the queue: stopAllExpressions releases every entry's
      // _motion (sets it to null). Next doUpdateMotion pass splices the null
      // entries out, after which em.setExpression re-uses the still-loaded
      // CubismExpression instances from `em.expressions`. (An earlier version
      // called em.resetExpression() which only enqueued an empty
      // defaultExpression and triggered a 1s fade — combined with our
      // _endTimeSeconds=-1 hack that re-pins outgoing motions at weight=1,
      // the fade never finished and the model stayed stacked.)
      stackMirror.length = 0
      stackHistory.length = 0
      if (!currentModel) return
      const model = currentModel
      setExprChain = setExprChain
        .then(() => {
          const em = model.internalModel.motionManager.expressionManager as
            { stopAllExpressions?: () => void } | undefined
          try {
            em?.stopAllExpressions?.()
          } catch {
            // ignore
          }
        })
        .catch((e: unknown) => {
          log.warn({ err: e }, 'resetExpressionStack chain caught')
        })
    },
    restoreLastExpressionStack(): void {
      // Drop the most-recently-stacked motion from the SDK queue outright,
      // no re-enqueue. (An earlier stopAllExpressions + re-enqueue path made
      // the model "play" the restored expressions again — each newly enqueued
      // motion fades in per its .exp3.json FadeInTime — which is a visible
      // re-animation, not a clean undo.)
      //
      // The new motion is always the last entry pushed by startMotion (the
      // SDK pushes in enqueue order, never reorders), so splicing the last
      // entry is the right target. release() runs the SDK's internal teardown
      // (autoDelete, etc.) cleanly, then pop mirror / history to keep them
      // in sync. No re-enqueue, no fade, no re-play.
      if (stackHistory.length === 0) {
        log.debug('restoreLastExpressionStack: nothing to undo')
        return
      }
      stackHistory.pop()
      const poppedName = stackMirror.pop()
      if (!currentModel || !poppedName) return
      const em = currentModel.internalModel.motionManager.expressionManager as
        { stopAllExpressions?: () => void } | undefined
      if (!em) return
      const qm = (em as unknown as { queueManager?: { _motions?: Array<{ _motion?: unknown; release?: () => void }> } })
        .queueManager
      const motions = qm?._motions
      if (!motions || motions.length === 0) return
      const last = motions[motions.length - 1]
      try {
        last.release?.()
      } catch {
        /* ignore */
      }
      motions.splice(motions.length - 1, 1)
      log.info({ name: poppedName, queue: motions.length }, 'restoreLastExpressionStack: dropped')
    },
    getStackedExpressionCount(): number {
      return stackMirror.length
    },
    getExpressionHistoryDepth(): number {
      return stackHistory.length
    },
    playMotion(group: string, index?: number): boolean {
      const model = currentModel
      if (!model) return false
      try {
        const manager = model.internalModel.motionManager as unknown as {
          definitions?: Record<string, unknown>
          stopAllMotions?: () => void
        }
        const target = resolveMotionTarget(manager.definitions, group, index)
        if (!target) {
          log.warn({ group, index }, 'playMotion: model exposes no motion groups')
          return false
        }
        // Restart from a clean state: the SDK rejects a NORMAL-priority motion
        // while another plays and refuses to replay the active group/index.
        try {
          manager.stopAllMotions?.()
        } catch {
          // ignore teardown failure
        }
        const started = target.index === undefined
          ? model.motion(target.group, undefined, MotionPriority.FORCE)
          : model.motion(target.group, target.index, MotionPriority.FORCE)
        void Promise.resolve(started).then(
          (ok) => {
            if (!ok) log.warn({ group, index, target }, 'playMotion: motion did not start')
          },
          (e: unknown) => {
            log.warn({ group, index, target, err: e }, 'playMotion: motion failed')
          },
        )
        return true
      } catch (e) {
        log.warn({ group, index, err: e }, 'playMotion threw')
        return false
      }
    },
    hitTestPart(worldX: number, worldY: number): string[] {
      const m = currentModel
      if (!m) return []
      // Use the public typed surface where available; fall back to the raw
      // core model only for the part hierarchy (not exposed in d.ts).
      const internal = m.internalModel as typeof m.internalModel | undefined
      const toModelPosition = m.toModelPosition.bind(m)
      if (!internal || typeof internal.getDrawableBounds !== 'function') {
        log.warn('hitTest: API missing on runtime → click can never resolve a part')
        return []
      }
      // PIXI world coords → model canvas space.
      const p = toModelPosition({ x: worldX, y: worldY } as Point, { x: 0, y: 0 } as Point)
      const ids: string[] = internal.getDrawableIDs()
      const count = ids.length
      // Pick the topmost drawable under the cursor. The renderer draws drawables
      // in descending index order, so the highest index among hits is the one
      // the user visually clicked.
      let bestIdx = -1
      const tmp = { x: 0, y: 0, width: 0, height: 0 }
      for (let i = 0; i < count; i++) {
        const b = internal.getDrawableBounds(i, tmp)
        if (p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height) {
          if (i > bestIdx) bestIdx = i
        }
      }
      // bestIdx=-1 means the click missed every drawable → caller sees [] and
      // does nothing (no random fallback).
      if (bestIdx < 0) return []
      // Build the clicked drawable's PART ancestor chain (leaf first, root
      // last). The public coreModel is a CubismModel wrapper around the raw
      // core model `_model`; the wrapper exposes getDrawableIds/Count but NOT
      // part resolution, so read the real hierarchy from
      // `_model.drawables.parentPartIndices`, `_model.parts.ids`, and
      // `_model.parts.parentPartIndices`.
      const raw = (
        internal as unknown as {
          coreModel?: {
            _model?: {
              drawables?: { parentPartIndices?: Int32Array | number[] }
              parts?: { ids?: string[]; parentPartIndices?: Int32Array | number[] }
            }
          }
        }
      ).coreModel?._model
      const drawParents = raw?.drawables?.parentPartIndices
      const partIds = raw?.parts?.ids
      const partParents = raw?.parts?.parentPartIndices
      if (drawParents && partIds) {
        const startPartIdx = drawParents[bestIdx]
        if (Number.isInteger(startPartIdx) && startPartIdx >= 0 && startPartIdx < partIds.length) {
          const chain: string[] = []
          // Walk parent → grandparent → … up to the root (parent idx = -1).
          // Hard cap at partIds.length defends against a malformed model that
          // declares a cycle (would loop forever otherwise).
          let pi: number = startPartIdx
          const seen = new Set<number>()
          while (Number.isInteger(pi) && pi >= 0 && pi < partIds.length) {
            if (seen.has(pi)) break
            seen.add(pi)
            const id = partIds[pi]
            if (id) chain.push(id)
            if (!partParents) break
            const next = partParents[pi]
            if (!Number.isInteger(next) || next < 0 || next >= partIds.length) break
            pi = next
          }
          if (chain.length > 0) {
            log.debug({ chain }, 'hitTest ancestor chain (leaf->root)')
            return chain
          }
        }
      }
      // Fallback: just the drawable id. Caller treats this as a leaf with no
      // parents, so a configured clickActions[drawableId] still works.
      const fallback = ids[bestIdx]
      if (fallback) {
        return [fallback]
      }
      return []
    },
    setPaused(next: boolean): void {
      if (next === paused) return
      paused = next
      if (paused) {
        app.ticker.stop()
        if (focusRaf) {
          cancelAnimationFrame(focusRaf)
          focusRaf = 0
        }
        pendingFocus = null
      } else {
        app.ticker.start()
      }
    },
    setIdleEnabled(enabled: boolean): void {
      idleEnabled = enabled
    },
    isIdleEnabled(): boolean {
      return idleEnabled
    },
    getCurrentModel(): Live2DModel | null {
      return currentModel
    },
    listMotionGroups(): string[] {
      return readMotionGroups()
    },
    listExpressions(): string[] {
      return readExpressions()
    },
    listParts(): Array<{ id: string; parent: string | null; x: number; y: number; w: number; h: number }> {
      // Walk every drawable, resolve its parent Part chain, return the
      // leaf-level drawable + parent + screen-space bounding rect. Callers
      // (click-action picker) show a dropdown of these + a thumbnail that
      // highlights the part's location on the rendered model.
      const m = currentModel as unknown as {
        internalModel?: {
          getDrawableIDs: () => string[]
          getDrawableBounds: (
            i: number,
            out: { x: number; y: number; width: number; height: number },
          ) => { x: number; y: number; width: number; height: number }
        }
      } | null
      try {
        const im = m?.internalModel
        if (!im || typeof im.getDrawableIDs !== 'function') return []
        const ids = im.getDrawableIDs()
        const tmp = { x: 0, y: 0, width: 0, height: 0 }
        const out: Array<{ id: string; parent: string | null; x: number; y: number; w: number; h: number }> = []
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i]
          if (!id) continue
          try {
            const b = im.getDrawableBounds(i, tmp)
            out.push({ id, parent: null, x: b.x, y: b.y, w: b.width, h: b.height })
          } catch {
            /* skip drawables that fail to measure */
          }
        }
        return out
      } catch {
        return []
      }
    },
    destroy(): void {
      offCursor()
      ro.disconnect()
      if (focusRaf) cancelAnimationFrame(focusRaf)
      // Detach the model WITHOUT destroying it — previews of the same
      // model URL share textures through PIXI's global cache, and
      // destroying them here blanks a sibling preview (white canvas
      // after closing the persona editor's fullscreen overlay). The
      // texture set stays in the cache until its last reference goes
      // away with the page / next app destroy.
      if (currentModel) {
        try {
          app.stage.removeChild(currentModel)
        } catch {
          // ignore
        }
      }
      // children:false — the detached model must not be destroyed by
      // stage.destroy's child sweep.
      app.destroy(true, { children: false })
    },
  }
}
