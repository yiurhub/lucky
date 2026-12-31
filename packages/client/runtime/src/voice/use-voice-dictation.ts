import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// Offline voice dictation — renderer side. Mic capture lives in
// ./audio-engine (pre-warmed AudioContext + worklet + analyser); this hook
// plumbs the PCM bytes to main — where the registered STT provider owns the
// engine + model cache — and surfaces voice:status + voice:listening state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { startCapture, stopCapture, closeVoiceAudio } from './audio-engine'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { t } from '@lucky/client-runtime/locales.js'

export interface VoiceStatus {
  phase: 'downloading' | 'extracting' | 'loading' | 'ready' | 'error'
  progress?: number
  message?: string
}

export interface UseVoiceDictationOptions {
  /** STT model id; empty selects the active provider's default model. */
  modelId?: string
  /** Hard disable even when supported (ask pending / menu open). */
  disabled: boolean
  /** Surface an error message the caller turns into a toast. */
  onError: (msg: string) => void
}

/** Renderer side of the dictation gate: getUserMedia + AudioWorklet +
 *  16 kHz AudioContext. Chromium satisfies the media side everywhere, so
 *  this mirrors the main-process win32/linux x64 gate. */
export function micSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    // An insecure origin withholds `navigator.mediaDevices` entirely.
    typeof (navigator.mediaDevices as MediaDevices | undefined)?.getUserMedia === 'function' &&
    typeof AudioContext !== 'undefined' &&
    typeof AudioWorkletNode !== 'undefined'
  )
}

export function useVoiceDictation(opts: UseVoiceDictationOptions): {
  supported: boolean
  listening: boolean
  status: VoiceStatus | null
  start(): void
  stop(): void
} {
  const supported = useMemo(() => micSupported(), [])
  const [listening, setListening] = useState(false)
  const [status, setStatus] = useState<VoiceStatus | null>(null)

  // Guard against re-entrant start while the async capture arm is in flight.
  const armingRef = useRef(false)
  // Synchronous "a press is active" mirror of `listening` — a keyup / stop()
  // that lands while startCapture or voice.start is still pending must cancel
  // the attempted session instead of being dropped on the stale state.
  const activeRef = useRef(false)
  const optsRef = useRef(opts)
  optsRef.current = opts

  // Release capture (mic + graph). The warm context survives — only the app
  // unmount effect below closes it.
  const teardown = useCallback((): void => {
    stopCapture()
  }, [])

  const stop = useCallback((): void => {
    if (!activeRef.current) return
    activeRef.current = false
    teardown()
    void shell?.voice.stop()
    setListening(false)
  }, [teardown])

  const start = useCallback(async (): Promise<void> => {
    // Disabled gate: ask pending / menu open / feature off → no-op. The
    // hotkey listener already checks this, but a programmatic start()
    // (e.g. from a future toolbar button) needs the same guard.
    if (optsRef.current.disabled) return
    if (armingRef.current || activeRef.current) return
    armingRef.current = true
    activeRef.current = true
    /** Opaque read — stop() flips the ref while this async arm is awaiting. */
    const stillActive = (): boolean => activeRef.current
    try {
      // Capture arm = getUserMedia + warm-context graph connect. With the
      // idle warm-up already done, the press only pays for getUserMedia.
      await startCapture((buf) => { shell?.voice.audio(buf) })
      // stop() ran while the mic was arming (a quick tap / keyup): tear the
      // just-opened capture down instead of starting a session nobody holds.
      if (!stillActive()) {
        teardown()
        return
      }

      // Optimistically arm — halo + readOnly should appear the instant the
      // hotkey fires, before any main-side work (model load) completes. A
      // failed voice.start() promise is caught here so a missing STT provider
      // surfaces as a toast and rolls the UI back, instead of
      // bubbling up as an unhandled rejection.
      // Reset the error-shown flag for this attempt. The voice:status
      // subscriber will set it again on the first error it sees; if no
      // status arrives before the promise rejects (e.g. supported() threw
      // before any emit), the catch below owns the toast.
      errorShownRef.current = false
      /** Opaque read — the voice:status subscriber sets the ref during the await. */
      const errorWasShown = (): boolean => errorShownRef.current
      setListening(true)
      try {
        await shell?.voice.start({ modelId: optsRef.current.modelId })
      } catch (e) {
        // Stopped while main was still starting: roll back without a toast.
        if (!stillActive()) {
          teardown()
          setListening(false)
          return
        }
        activeRef.current = false
        if (errorWasShown()) {
          // voice:status subscriber already toasted this same failure —
          // just roll back state, don't double-notify the user.
          teardown()
          setListening(false)
          return
        }
        teardown()
        setListening(false)
        const msg = e instanceof Error ? errorMessage(e) : String(e)
        optsRef.current.onError(t('voice.startFailed', { msg }))
      }
    } catch (e) {
      activeRef.current = false
      teardown()
      const msg = e instanceof Error ? errorMessage(e) : String(e)
      // getUserMedia rejection surfaces as "Permission denied" / "NotAllowed".
      optsRef.current.onError(t('voice.micFailed', { msg }))
    } finally {
      armingRef.current = false
    }
  }, [teardown])

  // Engine status from main — model download/load progress + hard errors.
  // Error display (toast) is owned by the caller's voice status effect, so
  // we only update state here. errorShownRef is set on 'error' so the
  // start() rejection catch above (which fires for the same failure on
  // the await chain) skips its own onError — without dedup, a missing
  // voskify shows the same error twice.
  const errorShownRef = useRef(false)
  useEffect(() => {
    if (!supported) return
    return onShellEvent('voice:status', (payload) => {
      const s = payload as VoiceStatus | undefined
      if (!s) return
      setStatus(s)
      if (s.phase === 'error') {
        errorShownRef.current = true
        activeRef.current = false
        teardown()
        setListening(false)
      }
    })
  }, [supported, teardown])

  // Tear down any live capture AND close the warm context on unmount —
  // nothing else in this window reuses it once the app is going away.
  useEffect(
    () => () => {
      activeRef.current = false
      closeVoiceAudio()
      void shell?.voice.stop()
    },
    [],
  )

  return { supported, listening, status, start: () => void start(), stop }
}
