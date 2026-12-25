import { useCallback, useEffect, useRef } from 'react'
import type { Settings, Persona } from '@lucky/contracts/types.js'
import { useStores } from './context'
import type { ChatAction } from './chat-store'
import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { live2dModelUrl } from '@lucky/client-runtime/apis/live2d.js'
import { listLive2dModels } from '@lucky/client-runtime/apis/live2d.js'
import { currentPersona, listPersonas } from '@lucky/client-runtime/apis/personas.js'
import { invalidateSettingsCache } from '@lucky/client-runtime/apis/base.js'
import { getSettings, setActiveSession, subscribeClientSettings } from '@lucky/client-runtime/stores/index.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import createLog from '@lucky/client-runtime/logging.js'

const log = createLog('init')

const INIT_TIMEOUT_MS = 10_000

/** Gap between persona re-pulls while the backend's session fold is still
 *  cold — `serve` binds the HTTP port before the dsh phase materializes
 *  sessions, so the first reads after boot come back empty. */
const PERSONA_RETRY_MS = 400

/** Pull every persisted TTS field out of a settings patch and push it into
 *  chat state. Chat state is the runtime cache the pet window's TTS playback
 *  reads from; settings is the source of truth on disk. Called on initial
 *  load and on every settings:updated broadcast. */
function syncTtsToChat(s: Partial<Settings>, chat: React.Dispatch<ChatAction>): void {
  if (s.ttsEnabled !== undefined) chat({ type: 'set-tts-enabled', enabled: s.ttsEnabled })
  if (s.autoPlayTTS !== undefined) chat({ type: 'set-auto-play', enabled: s.autoPlayTTS })
  if (s.ttsVolume !== undefined) chat({ type: 'set-tts-volume', volume: s.ttsVolume })
  if (s.ttsSpeed !== undefined) chat({ type: 'set-tts-speed', speed: s.ttsSpeed })
}

