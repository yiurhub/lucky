import { useCallback, useEffect } from 'react'
import type { Settings, Persona } from '@lucky/contracts/types.js'
import { useStores } from './context'
import type { ChatAction } from './chat-store'
import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { t } from '@lucky/client-runtime/locales.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { listLive2dModels } from '@lucky/client-runtime/apis/live2d.js'
import { listPersonas } from '@lucky/client-runtime/apis/personas.js'
import { exportConfig } from '@lucky/client-runtime/apis/config.js'
import { invalidateSettingsCache, windowSessionId } from '@lucky/client-runtime/apis/base.js'
import { personaHasLive2dModel } from '@lucky/live2d/persona-model.js'
import { getSettings, setActiveSession, subscribeClientSettings } from '@lucky/client-runtime/stores/index.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import createLog from '@lucky/client-runtime/logging.js'

const log = createLog('init')

const INIT_TIMEOUT_MS = 10_000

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

/** The followed session's persona from config.json's binding map. Unbound
 *  sessions resolve to the built-in default, the same rule the backend's
 *  `getSessionPersona` applies (a missing bound persona also falls back to it). */
export function resolveBoundPersona(
  list: readonly Persona[],
  bindings: Readonly<Record<string, string>> | undefined,
  sessionId: string,
): Persona | null {
  const id = bindings?.[sessionId] || 'lucky'
  return list.find(p => p.id === id) ?? list.find(p => p.id === 'lucky') ?? null
}

export function useInit() {
  const { ui: uiStore, personas: personasStore, chat: chatStore } = useStores()
  const [, dispatchUI] = uiStore
  const [, dispatchPersonas] = personasStore
  const chat = chatStore[1]

  /** Fetch personas, the installed model list and the bound persona through
   *  file-backed reads (fast as soon as the HTTP listener binds — no health
   *  socket, no dsh session fold to wait on). `silent` skips the loading
   *  spinner so a re-pull doesn't flash a skeleton. A failed read returns null
   *  and leaves `hasModel` untouched so a cold backend never reports "no model". */
  const loadPersonasTriple = useCallback(
    async (isCancelled: () => boolean, silent = false): Promise<Persona | null> => {
      if (!silent) dispatchPersonas({ type: 'set-loading', loading: true })
      try {
        const [list, models, sid, cfg] = await Promise.all([
          listPersonas(),
          listLive2dModels(),
          windowSessionId(),
          exportConfig(),
        ])
        if (isCancelled()) return null
        if (!cfg.ok || list.length === 0) return null
        dispatchPersonas({ type: 'set-list', list })
        dispatchPersonas({ type: 'set-models', models })
        const bindings = (cfg.data as { personas?: Record<string, string> } | null)?.personas
        const current = resolveBoundPersona(list, bindings, sid)
        if (current) {
          dispatchPersonas({
            type: 'set-current',
            persona: current,
            hasModel: personaHasLive2dModel(current, models),
          })
        }
        return current
      } catch {
        return null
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
    let settled = false
    let connectedOnce = false
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const markLoaded = (persona: Persona | null): Persona | null => {
      if (persona !== null && !cancelled && !settled) {
        settled = true
        if (timeoutId !== null) {
          clearTimeout(timeoutId)
          timeoutId = null
        }
        log.info('done')
      }
      return persona
    }
    const refresh = async (silent: boolean): Promise<Persona | null> => {
      const persona = await loadPersonasTriple(isCancelled, silent)
      return markLoaded(persona)
    }

    // One deadline for the initial boot error; cleared as soon as a read lands.
    // No polling: a cold backend is picked up by the event socket's connect
    // edge and the existing push events below.
    timeoutId = setTimeout(() => {
      if (cancelled || settled) return
      timeoutId = null
      const msg = t('init.timeout', { seconds: INIT_TIMEOUT_MS / 1000 })
      log.error({ ms: INIT_TIMEOUT_MS }, 'persona load timed out')
      dispatchUI({ type: 'set-init-error', error: msg })
      dispatchPersonas({ type: 'set-loading', loading: false })
    }, INIT_TIMEOUT_MS)

    // Start the file-backed persona/model reads immediately: an online boot
    // answers on this first read, and a backend that boots behind the window
    // triggers the next read on the event socket's connect edge.
    const initialRefresh = refresh(false)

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
        // All carry the same instruction: re-read. `config.changed` moves the
        // session's persona binding (it lives in config.json), `personas.changed`
        // moves the files themselves, `live2d.changed` moves the installed model
        // tree, and `session.active-changed` moves which session this window
        // follows — which every panel reads off `settings`, so that one re-reads
        // the settings, not just the persona triple.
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
        if (
          event === 'personas.changed'
          || event === 'config.changed'
          || event === 'live2d.changed'
          || event === 'session.active-changed'
        ) {
          void refresh(true)
        }
      },
      // The socket reconnects on its own; a dropped connection is not a
      // persona failure and must not surface as one.
      () => undefined,
      undefined,
      {
        onState: (state) => {
          if (cancelled || state !== 'connected') return
          const reconnect = connectedOnce
          connectedOnce = true
          if (settled && !reconnect) return
          // While the initial read is in flight, let it settle first: a null
          // result means the backend was not up yet, and this connect edge is
          // when the first read can succeed. Later reconnects refresh.
          if (!settled && !reconnect) {
            const pending = initialRefresh
            void pending.then((persona) => {
              if (persona === null && !cancelled && !settled) void refresh(true)
            })
            return
          }
          void refresh(true)
        },
      },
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
      if (timeoutId !== null) clearTimeout(timeoutId)
      offEvents()
      offSettings()
      offClient()
    }
  }, [dispatchUI, dispatchPersonas, chat, loadPersonasTriple])
}
