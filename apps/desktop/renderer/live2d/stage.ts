// PIXI Application + Live2D model hosting. Exports StageController used by
// the React component.

// Side-effect import: the npm `live2dcubismcore` package carries the
// Cubism 2 SDK at this path. Loading it as a module sets `window.Live2D`,
// which pixi-live2d-display's bundled cubism2 module checks at import
// time. The Cubism 4 Core is injected on demand by ensureCubismCore()
// below — NOT a global <script> in index.html — so non-pet windows never
// reach this module and pay nothing for the 200 KB core on boot.
import 'live2dcubismcore/live2d.min.js';

import { MODEL_FIT_SCALE } from '@renderer/core/config';
import type { Live2DModel, Cubism4InternalModel, ExpressionManager, MotionManager } from 'pixi-live2d-display';
import type { Point } from 'pixi.js';

// Subset of EventEmitter surface we actually call on an ExpressionManager
// (runtime types it as EventEmitter, but the d.ts only exposes a narrow
// `definitions` field; the on/off surface is inherited from utils.EventEmitter
// which isn't re-exported with a usable type).
interface EmitterLike {
  on?(event: string, cb: (...args: never[]) => void): unknown;
}

let cubismReady: Promise<void> | null = null;

/** Ensure the Cubism 4 Core is loaded. The core ships as a UMD <script>
 *  that assigns `window.Live2DCubismCore`; we inject it lazily here so the
 *  200 KB core is paid only by the pet window (the only one that imports
 *  this module), instead of every window via a global index.html script.
 *  Idempotent — concurrent callers share the one injection promise. */
async function ensureCubismCore(): Promise<void> {
  if (cubismReady) return cubismReady;
  cubismReady = (async () => {
    const g = globalThis as unknown as { Live2DCubismCore?: unknown };
    if (g.Live2DCubismCore) return;
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'live2dcubismcore.min.js';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`failed to load Cubism 4 Core: ${s.src}`));
      document.head.appendChild(s);
    });
  })();
  return cubismReady;
}

// Always feed a Cubism 4 model — the loader uses Cubism4ExpressionManager /
// Cubism4InternalModel. Typing currentModel as Live2DModel<Cubism4InternalModel>
// gives typed access to `internalModel.coreModel`, `motionManager`, etc.
// without `as unknown as` chains.
type RuntimeModel = Live2DModel<Cubism4InternalModel> & { _baseScale?: number };

// Mirrors CubismSpec.Expression (the runtime's definition row). Re-declared
// locally so we don't reach into a 5000-line d.ts for a 2-field shape.
interface RuntimeExpressionDef {
  Name: string;
  File: string;
}

// Module-level slot for the renderer's currently-live StageController. The
// stage component sets this on mount (and null on unmount). Other modules —
// most notably renderer/live2d/tools.ts whose tool bodies need to drive the
// model — read it through `activeStage` instead of threading the controller
// through every callsite. Desktop pet = exactly one stage at a time.
export let activeStage: StageController | null = null;
export function setActiveStage(s: StageController | null): void {
  activeStage = s;
}

/** Dev-only diagnostic: log every Part id + ancestor chain + drawable→part
 *  mapping for the current model. Trigger by adding `?luckyDumpParts=1` to
 *  the renderer URL, or `localStorage.luckyDumpParts = '1'` and reload.
 *  Returns silently when no stage is active. */
export function dumpActiveStageParts(): void {
  const model = activeStage?.getCurrentModel();
  if (!model) return;
  try {
    const internal = model.internalModel as unknown as {
      coreModel?: {
        _model?: {
          drawables?: { parentPartIndices?: Int32Array | number[] };
          parts?: { ids?: string[]; parentPartIndices?: Int32Array | number[] };
        };
      };
    };
    const raw = internal.coreModel?._model;
    const partIds = raw?.parts?.ids ?? [];
    const partParents = raw?.parts?.parentPartIndices;
    const drawParents = raw?.drawables?.parentPartIndices;
    const lines: string[] = ['[parts] total=' + partIds.length];
    for (let i = 0; i < partIds.length; i++) {
      const ancestors: string[] = [];
      let cur: number = partParents ? partParents[i] : -1;
      while (typeof cur === 'number' && cur >= 0 && cur < partIds.length) {
        ancestors.push(partIds[cur] ?? '?');
        cur = partParents ? partParents[cur] : -1;
      }
      lines.push('[parts] ' + i + ' ' + partIds[i] + ' chain=[' + ancestors.join(' < ') + ']');
    }
    if (drawParents) {
      for (let i = 0; i < drawParents.length; i++) {
        const pi = drawParents[i];
        const pname = typeof pi === 'number' && pi >= 0 && pi < partIds.length ? partIds[pi] : '?';
        lines.push('[parts] drawable[' + i + '] -> part ' + pi + ' (' + pname + ')');
      }
    }
    console.log(lines.join('\n'));
  } catch (e) {
    console.warn('[parts] dump failed:', e);
  }
}

