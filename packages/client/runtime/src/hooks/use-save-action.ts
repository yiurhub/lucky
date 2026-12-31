// Shared phase machine for modal save flows (idle → saving → success
// | error). The modal chrome (FormModal) renders the phase: busy
// confirm button, status line, inline error. Min hold times: localhost
// saves complete in ~50ms which is below the eye's registration
// threshold, so the `saving` phase stretches to stay perceptible.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { InspectorSealState } from '@lucky/client-runtime/core/inspector-seal.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'

export type { InspectorSealState }

export type SavePhase = 'idle' | 'saving' | 'success' | 'error'

export interface UseSaveActionOptions<T> {
  /** The async action to run when `submit()` is called. Throw to land
   *  on `error` phase — the thrown message is surfaced as `error`. */
  action: () => Promise<T>
  /** Called with the resolved value on `success`. Use this to update
   *  the parent state, fire a toast, etc. */
  onSuccess?: (value: T) => void | Promise<void>
  /** Called when the modal should auto-close after success. The hook
   *  waits `minSuccessMs` after the success transition so the user
   *  sees the morph before the modal disappears. */
  onComplete?: () => void
  /** Called with the thrown message when `action` rejects. Use this to
   *  fire a toast / external notification; the hook still lands on the
   *  `error` phase and surfaces `error` for inline display. */
  onError?: (msg: string) => void
  /** Optional custom wait after action resolves before 'success'.
   *  When provided, replaces the minSavingMs hold. Use to await a
   *  CSS animation's `animationend` so the saving visual plays through
   *  naturally. */
  awaitSaving?: () => Promise<void>
  /** Optional custom wait after 'success' before onComplete fires.
   *  When provided, replaces the minSuccessMs hold. */
  awaitSuccess?: () => Promise<void>
  /** Min hold time for `saving` (default 700). Ignored if `awaitSaving`
   *  is provided. */
  minSavingMs?: number
  /** Min hold time for `success` (default 800). Ignored if `awaitSuccess`
   *  is provided. */
  minSuccessMs?: number
}

export interface UseSaveActionResult {
  phase: SavePhase
  /** The error message captured from a thrown action. `null` while not
   *  in `error` phase. */
  error: string | null
  /** Trigger the action. Idempotent: calling again during `saving` is a
   *  no-op. */
  submit: () => Promise<void>
  /** Reset to `idle`. Call when the modal re-opens. Pass `force: true`
   *  to override the in-flight success guard — use this only when the
   *  caller knows the prior phase is stale (e.g. modal re-opened after
   *  the previous instance was auto-closed). */
  reset: (force?: boolean) => void
}

const DEFAULT_MIN_SAVING_MS = 700
const DEFAULT_MIN_SUCCESS_MS = 800

export function useSaveAction<T>(opts: UseSaveActionOptions<T>): UseSaveActionResult {
  const {
    action,
    onSuccess,
    onComplete,
    onError,
    awaitSaving,
    awaitSuccess,
    minSavingMs = DEFAULT_MIN_SAVING_MS,
    minSuccessMs = DEFAULT_MIN_SUCCESS_MS,
  } = opts

  const [phase, setPhase] = useState<SavePhase>('idle')
  const [error, setError] = useState<string | null>(null)
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Synchronous mirror of `phase` so the submit gate sees the LATEST
  // value when the caller re-invokes `submit` from inside the same
  // React batch (a double-click on confirm, a repeat keydown Modal
  // doesn't filter). React 18 batches setPhase so all back-to-back
  // invocations would read the pre-save phase from closure and all
  // pass the gate unless we keep a ref updated synchronously.
  const phaseRef = useRef<SavePhase>('idle')
  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  const mountedRef = useRef(true)
  /** Opaque read — the cleanup flips the ref outside React's flow. */
  const isMounted = (): boolean => mountedRef.current
  // Clear any pending auto-close timer on unmount so a stale success
  // can't call onComplete after the modal has torn down.
  useEffect(
    () => () => {
      mountedRef.current = false
      if (successTimerRef.current) clearTimeout(successTimerRef.current)
    },
    [],
  )

  function clearSuccessTimer(): void {
    if (successTimerRef.current) {
      clearTimeout(successTimerRef.current)
      successTimerRef.current = null
    }
  }

  // Mirror `setPhase` into `phaseRef` synchronously so the submit
  // gate above sees the transition immediately, not after the next
  // render. This is the second half of the React-18 batch workaround.
  function commitPhase(next: SavePhase): void {
    phaseRef.current = next
    setPhase(next)
  }

  async function submit(): Promise<void> {
    if (phaseRef.current === 'saving' || phaseRef.current === 'success') return
    phaseRef.current = 'saving'
    clearSuccessTimer()
    setError(null)
    setPhase('saving')
    const t0 = performance.now()
    try {
      const value = await action()
      if (!isMounted()) return
      if (onSuccess) await onSuccess(value)
      if (!isMounted()) return
      if (awaitSaving) {
        await awaitSaving()
      } else {
        const elapsed = performance.now() - t0
        if (elapsed < minSavingMs) {
          await new Promise<void>(resolve => setTimeout(resolve, minSavingMs - elapsed))
        }
      }
      if (!isMounted()) return
      commitPhase('success')
      // Yield to React so the success-state DOM (sparkles, burst ring)
      // is committed before the consumer's awaitSuccess queries it;
      // otherwise querySelector runs before mount → null → instant
      // resolve → modal closes before the animation plays.
      await new Promise<void>(resolve => requestAnimationFrame(() =>{  resolve() }))
      if (!isMounted()) return
      if (onComplete) {
        if (awaitSuccess) {
          await awaitSuccess()
          if (isMounted()) onComplete()
        } else {
          successTimerRef.current = setTimeout(() => {
            successTimerRef.current = null
            if (isMounted()) onComplete()
          }, minSuccessMs)
        }
      }
    } catch (e: unknown) {
      if (!isMounted()) return
      const msg = localizedError(e)
      setError(msg)
      commitPhase('error')
      if (onError) onError(msg)
    }
  }

  function reset(force = false): void {
    // Guard against parent re-renders clobbering an in-flight success
    // animation. Never reset during saving/success, which would flash
    // the form back to idle mid-celebration. `force` opts out of the
    // guard for callers that know the prior phase is stale.
    if (!force && (phaseRef.current === 'saving' || phaseRef.current === 'success')) return
    clearSuccessTimer()
    phaseRef.current = 'idle'
    setPhase('idle')
    setError(null)
  }
  // Stable reset identity — lets consumers add it to `useEffect` deps
  // without the effect re-firing on every render (which would clear
  // the success auto-close timer mid-animation).
  const stableReset = useCallback(reset, [])

  return { phase, error, submit, reset: stableReset }
}

/** Map a save phase onto the wax-seal states (manifest modal). */
export function phaseToSealState(phase: SavePhase, validated: boolean): InspectorSealState {
  if (phase === 'saving') return 'saving'
  if (phase === 'success') return 'dispatched'
  if (phase === 'error') return 'declined'
  return validated ? 'ready' : 'draft'
}