export function useInit() {
  const { ui: uiStore, personas: personasStore, chat: chatStore, health: healthStore } = useStores()
  const [, dispatchUI] = uiStore
  const [personasState, dispatchPersonas] = personasStore
  const chat = chatStore[1]
  const [health] = healthStore

  // Latch for the backend-online refetch: true once a resolved `live` health
  // state has been seen, so the refetch fires only on the offline->live edge.
  const prevLiveRef = useRef(false)

  /** Fetch the personas / current / models triple and dispatch into the store.
   *  The readiness edge below is its only caller, so a window that opens before
   *  `lucky serve` answers asks it nothing until the probe flips live. `silent`
   *  skips the loading spinner so a re-pull doesn't flash a skeleton. */
  const loadPersonasTriple = useCallback(
    async (isCancelled: () => boolean, silent = false): Promise<Persona | null> => {
      if (!silent) dispatchPersonas({ type: 'set-loading', loading: true })
      try {
        const [list, models] = await Promise.all([listPersonas(), listLive2dModels()])
        if (isCancelled()) return null
        // Resolve the bound persona before dispatching: the readiness effect
        // is keyed on the personas list, so a dispatch here re-renders and
        // cancels this flow mid-await — the list would paint with no persona.
        const current = await currentPersona(list)
        if (isCancelled()) return null
        dispatchPersonas({ type: 'set-list', list })
        dispatchPersonas({ type: 'set-models', models })
        if (current) dispatchPersonas({ type: 'set-current', persona: current, hasModel: null })
        if (current) {
          // The stage resolves `live2d_model` first; probing the persona id
          // instead reported "no model" for every persona bound to a model
          // stored under another directory.
          const modelId = current.live2d_model || current.id
          void live2dModelUrl(modelId).then((url) => {
            if (!isCancelled()) dispatchPersonas({ type: 'set-has-model', hasModel: url !== null })
          }).catch(() => {
            if (!isCancelled()) dispatchPersonas({ type: 'set-has-model', hasModel: false })
          })
        }
        return current
      } finally {
        if (!silent && !isCancelled()) dispatchPersonas({ type: 'set-loading', loading: false })
      }
    },
    [dispatchPersonas],
  )

  useEffect(() => {
    let cancelled = false
    /** Opaque read — the cleanup closure flips the flag outside this flow. */
    const isCancelled = (): boolean => cancelled

    // No watchdog here: the persona read this window waits on starts on the
    // readiness edge below, so a backend still booting is not a failed load.
    // That edge owns the deadline (and reports it) once the read is running.
    void (async () => {
      try {
        // No bridge check: a browser has no shell, and every value this flow
        // reads — personas, models, the active session — comes from the
        // backend over HTTP.
        log.debug('start')

        const settings = await getSettings()
        log.debug({ settings }, 'settings loaded')
        if (isCancelled()) return
        dispatchUI({ type: 'set-settings', settings })
        // Seed the in-memory chat TTS cache from the persisted values so
        // the pet window plays with whatever the user last set.
        syncTtsToChat(settings, chat)
        // Backend-owned reads are not started here: the readiness dot's first
        // `live` edge below loads the persona triple, so nothing is asked of a
        // backend that has not answered yet.
      } catch (e) {
        if (isCancelled()) return
        const msg = errorMessage(e) || String(e)
        log.error({ err: e }, 'failed')
        dispatchUI({ type: 'set-init-error', error: msg })
        // Nothing will start the persona read now, so settle the skeleton
        // rather than leave it pending forever.
        dispatchPersonas({ type: 'set-loading', loading: false })
      }
    })()

    // Persona and config edits arrive over the server-event WebSocket, which
    // carries the backend's own bus. The routes that write a persona, the
    // config watcher and the persona file watcher all announce there, so a
    // window sees an edit whoever made it — this process, an agent's tool call,
    // or a hand edit on disk — without a watcher of its own. One reconnect loop
    // covers every window that mounts the stores, the console and flyouts
    // included; the frame carries no sessionId, so the bridge broadcasts it.
    const offEvents = connectEvents(
      (event, payload) => {
        // A rebuilt web bundle: this document is stale (vite's asset names are
        // content-hashed), so the window reloads onto the new build. The same
        // signal dsh's host broadcasts after a rebuild; the poll lives
        // server-side (`web-build-watch.ts`).
        if (event === 'dev.rebuilt') {
          window.location.reload()
          return
        }
        // Both carry the same instruction: re-read. `config.changed` moves the
        // session's persona binding (it lives in config.json), `personas.changed`
        // moves the files themselves, and `session.active-changed` moves which
        // session this window follows — which every panel reads off `settings`,
        // so that one re-reads the settings, not just the persona triple.
        if (event === 'session.active-changed') {
          // The event carries the new id, and the list route folds every
          // session's transcript — so the id is taken from the event rather
          // than read back, which is what made a switch cost seconds.
          const { sessionId } = (payload ?? {}) as { sessionId?: unknown }
          if (typeof sessionId === 'string') setActiveSession(sessionId)
          else invalidateSettingsCache()
          void getSettings().then((settings) => {
            if (cancelled) return
            dispatchUI({ type: 'set-settings', settings })
            // The shell keeps its own record of the active session for its IPC
            // paths. The backend's flag is the authority, so a bind made in
            // another window — a browser tab included — is written back to it.
            if (shell !== null) void shell.settings.update({ sessionId: settings.sessionId })
          })
        }
        if (event === 'personas.changed' || event === 'config.changed' || event === 'session.active-changed') {
          void loadPersonasTriple(() => cancelled, true)
        }
      },
      // The socket reconnects on its own; a dropped connection is not a
      // persona failure and must not surface as one.
      () => undefined,
    )


    // Re-derive uiState from each settings:updated broadcast so controlled
    // inputs reflect the saved value live, without closing + reopening the
    // window. The payload carries the host's own copy of preferences this
    // store owns — the store's view is the authoritative one, so it is read
    // rather than the payload. TTS fields are re-pushed so the pet window's
    // playback and any open TTS flyout stay in sync with the persisted values.
    const offSettings = onShellEvent('settings:updated', () => {
      if (cancelled) return
      void getSettings().then((settings) => {
        if (cancelled) return
        dispatchUI({ type: 'set-settings', settings })
        syncTtsToChat(settings, chat)
      })
    })

    // …and the same re-read for a write that never reaches the host: the
    // preferences this store owns are written to this origin's storage by the
    // panel that edits them (and by a sibling window of the same origin), so
    // the store's own notification is what tells a controlled input to read
    // the value it just saved. Without it the write lands and the panel keeps
    // rendering the old list.
    const offClient = subscribeClientSettings(() => {
      if (cancelled) return
      void getSettings().then((settings) => {
        if (cancelled) return
        dispatchUI({ type: 'set-settings', settings })
        syncTtsToChat(settings, chat)
      })
    })

    return () => {
      cancelled = true
      offEvents()
      offSettings()
      offClient()
    }
  }, [dispatchUI, dispatchPersonas, chat, loadPersonasTriple])

  // Backend-owned reads load on the readiness dot's offline→ready edge. The
  // persona/model reads are file-backed HTTP, available as soon as the backend
  // answers — `degraded` (the agent still booting) is enough, which is what
  // lets the pet window and the character page paint before the dsh phase
  // settles. Session reads keep their own `hostReady` gate. `probing` is
  // transient and ignored; the health hook no longer re-enters it on a
  // reconnect, so a steady ready state never tears down a load in flight.
  useEffect(() => {
    if (health.state === 'probing') return
    const ready = health.state === 'live' || health.state === 'degraded'
    const wasReady = prevLiveRef.current
    prevLiveRef.current = ready
    if (!ready || wasReady || personasState.list.length > 0) return
    let cancelled = false
    const deadline = Date.now() + INIT_TIMEOUT_MS
    void (async () => {
      const isCancelled = (): boolean => cancelled
      let persona = await loadPersonasTriple(isCancelled)
      while (!isCancelled() && !persona && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, PERSONA_RETRY_MS))
        if (isCancelled()) return
        persona = await loadPersonasTriple(isCancelled, true)
      }
      if (isCancelled()) return
      if (persona) {
        log.info('done')
        return
      }
      // The backend answered and the read was retried to its deadline: the
      // persona really is missing, so say so instead of leaving the skeleton.
      const msg = `初始化超时：persona 未在 ${INIT_TIMEOUT_MS / 1000}s 内加载（详见日志）`
      log.error({ ms: INIT_TIMEOUT_MS }, 'persona load timed out')
      dispatchUI({ type: 'set-init-error', error: msg })
      dispatchPersonas({ type: 'set-loading', loading: false })
    })()
    return () => {
      cancelled = true
    }
    // `personasState.list` is deliberately not a dependency: the load started
    // here populates it, and a list update must not cancel the flow mid-await.
  }, [health.state, loadPersonasTriple, dispatchUI, dispatchPersonas])
}