export interface StageController {
  loadModel(modelUrl: string): Promise<RuntimeModel>;
  unloadModel(): void;
  /** Write a 0..1 value to the configured lip-sync Cubism parameter. */
  setMouthOpen(value: number): void;
  /** Configure which Cubism param IDs the controller should drive.
   *  Note: only `lipSyncParam` and `idleMotionGroups` — the runtime
   *  owns eye blink / breath / mouse tracking / physics; the renderer
   *  must not configure those. `expressionNames` are registered with the
   *  runtime so `setExpression(name)` can actually load them. */
  setLive2DConfig(cfg: { lipSyncParam: string; idleMotionGroups: string[]; expressionNames: string[] }): void;
  /** Write to an arbitrary Cubism parameter by ID (used by click reactions). */
  setParam(paramId: string, value: number): void;
  /** Read an arbitrary Cubism parameter by ID (for restoring after a reaction). */
  getParam(paramId: string): number;
  /** Briefly set each param in `params` to `value`, then restore each to its
   *  pre-call value after `durationMs`. Drives the click "blip" reaction
   *  (e.g. pop ParamMouthOpenY to 0.9 for 280ms). No-op if no model is loaded;
   *  `durationMs` <= 0 leaves the value set (no restore). */
  blipParams(params: string[], value: number, durationMs: number): void;
  /** Set the internal rotation (radians) of the Live2D model. */
  setRotation(rad: number): void;
  /** Reset the model's gaze/pointing to neutral (screen center). Spring-
   *  physics interpolation, no snap — the runtime's focus controller
   *  lerps current → (0, 0) over its default settling time. Call when
   *  the pointer leaves the window. */
  centerFocus(): void;
  /** Trigger a Cubism expression by name.
   *  - `mode: 'replace'` (default): the new expression fades in per its
   *    .exp3.json FadeInTime; previously playing expressions fade out and
   *    are removed from the queue (SDK's default replace behaviour).
   *  - `mode: 'stack'`: the new expression fades in then stays at
   *    weight=1 indefinitely; existing expressions are NOT faded out, so
   *    their param contributions keep accumulating per the SDK's Blend
   *    (Add / Multiply / Overwrite) rules. */
  setExpression(name: string, opts?: { mode?: 'replace' | 'stack'; file?: string }): void;
  /** Clear every stacked expression and return to the model's default
   *  parameters. No-op in replace mode (the queue is already one-deep). */
  resetExpressionStack(): void;
  /** Undo the last `mode: 'stack'` setExpression — pops the most recent
   *  snapshot of the stack and re-enqueues those expressions, so the
   *  expression that was added last disappears while everything it was
   *  stacked on stays. No-op when there is nothing to undo. */
  restoreLastExpressionStack(): void;
  /** Number of currently stacked expressions — drives whether the action
   *  panel shows the "reset stack" button. */
  getStackedExpressionCount(): number;
  /** Number of undo steps available — drives whether the action panel
   *  shows the "undo last stack" button. */
  getExpressionHistoryDepth(): number;
  /** Play a motion group from the model's built-in animations. Returns
   *  true if playback started (group exists), false otherwise. Unknown
   *  group names are silently ignored — the runtime does not throw. */
  playMotion(group: string, index?: number): boolean;
  /** Resolve the Cubism PART ancestor chain under the given PIXI world
   *  coords — leaf first, root last — or an empty array if the click
   *  misses every drawable. Each drawable belongs to exactly one
   *  immediate parent PART; Parts can themselves be nested under other
   *  Parts. We walk the immediate parent up to the root so callers can
   *  prefer the most-specific configured ancestor (e.g. click an eye
   *  drawable → [eyeLeaf, eyeGroup, headGroup, …]) and silently degrade
   *  to broader semantic groups if no finer mapping is configured.
   *  Falls back to a one-element chain containing either the drawable's
   *  immediate parent PART id (from the public coreModel API), or the
   *  raw drawable id, if the raw _model hierarchy isn't exposed. */
  hitTestPart(worldX: number, worldY: number): string[];
  /** Names of every motion group the loaded model actually exposes
   *  (intersected with `expressionNames` style flat list). Empty array
   *  before the first loadModel() resolves. */
  listMotionGroups(): string[];
  /** Names of every registered expression on the loaded model. Empty
   *  before the first loadModel() resolves. */
  listExpressions(): string[];
  /** Every body part / drawable on the loaded model, with display name +
   *  parent part id + current screen-space center. Powers the click-action
   *  picker (so users can pick from the real model, not free-typed ids).
   *  Empty before the first loadModel() resolves. */
  listParts(): Array<{ id: string; parent: string | null; x: number; y: number; w: number; h: number }>;
  destroy(): void;
  setIdleEnabled(enabled: boolean): void;
  isIdleEnabled(): boolean;
  getCurrentModel(): Live2DModel | null;
}

