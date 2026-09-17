import { useCallback, useEffect, useRef } from 'react';
import type { Settings, TtsPreset, Persona } from '@shared/types';
import { defaultTtsBody } from '@shared/types';
import { probeHealth } from '@renderer/core/api-client';
import { useStores } from './context';
import type { ChatAction } from './chat-store';

const INIT_TIMEOUT_MS = 10_000;

/** Gap between persona re-pulls while the backend's session fold is still
 *  cold — `serve` binds the HTTP port before the dsh phase materializes
 *  sessions, so the first reads after boot come back empty. */
const PERSONA_RETRY_MS = 400;

const DEFAULT_TTS_PRESET: TtsPreset = {
  id: 'default',
  name: '默认音色',
  body: defaultTtsBody(),
};

/** Pull every persisted TTS field out of a settings patch and push it into
 *  chat state. Chat state is the runtime cache the pet window's TTS playback
 *  reads from; settings is the source of truth on disk. Called on initial
 *  load and on every settings:updated broadcast. */
function syncTtsToChat(s: Partial<Settings>, chat: React.Dispatch<ChatAction>): void {
  if (s.ttsEnabled !== undefined) chat({ type: 'set-tts-enabled', enabled: s.ttsEnabled });
  if (s.autoPlayTTS !== undefined) chat({ type: 'set-auto-play', enabled: s.autoPlayTTS });
  // Pick the active preset; fall back to the first preset if id is
  // stale (user deleted it, hand-edited the file, etc).
  if (s.ttsPresets !== undefined || s.ttsActivePresetId !== undefined) {
    const presets = s.ttsPresets ?? [];
    const active = presets.find((p) => p.id === s.ttsActivePresetId) ?? presets[0] ?? DEFAULT_TTS_PRESET;
    chat({ type: 'set-tts-preset', preset: active });
  }
}

