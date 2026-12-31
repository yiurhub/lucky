// The stage's type surface, kept apart from its implementation. The Live2D
// tools import StageController from here: their file is compiled into the
// host's plugin lib, which has no PIXI, no DOM and no renderer aliases, so a
// type declared beside the implementation could not be resolved there.
import type { Live2DModel, Cubism4InternalModel } from 'pixi-live2d-display'

// Always feed a Cubism 4 model — the loader uses Cubism4ExpressionManager /
// Cubism4InternalModel. Typing the stage model as Live2DModel<Cubism4InternalModel>
// gives typed access to `internalModel.coreModel`, `motionManager`, etc.
// without `as unknown as` chains.
export type RuntimeModel = Live2DModel<Cubism4InternalModel> & { _baseScale?: number }

/** One expression file definition as registered with the expression manager. */
export interface StageExpressionDef {
  name: string
  file: string
}

export interface StageController {
  loadModel(modelUrl: string): Promise<RuntimeModel>
  unloadModel(): void
  /** Draw the current stage synchronously — call right before reading the
   *  canvas, so a stage without `preserveDrawingBuffer` still snapshots. */
  renderNow(): void
  /** Write a 0..1 value to the configured lip-sync Cubism parameter. */
  setMouthOpen(value: number): void
  /** Configure which Cubism param IDs the controller should drive.
   *  Note: only `lipSyncParam` and `idleMotionGroups` — the runtime
   *  owns eye blink / breath / mouse tracking / physics; the renderer
   *  must not configure those. `expressionNames` (or exact `expressions`
   *  name/file definitions when supplied) are registered with the runtime
   *  so `setExpression(name)` can actually load them. */
  setLive2DConfig(cfg: {
    lipSyncParam: string
    idleMotionGroups: string[]
    expressionNames: string[]
    expressions?: StageExpressionDef[]
  }): void
  /** Write to an arbitrary Cubism parameter by ID (used by click reactions). */
  setParam(paramId: string, value: number): void
  /** Read an arbitrary Cubism parameter by ID (for restoring after a reaction). */
  getParam(paramId: string): number
  /** Briefly set each param in `params` to `value`, then restore each to its
   *  pre-call value after `durationMs`. Drives the click "blip" reaction
   *  (e.g. pop ParamMouthOpenY to 0.9 for 280ms). No-op if no model is loaded;
   *  `durationMs` <= 0 leaves the value set (no restore). */
  blipParams(params: string[], value: number, durationMs: number): void
  /** Set the internal rotation (radians) of the Live2D model. */
  setRotation(rad: number): void
  /** Reset the model's gaze/pointing to neutral (screen center). Spring-
   *  physics interpolation, no snap — the runtime's focus controller
   *  lerps current → (0, 0) over its default settling time. Call when
   *  the pointer leaves the window. */
  centerFocus(): void
  /** Trigger a Cubism expression by name.
   *  - `mode: 'replace'` (default): the new expression fades in per its
   *    .exp3.json FadeInTime; previously playing expressions fade out and
   *    are removed from the queue (SDK's default replace behaviour).
   *  - `mode: 'stack'`: the new expression fades in then stays at
   *    weight=1 indefinitely; existing expressions are NOT faded out, so
   *    their param contributions keep accumulating per the SDK's Blend
   *    (Add / Multiply / Overwrite) rules. */
  setExpression(name: string, opts?: { mode?: 'replace' | 'stack'; file?: string }): void
  /** Clear every stacked expression and return to the model's default
   *  parameters. No-op in replace mode (the queue is already one-deep). */
  resetExpressionStack(): void
  /** Undo the last `mode: 'stack'` setExpression — pops the most recent
   *  snapshot of the stack and re-enqueues those expressions, so the
   *  expression that was added last disappears while everything it was
   *  stacked on stays. No-op when there is nothing to undo. */
  restoreLastExpressionStack(): void
  /** Number of currently stacked expressions — drives whether the action
   *  panel shows the "reset stack" button. */
  getStackedExpressionCount(): number
  /** Number of undo steps available — drives whether the action panel
   *  shows the "undo last stack" button. */
  getExpressionHistoryDepth(): number
  /** Play a motion group from the model's built-in animations. Returns
   *  true if playback started (group exists), false otherwise. Unknown
   *  group names are silently ignored — the runtime does not throw. */
  playMotion(group: string, index?: number): boolean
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
  hitTestPart(worldX: number, worldY: number): string[]
  /** Names of every motion group the loaded model actually exposes
   *  (intersected with `expressionNames` style flat list). Empty array
   *  before the first loadModel() resolves. */
  listMotionGroups(): string[]
  /** Names of every registered expression on the loaded model. Empty
   *  before the first loadModel() resolves. */
  listExpressions(): string[]
  /** Every body part / drawable on the loaded model, with display name +
   *  parent part id + current screen-space center. Powers the click-action
   *  picker (so users can pick from the real model, not free-typed ids).
   *  Empty before the first loadModel() resolves. */
  listParts(): Array<{ id: string; parent: string | null; x: number; y: number; w: number; h: number }>
  /** Stop or resume the render ticker. The pet window stays shown while
   *  parked off-screen, so Chromium never backgrounds the page; pausing the
   *  ticker keeps a hidden pet from rendering frames. */
  setPaused(paused: boolean): void
  destroy(): void
  setIdleEnabled(enabled: boolean): void
  isIdleEnabled(): boolean
  getCurrentModel(): Live2DModel | null
}