export async function createStage(container: HTMLElement): Promise<StageController> {
  await ensureCubismCore();

  // Installs a `new Function`-free shader path on pixi's ShaderSystem prototype
  // (the package self-installs on import since 7.1.0) — without it the renderer
  // below throws under a `script-src 'self'` CSP. Deliberately a dynamic import
  // rather than a top-of-file one: a static import would make vendor-pixi load
  // ahead of this chunk's body, where pixi-live2d-display evaluates before the
  // live2d.min.js import above has set `window.Live2D`.
  await import('@pixi/unsafe-eval');
  const PIXI = await import('pixi.js');
  const { Live2DModel, MotionPreloadStrategy, Cubism4ExpressionManager } = await import('pixi-live2d-display');

  // pixi-live2d-display v0.5 looks up a GLOBAL `window.PIXI` in several
  // internal places (Automator's ticker fallback, loaders). We import PIXI
  // as an ES module, so that global is never populated — assign it so those
  // lookups resolve. Without this AND the `ticker` option below, the
  // Automator gets no ticker, model.update() never runs, and the model
  // renders completely static ("dead" — no blink/breath/physics).
  (globalThis as unknown as { PIXI?: typeof PIXI }).PIXI = PIXI;

  const w = Math.max(container.clientWidth, 1);
  const h = Math.max(container.clientHeight, 1);

  const app = new PIXI.Application({
    backgroundAlpha: 0,
    width: w,
    height: h,
    // Keep the drawing buffer after compositing so canvas.toDataURL()
    // captures the current frame — the persona editor's avatar snapshot
    // (Live2D head close-up) reads the canvas directly. Costs one extra
    // backbuffer per stage; negligible for the few stages alive.
    preserveDrawingBuffer: true,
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
  });
  // Cap the render/update rate — the model's slow idle motion is perceptually
  // identical at 60fps, and uncapped it just tracks the panel's full refresh
  // rate (burning GPU/CPU every frame for no visible gain). On a panel whose
  // refresh isn't an integer multiple of 60 (144/165Hz), pick a clean divisor
  // (165÷3=55) instead or frames pace unevenly.
  const MAX_FPS = 60;
  app.ticker.maxFPS = MAX_FPS;
  // `app.view` is typed as PIXI.ICanvas (the runtime's environment-agnostic
  // canvas interface) but in the browser — and we only ever run inside the
  // Electron renderer — the runtime instantiates it as a real
  // HTMLCanvasElement, so we cast to feed it into the DOM parent.
  container.appendChild(app.view as HTMLCanvasElement);

  // Gaze follows the GLOBAL cursor. Main forwards screen.getCursorScreenPoint()
  // (the whole virtual desktop) plus this window's own screen origin, decoupled
  // from whether the pointer is inside this window — so the pet tracks the mouse
  // anywhere on screen and there is no "left the window → reset gaze" path. We
  // map the global point into canvas-local pixel coords; out-of-window points
  // land beyond the canvas bounds, which model.focus clamps to a max gaze in
  // that direction. Coalesce into at most one model.focus() per frame via rAF.
  const canvas = app.view as HTMLCanvasElement;
  let pendingFocus: { x: number; y: number } | null = null;
  let focusRaf = 0;
  const flushFocus = (): void => {
    focusRaf = 0;
    const p = pendingFocus;
    pendingFocus = null;
    if (p && currentModel) currentModel.focus(p.x, p.y);
  };
  const onScreenCursor = (cx: number, cy: number, wx: number, wy: number): void => {
    const r = canvas.getBoundingClientRect();
    pendingFocus = { x: cx - wx - r.left, y: cy - wy - r.top };
    if (!focusRaf) focusRaf = requestAnimationFrame(flushFocus);
  };
  const offCursor = window.lucky.events.on('cursor:screen', (payload) => {
    const d = payload as { cx: number; cy: number; wx: number; wy: number };
    onScreenCursor(d.cx, d.cy, d.wx, d.wy);
  });

  let currentModel: RuntimeModel | null = null;
  let idleEnabled = true;

  // Defaults only used until the React layer pushes the persona's
  // live2d_config (always happens before any reaction / lip-sync fires).
  // Only lip-sync param + idle motion groups are renderer-driven; eye blink
  // / breath / mouse tracking / physics are runtime-driven.
  let lipSyncParam = '';
  let idleMotionGroups: string[] = [];
  // Expression names to register with the runtime. Models with no
  // Expressions in model3.json ship an empty list, so without registering
  // these, model.expression(name) is a no-op. Registered at load (and
  // re-registered when the config changes) by registerExpressions().
  let expressionNames: string[] = [];
  // Re-publish on demand: a flyout may mount AFTER a publish already
  // fired (model loaded before flyout was opened) and miss the data.
  // Listening on live2d:request-model-info lets the pet renderer answer
  // when asked. Returns the currently loaded model's vocab, or empty
  // arrays if no model is mounted.
  function publishCurrentModel(): void {
    const motions = readMotionGroups();
    const expressions = readExpressions();
    const payload = { motions, expressions };
    try {
      window.lucky.live2d.publishModel(payload);
    } catch {
      /* renderer without publishModel */
    }
    try {
      window.lucky.events.emit('live2d:model-info', payload);
    } catch {
      /* no-op */
    }
  }
  if (typeof window !== 'undefined' && window.lucky?.events?.on) {
    window.lucky.events.on('live2d:request-model-info', () => publishCurrentModel());
    // Also listen for local CustomEvent (same-window request from flyout/persona modal).
    window.addEventListener('lucky:live2d:request-model-info', () => publishCurrentModel());
  }

  // Mirror of the SDK expression queue (just the names, in enqueue order) —
  // drives the undo stack and lets restoreLastExpressionStack know what to
  // re-enqueue. Reset on model swap and on resetExpressionStack.
  const stackMirror: string[] = [];
  // Snapshots of `stackMirror` taken right before each `mode: 'stack'`
  // setExpression; pop the most recent one for restore. Reset mode never
  // pushes here (it replaces).
  const stackHistory: string[][] = [];
  // Serial promise chain — SDK's ExpressionManager has a single-slot
  // `reserveExpressionIndex` that cancels any in-flight load when a new
  // setExpression enters. Concurrent calls (click handler stacking N names
  // in a for-loop, restore re-enqueueing M) would otherwise have all but
  // the last fail silently. Every setExpression / restore chains on.
  let setExprChain: Promise<void> = Promise.resolve();
  // Track which ExpressionManagers already have diagnostic listeners bound,
  // so re-registering expressions (on config change) doesn't stack duplicate
  // listeners on the same instance.
  const expListenersBound = new WeakSet<object>();

  /** Read every motion group the loaded model declares. Tries every
   *  known location pixi-live2d-display stores them — cubism4 settings,
   *  motion-manager settings, the manager's own definitions /
   *  motionGroups (post-load). Empty until the first loadModel()
   *  resolves and a group registry exists. */
  function readMotionGroups(): string[] {
    try {
      const m = currentModel as unknown as {
        internalModel?: {
          settings?: { motions?: Record<string, unknown> };
          motionManager?: {
            settings?: { motions?: Record<string, unknown> };
            definitions?: Record<string, unknown> | unknown[];
            motionGroups?: Record<string, unknown>;
          };
        };
      } | null;
      const im = m?.internalModel;
      const mm = im?.motionManager;
      const candidates: Array<Record<string, unknown> | undefined> = [
        im?.settings?.motions,
        mm?.settings?.motions,
        mm && (mm.definitions as Record<string, unknown> | undefined),
        mm?.motionGroups as Record<string, unknown> | undefined,
      ];
      for (const raw of candidates) {
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length > 0) {
          // Filter out empty-string keys (Live2D default/unnamed group with no files).
          const keys = Object.keys(raw).filter((k) => k.length > 0);
          if (keys.length > 0) return keys;
        }
      }
      return [];
    } catch (e) {
      console.warn('[stage] readMotionGroups threw', e);
      return [];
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
      )?.motionManager?.expressionManager;
      if (em?.definitions && em.definitions.length > 0) {
        return em.definitions.map((d) => d.Name ?? '').filter((n) => n.length > 0);
      }
    } catch {
      /* ignore */
    }
    // Fall back to persona config.
    if (expressionNames.length > 0) return [...expressionNames];
    // Last resort: read expressions from the model's own settings (model3.json).
    try {
      const settings = currentModel?.internalModel?.settings as { expressions?: Array<{ Name?: string }> } | undefined;
      if (settings?.expressions && settings.expressions.length > 0) {
        return settings.expressions.map((e) => e.Name ?? '').filter((n) => n.length > 0);
      }
    } catch {
      /* ignore */
    }
    return [];
  }

  function fitModel(m: RuntimeModel): { scale: number } | null {
    const sw = app.screen.width;
    const sh = app.screen.height;
    if (sw === 0 || sh === 0) return null;

    // The .internalModel / .coreModel accessors are typed on
    // Cubism4InternalModel, so this no longer needs `as unknown as`.
    const internal = m.internalModel;
    let iw = 0;
    let ih = 0;
    // getLocalBounds lives on the public PIXI Container — typed.
    try {
      const b = m.getLocalBounds();
      if (b.width > 0 && b.height > 0) {
        iw = b.width;
        ih = b.height;
      }
    } catch {
      // ignore
    }
    if (iw === 0 || ih === 0) {
      // Cubism4InternalModel exposes typed width/height (readonly number).
      iw = m.width || internal.width || 4096;
      ih = m.height || internal.height || 4096;
    }
    if (iw === 0 || ih === 0) return null;

    const scale = Math.min(sw / iw, sh / ih) * MODEL_FIT_SCALE;
    m.scale.set(scale);
    m.anchor.set(0.5, 0.5);
    m.x = sw / 2;
    m.y = sh / 2;
    return { scale };
  }

  // Typed core accessor — Cubism4InternalModel.coreModel is the CubismModel
  // wrapper that exposes setParameterValueById / getParameterValueById.
  // The d.ts only types it as `object`, so we bridge once with a narrow
  // interface instead of re-casting at every call site.
  function getCore(): {
    setParameterValueById?: (id: string, v: number) => void;
    getParameterValueById?: (id: string) => number;
  } | null {
    const internal = currentModel?.internalModel;
    if (!internal) return null;
    return internal.coreModel as unknown as {
      setParameterValueById?: (id: string, v: number) => void;
      getParameterValueById?: (id: string) => number;
    };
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
  function registerExpressions(m: RuntimeModel, names: string[]): void {
    try {
      const internalModel = m.internalModel;
      const mm: MotionManager | undefined = internalModel.motionManager;
      if (!mm) return;
      // settings.json's expressions array — typed as `unknown[]` on the
      // abstract ModelSettings; Cubism4 narrows it to CubismSpec.Expression[].
      const settings = internalModel.settings as { expressions?: unknown };
      const defs: RuntimeExpressionDef[] = names.map((n) => ({ Name: n, File: `${n}.exp3.json` }));
      if (settings) settings.expressions = defs;
      // Create the manager the runtime skipped when model3.json had no
      // Expressions. The constructor builds definitions from settings, and we
      // overwrite them right after to guarantee they match `names` regardless.
      if (!mm.expressionManager) {
        mm.expressionManager = new Cubism4ExpressionManager(settings as never) as NonNullable<
          typeof mm.expressionManager
        >;
      }
      const em: ExpressionManager = mm.expressionManager as ExpressionManager;
      // `definitions` is declared `readonly` on the abstract ExpressionManager,
      // but the Cubism 4 implementation mutates its own array field on
      // construction; we follow the same pattern (overwrite the array contents
      // rather than reassigning the field, which TS would reject as readonly).
      const typedDefs = defs as unknown as typeof em.definitions;
      (em as unknown as { definitions: typeof typedDefs }).definitions = typedDefs;
      // Bind the diagnostic listeners once per ExpressionManager.
      if (!expListenersBound.has(em)) {
        expListenersBound.add(em);
        (em as unknown as EmitterLike).on?.('expressionLoaded', (index: number) => {
          const def = em.definitions[index] as RuntimeExpressionDef | undefined;
          console.log('[exp] loaded name=' + def?.Name + ' index=' + index);
        });
        (em as unknown as EmitterLike).on?.('expressionLoadError', (index: number, e: unknown) => {
          const def = em.definitions[index] as RuntimeExpressionDef | undefined;
          console.warn('[exp] FAILED name=' + def?.Name + ' index=' + index, e);
        });
      }
    } catch (e) {
      console.warn('[exp] registerExpressions error', e);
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
      console.warn('[stage] setExpression: no model loaded, dropping', name);
      return;
    }
    let em: ExpressionManager | undefined;
    try {
      em = currentModel.internalModel.motionManager.expressionManager ?? undefined;
    } catch (e) {
      console.warn('[stage] setExpression: internal accessor threw', e);
      return;
    }
    if (!em?.setExpression) {
      console.warn('[stage] setExpression: expressionManager.setExpression unavailable');
      return;
    }
    const defs = (em.definitions ?? []) as RuntimeExpressionDef[];
    if (file && !defs.some((definition) => definition.Name === name)) {
      const next = [...defs, { Name: name, File: file }] as unknown as typeof em.definitions;
      (em as unknown as { definitions: typeof next }).definitions = next;
    }
    try {
      const ret = em.setExpression(name);
      if (mode === 'stack') {
        // Snapshot the stack BEFORE the SDK enqueues the new motion; the
        // restore step rolls back to this point. push happens before await
        // so the order is the exact reverse of undo.
        stackHistory.push([...stackMirror]);
        const ok = await Promise.resolve(ret);
        if (!ok) {
          // load failed or deduped — revert the snapshot we just pushed.
          stackHistory.pop();
          return;
        }
        // Undo SDK's auto fade-out trigger on every prior entry so the
        // whole stack stays at weight=1. The new motion still fades in
        // per its .exp3.json FadeInTime, and overlapping params
        // accumulate per the model's own Blend (Add / Multiply /
        // Overwrite) rules. No new blend logic — we just suppress the
        // SDK's replace behavior at enqueue time.
        const qm = (
          em as unknown as {
            queueManager?: { _motions?: Array<{ _endTimeSeconds?: number; _isTriggeredFadeOut?: boolean }> };
          }
        ).queueManager;
        const motions = qm?._motions;
        if (motions) {
          for (let i = 0; i < motions.length - 1; i++) {
            motions[i]._endTimeSeconds = -1;
            motions[i]._isTriggeredFadeOut = false;
          }
          stackMirror.push(name);
          console.log(
            '[stage] setExpression name=' +
              name +
              ' mode=stack queued=' +
              motions.length +
              ' history=' +
              stackHistory.length
          );
        }
        return;
      }
      const ok = await Promise.resolve(ret);
      console.log('[stage] setExpression name=' + name + ' mode=replace applied=' + ok);
    } catch (e) {
      console.warn('[stage] setExpression failed for', name, e);
    }
  }

  // Resize only the PIXI renderer when the container actually changes size.
  // ResizeObserver can fire several times for the same size, and each
  // app.renderer.resize() clears the canvas — redundant calls were a
  // source of flicker during drags (the window emits spurious resize events
  // while moving on Windows).
  let lastRW = 0;
  let lastRH = 0;
  const ro = new ResizeObserver(() => {
    const ww = container.clientWidth;
    const hh = container.clientHeight;
    if (ww > 0 && hh > 0 && (ww !== lastRW || hh !== lastRH)) {
      lastRW = ww;
      lastRH = hh;
      app.renderer.resize(ww, hh);
    }
  });
  ro.observe(container);

  return {
    async loadModel(modelUrl: string): Promise<RuntimeModel> {
      if (currentModel) {
        try {
          // Live2DModel extends PIXI.Container (DisplayObject) — addChild/
          // removeChild accept it directly without a cast.
          app.stage.removeChild(currentModel);
          currentModel.destroy();
        } catch {
          // ignore
        }
        currentModel = null;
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
      })) as unknown as RuntimeModel;
      console.log('[stage] model loaded; size =', model.width, 'x', model.height);
      fitModel(model);
      app.stage.addChild(model);
      currentModel = model;
      // Register config expressions so model.expression(name) resolves. Safe
      // if expressionNames is still empty.
      registerExpressions(currentModel, expressionNames);
      // Publish the live motion + expression lists to main so any open
      // flyout (motion/exp picker) re-renders with the new model's vocab.
      // Done after registerExpressions so the expression manager's
      // definitions are populated when listExpressions reads them.
      publishCurrentModel();
      // Re-fit next frame — by then PIXI has computed mesh bounds so
      // getLocalBounds() returns the real model size.
      requestAnimationFrame(() => {
        if (currentModel === model) {
          fitModel(currentModel);
          currentModel._baseScale = currentModel.scale.x;
        }
      });
      // Try idle motion groups from persona config (skip if model has none).
      for (const g of idleMotionGroups) {
        try {
          await currentModel.motion(g);
          break;
        } catch {
          // group doesn't exist in this model, try next
        }
      }
      // Re-fit in case container was 0×0 at first call
      const ww = container.clientWidth;
      const hh = container.clientHeight;
      if (ww > 0 && hh > 0) {
        app.renderer.resize(ww, hh);
        fitModel(currentModel);
      }
      return model;
    },
    unloadModel(): void {
      if (currentModel) {
        try {
          app.stage.removeChild(currentModel);
          currentModel.destroy();
        } catch {
          // ignore
        }
        currentModel = null;
      }
    },
    setMouthOpen(value: number): void {
      const core = getCore();
      if (!core?.setParameterValueById || !lipSyncParam) return;
      try {
        core.setParameterValueById(lipSyncParam, Math.max(0, Math.min(1, value)));
      } catch {
        // parameter may not exist on this model
      }
    },
    setLive2DConfig(cfg): void {
      // Guard against calls after destroy() (e.g. persona-store update
      // landing during unmount) — currentModel is null and re-registering
      // would re-init the destroyed manager. The next load picks up the
      // new config on its own.
      if (!currentModel) {
        lipSyncParam = cfg.lipSyncParam;
        idleMotionGroups = cfg.idleMotionGroups;
        expressionNames = cfg.expressionNames;
        return;
      }
      lipSyncParam = cfg.lipSyncParam;
      idleMotionGroups = cfg.idleMotionGroups;
      expressionNames = cfg.expressionNames;
      // (Re)register expressions now if the model is loaded; otherwise
      // loadModel() registers them once it resolves.
      registerExpressions(currentModel, expressionNames);
    },
    setParam(paramId: string, value: number): void {
      const core = getCore();
      if (!core?.setParameterValueById) return;
      try {
        core.setParameterValueById(paramId, value);
      } catch {
        // ignore
      }
    },
    getParam(paramId: string): number {
      const core = getCore();
      if (!core?.getParameterValueById) return 0;
      try {
        return core.getParameterValueById(paramId) ?? 0;
      } catch {
        return 0;
      }
    },
    blipParams(params: string[], value: number, durationMs: number): void {
      const core = getCore();
      if (!core?.setParameterValueById) return;
      // Snapshot each param's current value, then push it to `value`.
      const originals = params.map((id) => {
        let orig = 0;
        try {
          orig = core.getParameterValueById?.(id) ?? 0;
        } catch {
          // param may not exist
        }
        try {
          core.setParameterValueById?.(id, value);
        } catch {
          // param may not exist
        }
        return orig;
      });
      if (durationMs > 0) {
        // Restore each param to its pre-click value after the hold. The core
        // ref is captured; if the model unloads before the timeout fires,
        // the calls are no-ops (caught).
        setTimeout(() => {
          params.forEach((id, i) => {
            try {
              core.setParameterValueById?.(id, originals[i]);
            } catch {
              // ignore
            }
          });
        }, durationMs);
      }
    },
    setRotation(rad: number): void {
      // Cubism4InternalModel inherits from PIXI.Container, so `rotation` is
      // the standard Container rotation (radians). Narrow bridge cast —
      // d.ts only models a subset of the runtime surface.
      const internal = currentModel?.internalModel as unknown as { rotation?: number } | undefined;
      if (internal) internal.rotation = rad;
    },
    centerFocus(): void {
      // Cancel any queued edge-point focus so it can't flush next frame and
      // override the reset; then drive focus to (0,0). The runtime's
      // FocusController lerps toward the target, so this is a spring — not a
      // snap to center.
      if (focusRaf) {
        cancelAnimationFrame(focusRaf);
        focusRaf = 0;
      }
      pendingFocus = null;
      if (currentModel) currentModel.focus(0, 0);
    },
    setExpression(name: string, opts?: { mode?: 'replace' | 'stack'; file?: string }): void {
      const mode = opts?.mode ?? 'replace';
      // Chain onto the serial queue. Externally fire-and-forget (signature
      // is `void` for tool bodies and click handlers); internally each call
      // awaits the previous one. The chain never throws — doSetExpression
      // catches its own errors so a bad name doesn't poison the chain.
      setExprChain = setExprChain
        .then(() => doSetExpression(name, mode, opts?.file))
        .catch((e) => {
          console.warn('[stage] setExpression chain caught', e);
        });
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
      stackMirror.length = 0;
      stackHistory.length = 0;
      if (!currentModel) return;
      setExprChain = setExprChain
        .then(async () => {
          const em = currentModel!.internalModel.motionManager.expressionManager as
            { stopAllExpressions?: () => void } | undefined;
          try {
            em?.stopAllExpressions?.();
          } catch {
            // ignore
          }
        })
        .catch((e) => {
          console.warn('[stage] resetExpressionStack chain caught', e);
        });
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
        console.log('[stage] restoreLastExpressionStack: nothing to undo');
        return;
      }
      stackHistory.pop();
      const poppedName = stackMirror.pop();
      if (!currentModel || !poppedName) return;
      const em = currentModel.internalModel.motionManager.expressionManager as
        { stopAllExpressions?: () => void } | undefined;
      if (!em) return;
      const qm = (em as unknown as { queueManager?: { _motions?: Array<{ _motion?: unknown; release?: () => void }> } })
        .queueManager;
      const motions = qm?._motions;
      if (!motions || motions.length === 0) return;
      const last = motions[motions.length - 1];
      try {
        last?.release?.();
      } catch {
        /* ignore */
      }
      motions.splice(motions.length - 1, 1);
      console.log('[stage] restoreLastExpressionStack: dropped ' + poppedName + ' (queue now ' + motions.length + ')');
    },
    getStackedExpressionCount(): number {
      return stackMirror.length;
    },
    getExpressionHistoryDepth(): number {
      return stackHistory.length;
    },
    playMotion(group: string, index?: number): boolean {
      if (!currentModel) return false;
      try {
        void currentModel.motion(group, index);
        return true;
      } catch {
        return false;
      }
    },
    hitTestPart(worldX: number, worldY: number): string[] {
      const m = currentModel;
      if (!m) return [];
      // Use the public typed surface where available; fall back to the raw
      // core model only for the part hierarchy (not exposed in d.ts).
      const internal = m.internalModel;
      const toModelPosition = m.toModelPosition.bind(m) as (p: Point, r: Point) => Point;
      if (!internal || typeof internal.getDrawableBounds !== 'function') {
        console.warn('[hitTest] API missing on runtime → click can never resolve a part');
        return [];
      }
      // PIXI world coords → model canvas space.
      const p = toModelPosition({ x: worldX, y: worldY } as Point, { x: 0, y: 0 } as Point);
      const ids: string[] = internal.getDrawableIDs();
      const count = ids.length;
      // Pick the topmost drawable under the cursor. The renderer draws drawables
      // in descending index order, so the highest index among hits is the one
      // the user visually clicked.
      let bestIdx = -1;
      const tmp = { x: 0, y: 0, width: 0, height: 0 };
      for (let i = 0; i < count; i++) {
        const b = internal.getDrawableBounds(i, tmp);
        if (p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height) {
          if (i > bestIdx) bestIdx = i;
        }
      }
      // bestIdx=-1 means the click missed every drawable → caller sees [] and
      // does nothing (no random fallback).
      if (bestIdx < 0) return [];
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
              drawables?: { parentPartIndices?: Int32Array | number[] };
              parts?: { ids?: string[]; parentPartIndices?: Int32Array | number[] };
            };
          };
        }
      ).coreModel?._model;
      const drawParents = raw?.drawables?.parentPartIndices;
      const partIds = raw?.parts?.ids;
      const partParents = raw?.parts?.parentPartIndices;
      if (drawParents && partIds) {
        const startPartIdx = drawParents[bestIdx];
        if (Number.isInteger(startPartIdx) && startPartIdx >= 0 && startPartIdx < partIds.length) {
          const chain: string[] = [];
          // Walk parent → grandparent → … up to the root (parent idx = -1).
          // Hard cap at partIds.length defends against a malformed model that
          // declares a cycle (would loop forever otherwise).
          let pi: number = startPartIdx;
          const seen = new Set<number>();
          while (Number.isInteger(pi) && pi >= 0 && pi < partIds.length) {
            if (seen.has(pi)) break;
            seen.add(pi);
            const id = partIds[pi];
            if (id) chain.push(id);
            if (!partParents) break;
            const next = partParents[pi];
            if (!Number.isInteger(next) || next < 0 || next >= partIds.length) break;
            pi = next;
          }
          if (chain.length > 0) {
            console.log('[hitTest] ancestor chain (leaf->root)=' + JSON.stringify(chain));
            return chain;
          }
        }
      }
      // Fallback: just the drawable id. Caller treats this as a leaf with no
      // parents, so a configured clickActions[drawableId] still works.
      const fallback = ids[bestIdx];
      if (fallback) {
        return [fallback];
      }
      return [];
    },
    setIdleEnabled(enabled: boolean): void {
      idleEnabled = enabled;
    },
    isIdleEnabled(): boolean {
      return idleEnabled;
    },
    getCurrentModel(): Live2DModel | null {
      return currentModel;
    },
    listMotionGroups(): string[] {
      return readMotionGroups();
    },
    listExpressions(): string[] {
      return readExpressions();
    },
    listParts(): Array<{ id: string; parent: string | null; x: number; y: number; w: number; h: number }> {
      // Walk every drawable, resolve its parent Part chain, return the
      // leaf-level drawable + parent + screen-space bounding rect. Callers
      // (click-action picker) show a dropdown of these + a thumbnail that
      // highlights the part's location on the rendered model.
      const m = currentModel as unknown as {
        internalModel?: {
          getDrawableIDs: () => string[];
          getDrawableBounds: (
            i: number,
            out: { x: number; y: number; width: number; height: number }
          ) => { x: number; y: number; width: number; height: number };
        };
      } | null;
      try {
        const im = m?.internalModel;
        if (!im || typeof im.getDrawableIDs !== 'function') return [];
        const ids = im.getDrawableIDs();
        const tmp = { x: 0, y: 0, width: 0, height: 0 };
        const out: Array<{ id: string; parent: string | null; x: number; y: number; w: number; h: number }> = [];
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          if (!id) continue;
          try {
            const b = im.getDrawableBounds(i, tmp);
            out.push({ id, parent: null, x: b.x, y: b.y, w: b.width, h: b.height });
          } catch {
            /* skip drawables that fail to measure */
          }
        }
        return out;
      } catch {
        return [];
      }
    },
    destroy(): void {
      offCursor();
      ro.disconnect();
      if (focusRaf) cancelAnimationFrame(focusRaf);
      // Detach the model WITHOUT destroying it — previews of the same
      // model URL share textures through PIXI's global cache, and
      // destroying them here blanks a sibling preview (white canvas
      // after closing the persona editor's fullscreen overlay). The
      // texture set stays in the cache until its last reference goes
      // away with the page / next app destroy.
      if (currentModel) {
        try {
          app.stage.removeChild(currentModel);
        } catch {
          // ignore
        }
      }
      // children:false — the detached model must not be destroyed by
      // stage.destroy's child sweep.
      app.destroy(true, { children: false });
    },
  };
}