export function useInit() {
  const { ui: uiStore, personas: personasStore, chat: chatStore, health: healthStore } = useStores();
  const [, dispatchUI] = uiStore;
  const [personasState, dispatchPersonas] = personasStore;
  const chat = chatStore[1];
  const [health] = healthStore;

  // Refs so the timeout / event handlers can read the *latest* state without
  // capturing stale values from the initial render.
  const doneRef = useRef(false);
  const erroredRef = useRef(false);
  // Latch for the backend-online refetch: true once a resolved `live` health
  // state has been seen, so the refetch fires only on the offline->live edge.
  const prevLiveRef = useRef(false);

  /** Fetch the personas / current / models triple and dispatch into the store.
   *  Shared by the initial load and the backend-online refetch so a window
   *  opened before `lucky serve` (backendGet falls through to null -> empty
   *  list) fills in once the health probe flips live. `silent` skips the
   *  loading spinner so the recovery refetch doesn't flash a skeleton. */
  const loadPersonasTriple = useCallback(
    async (isCancelled: () => boolean, silent = false): Promise<Persona | null> => {
      if (!silent) dispatchPersonas({ type: 'set-loading', loading: true });
      try {
        const [list, current, models] = await Promise.all([
          window.lucky.personas.list(),
          window.lucky.personas.current(),
          window.lucky.models.list(),
        ]);
        if (isCancelled()) return null;
        // personas:current returns null while the backend hasn't created the
        // session dir yet (startup race) or the persona file is missing - guard
        // both the hasModel lookup and set-current (whose action type is non-null).
        const hasModel = current ? await window.lucky.personas.hasModel(current.id) : false;
        if (isCancelled()) return null;
        dispatchPersonas({ type: 'set-list', list });
        dispatchPersonas({ type: 'set-models', models });
        if (current) dispatchPersonas({ type: 'set-current', persona: current, hasModel });
        return current;
      } finally {
        if (!silent && !isCancelled()) dispatchPersonas({ type: 'set-loading', loading: false });
      }
    },
    [dispatchPersonas]
  );

  useEffect(() => {
    let cancelled = false;

    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      if (doneRef.current || erroredRef.current) return;
      const lucky = (globalThis as { lucky?: unknown }).lucky;
      const msg = lucky
        ? `初始化超时：persona 未在 ${INIT_TIMEOUT_MS / 1000}s 内加载。可打开 DevTools 看 console 详情`
        : 'preload 未加载：window.lucky 不存在';
      console.error('[init] timeout:', msg);
      dispatchUI({ type: 'set-init-error', error: msg });
      // A boot that timed out never starts the persona read, so nothing else
      // will settle it — clear the pending flag rather than leave the panel
      // on a skeleton forever.
      dispatchPersonas({ type: 'set-loading', loading: false });
    }, INIT_TIMEOUT_MS);

    (async () => {
      try {
        if (typeof window.lucky === 'undefined') {
          throw new Error('window.lucky is undefined - preload script did not load');
        }
        console.log('[init] start');

        const settings = await window.lucky.settings.get();
        console.log('[init] settings loaded:', settings);
        if (cancelled) return;
        dispatchUI({ type: 'set-settings', settings });
        // Seed the in-memory chat TTS cache from the persisted values so
        // the pet window plays with whatever the user last set.
        syncTtsToChat(settings, chat);

        // Nothing that lives in the backend is asked before the backend is
        // ready: the same `/health` verdict the windows' readiness dot uses is
        // the gate, so a boot that outruns `lucky serve` (or the desktop's own
        // spawn of it) waits here instead of firing reads into a void. The
        // retry loop below still covers the cold session fold that follows a
        // ready verdict.
        const deadline = Date.now() + INIT_TIMEOUT_MS;
        for (;;) {
          const probe = await probeHealth(settings.apiBaseUrl);
          if (cancelled) return;
          if (probe.state === 'live' || Date.now() >= deadline) break;
          await new Promise((resolve) => setTimeout(resolve, PERSONA_RETRY_MS));
        }
        if (cancelled) return;

        // The bound persona is only knowable from the backend, which 404s a
        // session it hasn't materialized yet. Re-pull until it lands rather
        // than boot on an unresolved persona; the timeout above reports the
        // failure if it never does.
        let persona = await loadPersonasTriple(() => cancelled);
        while (!cancelled && !persona && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, PERSONA_RETRY_MS));
          if (cancelled) return;
          persona = await loadPersonasTriple(() => cancelled, true);
        }
        if (cancelled) return;
        console.log('[init] done');
        doneRef.current = persona !== null;
      } catch (e) {
        if (cancelled) return;
        erroredRef.current = true;
        const msg = (e as Error).message || String(e);
        console.error('[init] failed:', e);
        dispatchUI({ type: 'set-init-error', error: msg });
        // Boot died before (or inside) the persona read — see the timeout
        // path above.
        dispatchPersonas({ type: 'set-loading', loading: false });
      }
    })();

    const offList = window.lucky.events.on('personas:list-changed', () => {
      void (async () => {
        const list = await window.lucky.personas.list();
        if (!cancelled) dispatchPersonas({ type: 'set-list', list });
      })();
    });
    const offDetail = window.lucky.events.on('personas:detail-changed', () => {
      void (async () => {
        const current = await window.lucky.personas.current();
        if (!cancelled && current) {
          const has = await window.lucky.personas.hasModel(current.id);
          dispatchPersonas({ type: 'set-current', persona: current, hasModel: has });
        }
      })();
    });
    const offSession = window.lucky.events.on('session:persona-changed', () => {
      void (async () => {
        const current = await window.lucky.personas.current();
        if (!cancelled && current) {
          const has = await window.lucky.personas.hasModel(current.id);
          dispatchPersonas({ type: 'set-current', persona: current, hasModel: has });
        }
      })();
    });

    // Re-derive uiState from each settings:updated broadcast so controlled
    // inputs reflect the saved value live, without closing + reopening the
    // window. TTS fields are re-pushed so the pet window's playback and
    // any open TTS flyout stay in sync with the persisted values.
    const offSettings = window.lucky.events.on('settings:updated', (payload) => {
      if (cancelled) return;
      if (payload && typeof payload === 'object') {
        const next = payload as Settings;
        dispatchUI({ type: 'set-settings', settings: next });
        syncTtsToChat(next, chat);
      }
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      offList();
      offDetail();
      offSession();
      offSettings();
    };
  }, [dispatchUI, dispatchPersonas, chat, loadPersonasTriple]);

  // Backend-online recovery: the startup fetch above silently yields an empty
  // list when `lucky serve` hasn't started yet (backendGet falls through to
  // null -> []). The health probe polls /health; when it resolves `live` and
  // the list is still empty, re-pull the triple so the character page fills in
  // without a reopen. `probing` is a transient pre-resolved state on every
  // poll cycle and is ignored, so this never fires on a steady live cycle.
  useEffect(() => {
    if (health.state === 'probing') return;
    const live = health.state === 'live';
    const wasLive = prevLiveRef.current;
    prevLiveRef.current = live;
    if (live && !wasLive && personasState.list.length === 0) {
      let cancelled = false;
      void loadPersonasTriple(() => cancelled, true).catch(() => {});
      return () => {
        cancelled = true;
      };
    }
  }, [health.state, personasState.list, loadPersonasTriple]);
}
