import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { StageController } from '@lucky/live2d-stage/stage-component.js'
import { activeStage } from '@lucky/live2d-stage/stage.js'
import {
  useChat,
  useChatActions,
  useChatDispatch,
  useChatSelector,
  usePersonas,
  useUI,
  useInit,
  getChatSnapshot,
} from '@lucky/client-runtime/stores/index.js'
import { createStreamCoalescer } from '@lucky/client-runtime/events/bubble-api.js'
import { useHealthProbe } from '@lucky/client-runtime/core/health/use-health-probe.js'
import { sendMessage, cancelActive, wasLastStreamInterrupted } from '@lucky/chat/sse-client.js'
import type { BubbleMessage } from '@lucky/chat/bubble.js'
import { getSessionId, windowSessionId } from '@lucky/client-runtime/apis/base.js'
import { bindSessionPersona, getSessionMessages } from '@lucky/client-runtime/apis/sessions.js'
import { registerHandler } from '@lucky/client-runtime/events/event-handlers.js'
import { connectEvents } from '@lucky/client-runtime/apis/index.js'
import { onApprovalReply as subscribeApprovalReply } from '@lucky/client-runtime/events/approval-channel.js'
import { onAskReply as subscribeAskReply } from '@lucky/client-runtime/events/ask-channel.js'
import { onPersonaBindRequest } from '@lucky/client-runtime/events/persona-channel.js'
import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { ttsQueue, type TtsSpeechState } from '@lucky/client-runtime/tts/queue.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { resumeParkedTurn } from '@lucky/client-runtime/apis/chat.js'
import type { ChatMessage, ToastMsg } from '@lucky/client-runtime/core/types.js'
import { dispatchServerEvent, takePendingApprovalSession } from '@lucky/client-runtime/events/event-handlers.js'
import { LIVE2D_TOOLS } from '@lucky/live2d/tools.js'
import { parseHotkey, matchesParsedHotkey } from '@lucky/client-runtime/core/hotkey.js'
import { CHAT_LIMITS } from '@lucky/client-runtime/core/config.js'
import { AskAnyReplySchema, type AskAnyReply, type AskUserQuestionAnswerItem } from '@lucky/contracts/ask-config.js'
import type { ApprovalReply } from '@lucky/contracts/approval-config.js'
import { useVoiceDictation } from '@lucky/client-runtime/voice/use-voice-dictation.js'
import { warmVoiceAudio } from '@lucky/client-runtime/voice/audio-engine.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { petTools, type PetTool } from '@lucky/client-runtime/plugins/host.js'
import createLog from '@lucky/client-runtime/logging.js'
import { Slot } from '@lucky/client-runtime/plugins/slots.js'
import { t } from './menu/locales.js'
import { PetViewContext } from './pet-view.js'

const log = createLog('pet')

/** Seed the pet's bubble stack from a session's transcript. The store keeps
 *  only the newest `CHAT_LIMITS.maxMessages`, so the read is the cursor page
 *  asking for exactly those — the full-transcript route folded and shipped a
 *  whole conversation (half a megabyte on a modest one) to drop all but the
 *  tail. */
async function seedBubbles(
  sid: string,
  dispatchChat: (action: { type: 'reset'; messages: ChatMessage[] }) => void,
): Promise<void> {
  const { items } = await getSessionMessages(sid, {
    limit: CHAT_LIMITS.maxMessages,
    contentMode: 'compact',
  })
  dispatchChat({
    type: 'reset',
    messages: items.map(m => ({
      id: m.id || randomUUID(),
      role: m.role === 'user' ? 'user' : 'ai',
      text: m.content,
      createdAt: m.createdAt,
    })),
  })
}

/** The pet is the one stage executor; the backend bus carries motion and
 *  expression intents from a flyout or action panel. */
function applyLive2dDispatch(raw: unknown): void {
  const p = raw as {
    kind?: string
    name?: string
    index?: number
    file?: string
    mode?: 'replace' | 'stack'
  } | null
  if (!p || p.name == null || !p.kind) return
  const stage = activeStage
  if (!stage) return
  if (p.kind === 'motion') stage.playMotion(p.name, p.index)
  else if (p.kind === 'expression') stage.setExpression(p.name, { mode: p.mode ?? 'replace', file: p.file })
}

const bubbleChannel = typeof BroadcastChannel === 'undefined'
  ? null
  : new BroadcastChannel('lucky:bubbles')
let latestBubbles: BubbleMessage[] = []
/** Last head anchor pushed to main, so a reloaded overlay can be re-anchored
 *  when it says hello instead of showing its first bubble at a fallback spot. */
let latestAnchor: { x: number; y: number } | null = null
function postBubbles(bubbles: BubbleMessage[]): void {
  latestBubbles = bubbles
  bubbleChannel?.postMessage({ type: 'messages', bubbles })
}
if (bubbleChannel !== null) {
  bubbleChannel.onmessage = (event: MessageEvent): void => {
    if ((event.data as { type?: string } | null)?.type === 'hello') {
      bubbleChannel.postMessage({ type: 'messages', bubbles: latestBubbles })
      if (latestAnchor) void shell?.bubble.pushAnchor(latestAnchor)
      // A fresh overlay document re-asked for state: the pet raises the window
      // only when a new bubble starts now, so replay the show here too.
      if (latestBubbles.length > 0) void shell?.bubble.show()
    }
  }
}

/** Field-level equality for the pushed bubble stack. The overlay payload is
 *  re-minted every push; skipping the post when nothing visible changed keeps
 *  the BroadcastChannel clone and the overlay render off no-op chat commits. */
function sameBubble(a: BubbleMessage, b: BubbleMessage): boolean {
  return a.id === b.id
    && a.text === b.text
    && a.anime === b.anime
    && a.kind === b.kind
    && a.think === b.think
    && a.running === b.running
    && (a.speech === undefined
      ? b.speech === undefined
      : b.speech !== undefined
        && a.speech.revealTo === b.speech.revealTo
        && a.speech.current === b.speech.current)
}

function sameBubbles(a: readonly BubbleMessage[], b: readonly BubbleMessage[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!sameBubble(a[i], b[i])) return false
  }
  return true
}

/** Side-effect bridge for the boot hook that subscribes to every store slice
 *  (`useInit` reads them through `useStores`). It renders nothing, so a
 *  streamed chat commit re-renders only this leaf instead of the pet root. */
function InitEffects(): null {
  useInit()
  return null
}

/** Bubble synchronization leaf. It is the one component in the pet window that
 *  subscribes to the chat slice: streamed commits re-render only this
 *  null-rendering bridge, which coalesces one push per frame to the overlay.
 *  The window root and its slots stay out of the token path. */
function BubbleSync({ speech, speechActive, speechBase }: {
  speech: TtsSpeechState | null
  speechActive: boolean
  speechBase: number
}): null {
  const [chatState] = useChat()
  // Push the current round's "active" AI messages to the overlay whenever
  // chat changes. Pet is the single source of truth; overlay owns no state.
  // "Active" = AI messages that follow the LAST user message — anything
  // older is conversation history and must NOT appear in the overlay.
  //
  // Surface gate: only the pet window's own chat surface drives the pet
  // overlay. Other surfaces (settings / agent-panel) stream into their
  // own message thread and never reach the overlay — the pet's bubble
  // stack belongs to the pet's conversation, not whatever the user is
  // typing into the settings window. Multi-agent peer bubbles also
  // surface here because they are emitted as part of the pet surface's
  // own turn (the delegate tool is invoked inside the pet turn).
  //
  // Round lifecycle:
  //   - User sends → no AI after → push []. Overlay starts fading the
  //     previous round (round transition).
  //   - AI starts → empty AI msg → push [empty AI] (thinking dot).
  //   - AI streams → push [partial AI].
  //   - AI segments → push [reply-1, reply-2, …]. sse-client splits on
  //     the backend's `message_start` chunk (one per callModel output),
  //     so a turn with multiple replies becomes multiple bubbles stacked.
  // Stack cap: at most CHAT_LIMITS.maxVisible bubbles per round. Overflow
  // is NOT dropped here anymore — the full round reaches the overlay,
  // which owns the cap: the oldest bubble is evicted from the active set
  // and gets a 3s display window (its exit animation) before teardown.
  useEffect(() => {
    if (chatState.surface !== 'pet') return
    // A transcript loaded from disk is not a turn in flight: push an empty
    // stack, so switching sessions takes the bubbles the previous session's
    // reply left on screen down with it.
    if (chatState.hydrated) {
      const clear = requestAnimationFrame(() => { postBubbles([]) })
      return () => { cancelAnimationFrame(clear) }
    }
    // Coalesce: chatState.messages updates per ai-token (~30Hz during
    // streaming); pushing once per token saturates the renderer↔main IPC
    // bridge. rAF caps the push rate at display refresh — only the trailing
    // state survives; every prior push within the same frame is dropped.
    // Also re-runs on every peerStreaming update (delegate events), so
    // multi-agent parallel streaming lands in the same coalesced push.
    const raf = requestAnimationFrame(() => {
      // Manual reverse-find of the last user message — Array.findLastIndex
      // needs ES2023 lib which tsconfig doesn't include.
      let lastUserIdx = -1
      for (let i = chatState.messages.length - 1; i >= 0; i--) {
        if (chatState.messages[i].role === 'user') {
          lastUserIdx = i
          break
        }
      }
      const afterLastUser = lastUserIdx >= 0 ? chatState.messages.slice(lastUserIdx + 1) : chatState.messages
      const activeAI = afterLastUser.filter(m => m.role === 'ai')
      // The streaming bubble is the last AI message; merge its committed
      // text (messages[m].text) with the live streaming buffer
      // (chatState.streaming) so the overlay shows up-to-date content
      // without forcing the messages array to mutate per token.
      const streaming = chatState.streaming
      // After the home AI bubble(s), append per-peer in-flight bubbles
      // for the active turn. Each peer is a separate live stream the LLM
      // dispatched to via the delegate tool (CC Task model). The peer's
      // reply only lives in `peerStreaming` while it's streaming — once
      // `chat:delegate-bubble-end` fires the buffer is dropped and the
      // backend's tool_result lands in the panel as a subagent card.
      // Prepending "@peer —" labels which agent the bubble belongs to
      // since the overlay is a single linear stack with no card chrome.
      const peerEntries = Object.entries(chatState.peerStreaming).filter(([, text]) => text.length > 0)
      const peerBubbles = peerEntries.map(([agent, text]) => ({
        id: `peer:${agent}`,
        text: `@${agent} — ${text}`,
        kind: undefined,
      }))
      // Tool rows are their own message (kind:'tool') but render through the
      // SAME bubble path as prose — same glass, same trail — only the content
      // differs (status only: a running -> done anime, never the result). The streaming
      // merge applies only to the live prose bubble: a tool bubble carries its
      // own committed text and must never absorb the in-flight stream.
      //
      // Think rows follow the SAME lifecycle as prose/tool bubbles. While a
      // reasoning phase streams, it is the live Think row (newest bubble,
      // running state: sweep + tail-following summary). The moment the
      // phase retires — first prose token, a tool call, or stream end —
      // the store COMMITS it as a settled `kind:'thinking'` message
      // (chat-store commitThinking), so it keeps its chronological slot as
      // an old bubble while newer bubbles take over the stack bottom,
      // exactly like a prose bubble that got superseded.
      //
      // While the live phase has content, the loading placeholder (empty
      // prose bubble) is dropped from view — the Think row IS the bubble.
      const phase = chatState.thinkingPhase
      // A whitespace-only reasoning delta is not a thought: providers can
      // emit a trailing blank chunk after the prose, and rendering it as a
      // live Think bubble leaves an empty row under a finished reply.
      const hasThinkContent = phase.active && phase.text.trim() !== ''
      // Before the first token the turn is pending — dsh can spend seconds
      // loading context or compacting, and the overlay must still show a
      // loading bubble. Render one synthetic dots bubble off `sending`
      // instead of trusting the store's empty AI placeholder to have landed:
      // a late/dropped `ai-start` frame then cannot leave the window silent.
      const ttsActive = chatState.ttsEnabled && chatState.autoPlayTTS
      // The stream's own empty AI placeholder IS the loading bubble (created
      // by ai-start). Leave it in the list; only a live Think row supersedes it.
      const visibleAI = hasThinkContent
        ? activeAI.filter(m => m.kind !== undefined || m.text !== '' || !!m.anime)
        : activeAI
      // Streaming merges ONLY into the last prose bubble (kind undefined):
      // tool cards and committed Think rows own their content and must
      // never absorb the in-flight stream.
      let lastProseIdx = -1
      visibleAI.forEach((m, i) => {
        if (m.kind === undefined) lastProseIdx = i
      })
      const allBubbles: BubbleMessage[] = [
        ...visibleAI.map((m, i) => ({
          id: m.id,
          text: i === lastProseIdx ? m.text + streaming : m.text,
          anime: m.anime,
          think: m.think,
          kind: m.kind,
          // The voice is the clock: the live prose bubble paints only what
          // has been spoken, never the full streamed reply. An empty speech
          // state holds the bubble at the loading dots until the first
          // segment sounds; once the turn's speech is over the field is
          // dropped so the full reply paints and no empty bubble trails it.
          speech: i === lastProseIdx && ttsActive && speechActive
            ? { revealTo: Math.max(0, (speech?.revealTo ?? 0) - speechBase), current: speech?.current ?? null }
            : undefined,
        })),
        ...peerBubbles,
      ]
      // The LIVE Think bubble is appended last — it IS the newest activity
      // while reasoning streams. Its id comes from the phase, so the
      // commit later reuses the same id and the settled row is the same
      // React node (no unmount/rebloom, it just stops running).
      if (hasThinkContent) {
        allBubbles.push({
          id: phase.id,
          text: phase.label,
          think: phase.text,
          anime: undefined,
          kind: 'thinking',
          running: true,
        })
      }
      // Tool-row cap: at most CHAT_LIMITS.maxToolBubbles tool bubbles stay
      // visible — a long tool round keeps only its newest rows on the stack.
      // Prose / thinking / peer bubbles are unaffected, and the store keeps
      // every row (only the overlay view is capped), so tool-end still finds
      // its bubble and flips it to done.
      const toolIdx: number[] = []
      allBubbles.forEach((b, i) => {
        if (b.kind === 'tool') toolIdx.push(i)
      })
      const hiddenTools = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - CHAT_LIMITS.maxToolBubbles)))
      const visibleBubbles = hiddenTools.size > 0 ? allBubbles.filter((_, i) => !hiddenTools.has(i)) : allBubbles
      if (sameBubbles(latestBubbles, visibleBubbles)) return
      const prevNewestId = latestBubbles.length > 0 ? latestBubbles[latestBubbles.length - 1]?.id : undefined
      const newestId = visibleBubbles.length > 0 ? visibleBubbles[visibleBubbles.length - 1]?.id : undefined
      postBubbles(visibleBubbles)
      // Raise the overlay window when the stack starts a new bubble or comes
      // back from empty; main re-sends the anchor on show, so calling it per
      // streamed update re-rendered the overlay (and its anchor) every frame.
      // A new bubble id also recovers the window after its own retire timer
      // hid it between turns.
      if (newestId !== undefined && newestId !== prevNewestId) void shell?.bubble.show()
    })
    return () => { cancelAnimationFrame(raf) }
  }, [
    chatState.messages,
    chatState.streaming,
    chatState.peerStreaming,
    chatState.thinkingPhase,
    chatState.ttsEnabled,
    chatState.autoPlayTTS,
    speech,
    speechActive,
    speechBase,
    chatState.surface,
    chatState.hydrated,
  ])
  return null
}

export default function App(): React.JSX.Element {
  const [uiState, dispatchUI] = useUI()
  const [personasState] = usePersonas()
  const dispatchChat = useChatDispatch()
  const chatActions = useChatActions()
  // Only the primitives the pet chrome reads subscribe here; the chat slice's
  // `streaming` / `messages` change every streamed frame and live in
  // BubbleSync's leaf subscription, so streaming never re-renders this tree.
  const askPending = useChatSelector(s => s.askPending)
  const inputOpen = useChatSelector(s => s.inputOpen)
  const surface = useChatSelector(s => s.surface)
  const ttsEnabled = useChatSelector(s => s.ttsEnabled)
  const autoPlayTTS = useChatSelector(s => s.autoPlayTTS)
  const ttsVolume = useChatSelector(s => s.ttsVolume)
  const ttsSpeed = useChatSelector(s => s.ttsSpeed)
  // How this window speaks. The engine and the voice are not here: the backend
  // resolves both from the session's persona card and the engine's own row, so
  // the pet and the gateway's voice replies speak as one character.
  const ttsOptions = useMemo(
    () => ({ volume: ttsVolume, speed: ttsSpeed }),
    [ttsVolume, ttsSpeed],
  )
  // Reasoning deltas arrive per SSE chunk; coalesce them on the same time-paced
  // streamer the bubble facade uses so the store commits at most ~30Hz.
  const thinkingTokens = useMemo(
    () => createStreamCoalescer((token) => { dispatchChat({ type: 'thinking-token', token }) }),
    [dispatchChat],
  )
  useEffect(() => () => { thinkingTokens.cancel() }, [thinkingTokens])

  // Subscribe to ask window lifecycle — chat input blocks while the LLM
  // waits for an answer. 'ask:opened' fires on OS-window show, 'ask:closed'
  // when it goes away (option picked, Esc dismissed, or window killed).
  useEffect(() => {
    const offOpened = onShellEvent('ask:opened', () => {
      chatActions.setAskPending(true)
    })
    const offClosed = onShellEvent('ask:closed', () => {
      chatActions.setAskPending(false)
    })
    return () => {
      offOpened()
      offClosed()
    }
  }, [chatActions])

  // Approval OS window lifecycle — mirrors ask. 'approval:opened' /
  // 'approval:closed' trip the same input-block flag ask uses (both mean
  // "the turn is paused, don't accept new input" — the flag has no
  // ask-specific consumers). The verdict routes through sendMessage with
  // `resume` so the agent's continued output after the approval shows up
  // on screen — the legacy path used a non-streaming IPC that dropped the
  // resumed reply, leaving the bubble overlay frozen on the approval's
  // last token.
  // Boot: load settings, subscribe to file-watcher events, and — on the
  // readiness dot's first live edge — the backend-owned persona triple
  // (useInit, mounted as a leaf in <InitEffects/> so its all-slice
  // subscription does not re-render this root on streamed chat commits). The
  // probe feeds that dot, so it runs here too: this window is a window root
  // like the console, which already calls it.
  useHealthProbe()

  const stageRef = useRef<StageController | null>(null)
  // Anchor reported by the Stage once the model is fitted — horizontal center
  // of the model + Y of head top, in PET-window client coords. Pushed to the
  // bubble overlay (separate OS window); main translates into that window's
  // client coords so the stack floats over the head and the tail points down.
  const [characterAnchor, setCharacterAnchor] = useState<{ x: number; y: number } | null>(null)
  /** What the voice has reached; the live bubble paints this instead of the
   *  full streamed prose while TTS is the clock. */
  const [speech, setSpeech] = useState<TtsSpeechState | null>(null)
  /** A TTS-driven turn is awaiting its first spoken segment (send → first
   *  sentence). Drives the loading bubble from send, not from ai-start, and
   *  turns off once the speech has played out — no trailing empty bubble. */
  const [speechActive, setSpeechActive] = useState(false)
  /** The queue's raw offset where the current bubble's text starts. The queue
   *  spans the whole turn; each bubble reveal is sliced relative to this. */
  const [speechBase, setSpeechBase] = useState(0)
  /** The bound session this window follows. The event socket carries it so the
   *  backend drops other sessions' frames; the client re-checks anyway. */
  const [eventSessionId, setEventSessionId] = useState('')
  /** Whether the bubble currently opening belongs to the spoken conversation.
   *  System notices from the event stream are display-only. */
  const speakRef = useRef(true)

  // Voice input — hotkey-toggle offline Vosk dictation. Mic capture lives in
  // the hook; main owns the engine + model cache. Recognized text reaches the
  // input box via the `voice:transcript` event (handled inside <Input/>).
  const voiceInput = uiState.settings?.voiceInput
  const voice = useVoiceDictation({
    modelId: voiceInput?.modelId,
    disabled: !voiceInput || ! voiceInput.enabled || askPending || uiState.showMenu,
    onError: (msg) => { dispatchUI({ type: 'toast', text: msg, durationMs: 3000 }) },
  })

  // Open the input the instant dictation begins so recognized text has a home.
  useEffect(() => {
    if (voice.listening) dispatchChat({ type: 'set-input-open', open: true })
  }, [voice.listening, dispatchChat])

  // Pre-warm the audio pipeline at idle: AudioContext creation + worklet
  // module compile used to run inside the first keydown (the first-press
  // stall). After this warm-up, a press only pays getUserMedia + connect.
  useEffect(() => {
    warmVoiceAudio()
  }, [])

  // Voice status → toast only when there's something to say. Cached runs
  // (no 'downloading' phase) are silent — main's getModel emits 'loading'
  // + 'ready' on every cold process start even when the model file is on
  // disk, and we don't want a flash card for an instant cache hit. A real
  // download (first-use or after the cache is wiped) sets sawDownloading
  // and the persistent card carries the full lifecycle; 'ready' and
  // 'error' both reset the flag so the next session starts clean.
  const voiceToastId = useRef<string>('')
  const sawDownloading = useRef(false)
  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = []
    const fadeLater = (id: string, ms: number): void => {
      timers.push(setTimeout(() => { dispatchUI({ type: 'mark-toast-fading', id }) }, ms))
    }
    const s = voice.status
    if (!s) return
    if (s.phase === 'downloading') sawDownloading.current = true
    // Silent path: no download seen this session, and this isn't an
    // actionable error — a fast cache load is success without ceremony.
    if (!sawDownloading.current && s.phase !== 'error') return
    if (!voiceToastId.current) voiceToastId.current = randomUUID()
    const id = voiceToastId.current
    if (s.phase === 'downloading') {
      const pct = Math.round((s.progress ?? 0) * 100)
      dispatchUI({
        type: 'toast',
        id,
        text: t('voice.downloading', { pct }),
        durationMs: 60_000,
        progress: s.progress ?? 0,
      })
    } else if (s.phase === 'extracting') {
      dispatchUI({ type: 'toast', id, text: t('voice.extracting'), durationMs: 30_000 })
    } else if (s.phase === 'ready') {
      dispatchUI({ type: 'toast', id, text: t('voice.ready'), durationMs: 5_000, progress: 1 })
      fadeLater(id, 1_200)
      voiceToastId.current = ''
      sawDownloading.current = false
    } else if (s.phase === 'error') {
      // Always surfaces (bypasses sawDownloading gate) — even a cached
      // load that fails (corrupt file, voskify missing, …) is actionable.
      dispatchUI({
        type: 'toast',
        id,
        text: t('voice.failed', { error: s.message ?? t('common.unknownError') }),
        durationMs: 8_000,
      })
      fadeLater(id, 6_000)
      voiceToastId.current = ''
      sawDownloading.current = false
    }
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }, [voice.status, dispatchUI])

  // Window-local push-to-talk (browser, or a bare key in the desktop shell).
  // Strict-modifier match (extra modifiers disqualify the event so a plain key
  // and its ctrl-combo never collide).
  //   keydown → start() — only when the pet holds OS focus AND no text
  //     field is focused (typing the hotkey letter into the input never
  //     triggers it). Auto-repeat is swallowed.
  //   keyup   → stop() — always, even if focus drifted into a field while
  //     the key was held. main flushes a final transcript on stop; the
  //     input auto-sends when voiceInput.autoSend is on, otherwise leaves
  //     the text for manual edit + Enter.
  //   blur    → stop() — if focus leaves the pet mid-hold, the keyup will
  //     be delivered to the newly-focused window and never reach us; stop
  //     here so dictation doesn't keep running.
  const startRef = useRef<() => void>(() => { voice.start() })
  startRef.current = () => { voice.start() }
  const stopRef = useRef<() => void>(() => { voice.stop() })
  stopRef.current = () => { voice.stop() }
  const listeningRef = useRef(voice.listening)
  listeningRef.current = voice.listening
  const petFocusedRef = useRef(typeof document !== 'undefined' && document.hasFocus())
  // Esc while listening — safety valve for "I changed my mind" mid-dictation,
  // aborts without sending; works in both the local and the global mode.
  useEffect(() => {
    if (!voiceInput || ! voiceInput.enabled) return
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && listeningRef.current) {
        e.preventDefault()
        stopRef.current()
      }
    }
    window.addEventListener('keydown', onEsc)
    return () => { window.removeEventListener('keydown', onEsc) }
  }, [voiceInput?.enabled])
  // In the desktop shell a modifier combo is an OS-wide accelerator owned by
  // main: pressing it toggles dictation without focusing the pet, and main
  // emits `voice:hotkey` per press (globalShortcut has no keyup). A bare key
  // stays window-local — registering it globally would hijack OS typing.
  const parsedVoiceHotkey = parseHotkey(voiceInput?.hotkey ?? '')
  const voiceGlobalHotkey =
    shell !== null &&
    parsedVoiceHotkey !== null &&
    (parsedVoiceHotkey.ctrl || parsedVoiceHotkey.meta || parsedVoiceHotkey.alt || parsedVoiceHotkey.shift)
  useEffect(() => {
    if (!voiceInput || ! voiceInput.enabled || voiceGlobalHotkey) return
    const inField = (): boolean => {
      const ae = document.activeElement
      const tag = ae?.tagName ?? ''
      return tag === 'INPUT' || tag === 'TEXTAREA' || (ae instanceof HTMLElement && ae.isContentEditable)
    }
    // Parse once per config change, not once per keystroke — the keydown
    // hot path only compares fields.
    const stored = parseHotkey(voiceInput.hotkey)
    const isHot = (e: KeyboardEvent): boolean => {
      if (!stored) return false
      if (e.ctrlKey !== stored.ctrl) return false
      if (e.metaKey !== stored.meta) return false
      if (e.altKey !== stored.alt) return false
      if (e.shiftKey !== stored.shift) return false
      const ek = e.key.length === 1 ? e.key.toLowerCase() : e.key
      return ek === stored.key
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!isHot(e)) return
      // Auto-repeat would flicker the session — swallow but don't start.
      if (e.repeat) {
        e.preventDefault()
        return
      }
      if (!petFocusedRef.current) return
      e.preventDefault()
      if (inField()) return // don't hijack typing — release on keyup still works
      startRef.current()
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (!isHot(e)) return
      if (!petFocusedRef.current) return
      e.preventDefault()
      stopRef.current()
    }
    const onFocus = (): void => {
      petFocusedRef.current = true
    }
    const onBlur = (): void => {
      petFocusedRef.current = false
      // Focus drifted mid-hold — stop so dictation doesn't keep running on
      // a window that no longer owns the keyup.
      stopRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [voiceInput?.enabled, voiceInput?.hotkey, voiceGlobalHotkey])

  // Push the chord to main whenever it or the enabled flag changes; null
  // clears the previous accelerator (disabled, bare key, or browser).
  useEffect(() => {
    if (shell === null) return
    void shell.voice.hotkey.register(
      voiceInput?.enabled && voiceGlobalHotkey ? voiceInput.hotkey : null,
    )
  }, [voiceInput?.enabled, voiceInput?.hotkey, voiceGlobalHotkey])
  // Release the accelerator when the pet window goes away.
  useEffect(() => () => {
    if (shell !== null) void shell.voice.hotkey.register(null)
  }, [])

  // Global toggle-to-talk. Blur must not stop dictation here — the pet is
  // unfocused when another window has focus.
  useEffect(() => {
    if (!voiceInput?.enabled || !voiceGlobalHotkey) return
    return onShellEvent('voice:hotkey', () => {
      if (listeningRef.current) stopRef.current()
      else startRef.current()
    })
  }, [voiceInput?.enabled, voiceGlobalHotkey])

  // Live2D hotkey bindings (VTube Studio parity). User-configurable in
  // the settings panel — each entry maps a key combo to a motion or
  // expression fire. Listens on the pet window (window scope) and
  // matches the persisted config; the global-scope entries register
  // a system-wide hotkey via Electron's globalShortcut on the main
  // process. Skips events fired inside a text input so typing the
  // hotkey letter into the chat box never triggers the model.
  useEffect(() => {
    const bindings = uiState.settings?.live2dHotkeys?.bindings ?? []
    if (!uiState.settings?.live2dHotkeys?.enabled || bindings.length === 0) return
    // Parse each binding once per config change — the keydown handler only
    // matches (field compares) and never re-parses.
    const parsed = bindings
      .filter(b => b.scope !== 'global') // global shortcuts live in main
      .map(b => ({ binding: b, hotkey: parseHotkey(b.key) }))
    const isInTextField = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null
      if (!el) return false
      const tag = el.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
      if ((el).isContentEditable) return true
      return false
    }
    const handler = (e: KeyboardEvent): void => {
      if (isInTextField(e.target)) return
      for (const { binding: b, hotkey } of parsed) {
        if (!hotkey || !matchesParsedHotkey(hotkey, e)) continue
        e.preventDefault()
        const stage = activeStage
        if (!stage) return
        if (b.action.kind === 'motion') stage.playMotion(b.action.name)
        else stage.setExpression(b.action.name, { mode: b.action.mode ?? 'replace' })
        return
      }
    }
    window.addEventListener('keydown', handler)
    return () => { window.removeEventListener('keydown', handler) }
  }, [uiState.settings?.live2dHotkeys?.enabled, uiState.settings?.live2dHotkeys?.bindings])

  // Global hotkey registration (out-of-window scope) — main process
  // owns the Electron `globalShortcut` module. Whenever the user's
  // config changes, push the current `global`-scoped bindings to main
  // and re-register. Window-scoped entries stay in the renderer.
  useEffect(() => {
    const bindings = uiState.settings?.live2dHotkeys?.bindings ?? []
    void shell?.live2d.hotkeys.register(
      (uiState.settings?.live2dHotkeys?.enabled ?? false)
        ? bindings
          .filter(b => b.scope === 'global')
          .map(b => ({
            key: b.key,
            action: b.action,
          }))
        : [],
    )
  }, [uiState.settings?.live2dHotkeys])

  // Approval-window verdict resumes the agent through the same streaming
  // sendMessage pipeline the chat input + ask window use, so the approved
  // tool's continuation streams instead of vanishing (a non-streaming
  // resume would drop all post-approval output).
  useEffect(() => {
    const offOpened = onShellEvent('approval:opened', () => {
      chatActions.setAskPending(true)
    })
    const offClosed = onShellEvent('approval:closed', () => {
      chatActions.setAskPending(false)
    })
    const onVerdict = async (payload: unknown): Promise<void> => {
      const v = (payload ?? {}) as Partial<ApprovalReply>
      const behavior = v.behavior ?? 'deny'
      const resume = {
        behavior,
        ...(v.option ? { option: v.option } : {}),
        ...(v.destination ? { destination: v.destination } : {}),
        ...(v.feedback ? { feedback: v.feedback } : behavior === 'deny' ? { feedback: 'rejected' } : {}),
      }
      await ttsQueue.reset()
      // A bus-surfaced approval (subagent / cron / task — `approval:pending`)
      // resumes the PARKED session with a non-streaming verdict; the backend
      // driver keeps iterating and there is no continuation stream to consume.
      const parkedSid = takePendingApprovalSession()
      if (parkedSid) {
        void resumeParkedTurn(parkedSid, resume)
        return
      }
      // Only resume the pet's own session when the pet's SSE stream was the
      // one that was interrupted. Without this guard the pet window would
      // fire for every approval channel reply (the agents-panel's OS
      // approval window, ask replies, etc.), racing the real owner and
      // popping the parked turn from the suspended map so the rightful
      // consumer gets a stale-resume error and the session goes dead.
      if (!wasLastStreamInterrupted()) return
      // A stream-surfaced approval (the pet's own turn) resumes the active
      // session with a streaming continuation as before. No `system` here —
      // the persona + pet directive ride the backend's dsh systemPrompt
      // section (lucky-persona), never the user message.
      await sendMessage({ message: '', resume })
    }
    const offVerdict = subscribeApprovalReply((_token, payload) => { void onVerdict(payload) })
    return () => {
      offOpened()
      offClosed()
      offVerdict()
    }
  }, [chatActions])

  // Push the head anchor (pet client coords) on every update — main re-
  // translates on pet move/resize too, so the stack tracks the character.
  useEffect(() => {
    if (characterAnchor) {
      latestAnchor = characterAnchor
      void shell?.bubble.pushAnchor(characterAnchor)
    }
  }, [characterAnchor])

  // Subscribe to the backend's /ws WebSocket stream for the lifetime
  // of this window. The stream emits cron:result / task:result (whatever the
  // backend bus fires); the default handler in the events module pushes
  // them into the chat as AI bubbles via the same bus events the agent's
  // streamed reply uses. Override per-event via `registerHandler`.
  useEffect(() => {
    void getSessionId().then(setEventSessionId).catch(() => {})
  }, [])

  // The persona flyout closes the instant a row is clicked; this persistent
  // window owns the bind write so tearing down the flyout cannot abort it.
  useEffect(() => onPersonaBindRequest(({ sessionId, personaId }) => {
    void (async () => {
      if ((await windowSessionId()) !== sessionId) return
      try {
        const r = await bindSessionPersona(sessionId, personaId)
        if (!r.ok) {
          bus.emit('ui:toast', { text: t('persona.switchFailed', { error: r.error || t('common.unknownError') }), durationMs: 4000 })
        }
      } catch (e) {
        bus.emit('ui:toast', { text: t('persona.switchFailed', { error: errorMessage(e) }), durationMs: 4000 })
      }
    })()
  }), [])
  useEffect(() => {
    return connectEvents(
      (event, payload) => {
        // Other sessions are not this window's conversation: their frames must
        // never reach the pet's handlers (or its TTS).
        const p = payload as { sessionId?: string; parentSessionId?: string } | null
        const sid = p?.sessionId ?? p?.parentSessionId
        if (eventSessionId && sid && sid !== eventSessionId) return
        if (event === 'live2d.dispatch') {
          applyLive2dDispatch(payload)
          return
        }
        dispatchServerEvent(event, payload)
      },
      (err) => { log.warn({ message: err.message }, 'stream error') },
      undefined,
      { sessionId: eventSessionId || undefined },
    )
  }, [eventSessionId])

  // Active-session changed — user picked a different session and main
  // broadcast `session:active-changed`. Drop the old session's bubble stack
  // and seed it from the new session. The followed session itself is the store
  // bootstrap's (`stores/init.ts` seeds the id off this same event), so this
  // handler only owns the overlay.
  useEffect(() => {
    const onActiveChanged = async (payload: unknown): Promise<void> => {
      const p = payload as { sessionId?: string } | null
      if (!p?.sessionId) return
      setEventSessionId(p.sessionId)
      try {
        // Paint the switch immediately: the transcript read can take seconds
        // on a long session, and the old session's stack must not linger.
        dispatchChat({ type: 'reset', messages: [] })
        await seedBubbles(p.sessionId, dispatchChat)
      } catch (e) {
        log.warn({ err: e }, 'reload failed')
      }
    }
    const handler = (_event: string, payload: unknown): void => { void onActiveChanged(payload) }
    registerHandler('session.active-changed', handler)
    return () => { registerHandler('session.active-changed', null) }
  }, [dispatchChat])

  // Stable context callbacks: PetViewContext's value is memoized on them, so a
  // fresh closure per render would re-render every slot consumer.
  const onStageReady = useCallback((ctrl: StageController): void => {
    stageRef.current = ctrl
    // Bind lip-sync to the TTS queue so each segment drives the mouth and
    // toggles idle automatically. One binding per app lifetime — the queue
    // holds the reference and routes every segment.
    ttsQueue.setLipSync({
      setMouthOpen: (v) => { ctrl.setMouthOpen(v) },
      onStart: () => { ctrl.setIdleEnabled(false) },
      onEnd: () => { ctrl.setIdleEnabled(true) },
    })
  }, [])

  const onStageAnchor = useCallback((anchor: { x: number; y: number }): void => {
    setCharacterAnchor(anchor)
  }, [])

  const petView = useMemo(() => ({
    persona: personasState.current,
    personaCount: personasState.list.length,
    initError: uiState.initError,
    anchor: characterAnchor,
    onStageReady,
    onStageAnchor,
    toasts: uiState.toasts,
    toastFading: uiState.toastFading,
    dispatchUI,
  }), [
    personasState.current,
    personasState.list.length,
    uiState.initError,
    characterAnchor,
    onStageReady,
    onStageAnchor,
    uiState.toasts,
    uiState.toastFading,
    dispatchUI,
  ])

  // Listen for "submit" events from the input box.
  useEffect(() => {
    const onUserSent = async (payload: unknown): Promise<void> => {
      const text = typeof payload === 'string' ? payload : ''
      if (!text) return
      cancelActive()
      // Await the reset so the old source is fully silenced before sendMessage
      // emits chat:ai-start (would otherwise race with the new TTS).
      await ttsQueue.reset()
      // The loading bubble belongs to the send, not to ai-start: with TTS on,
      // this flag is what paints it while the model/voice are still preparing.
      setSpeechActive(true)
      // No `system` is sent per turn — the persona card + pet behavioural
      // directive are injected server-side through dsh's systemPrompt
      // section (lucky-persona plugin), so the user message stays exactly
      // what the user typed.
      await sendMessage({ message: text })
    }
    return bus.on('chat:user-sent', (payload) => { void onUserSent(payload) })
  }, [])

  // `/clear` slash command — emits chat:clear-history from the input box
  // and lands here. Mirrors claude-code's behaviour: drop every in-flight
  // turn, reset the chat store to empty, clear TTS, and reload from the
  // persisted transcript so the surface doesn't drift from the disk state.
  // The reload path is the same one `session:active-changed` uses — keeps
  // the session bookkeeping single-source-of-truth on the backend.
  useEffect(() => {
    const onClearHistory = async (): Promise<void> => {
      cancelActive()
      await ttsQueue.reset()
      dispatchChat({ type: 'reset', messages: [] })
      // Re-pull the active session's transcript — without this the chat
      // would clear in-memory but the next user message would still be
      // streamed against the old history on the backend, producing a
      // confusing "I thought I cleared this" experience.
      try {
        const sid = await getSessionId()
        if (sid) await seedBubbles(sid, dispatchChat)
      } catch (e) {
        // Empty session is the only valid post-clear state — if the
        // history fetch fails the in-memory reset above already cleared
        // the UI, so just log and move on.
        log.warn({ err: e }, 'reload failed')
      }
    }
    return bus.on('chat:clear-history', () => { void onClearHistory() })
  }, [dispatchChat])

  // Main forwards the user's ask choice as 'ask:reply'. Resume the agent
  // through the same sendMessage pipeline the chat input uses — that
  // pipeline drives bubbles + TTS. The ask window itself only collects
  // the choice and closes; everything downstream lives here. Payload is
  // validated through the shared Zod schema — a malformed event from main
  // (e.g. hot reload mid-payload) is logged and dropped instead of
  // silently resuming with `selected: undefined`.
  useEffect(() => {
    const onAskReply = async (payload: unknown): Promise<void> => {
      const parsed = AskAnyReplySchema.safeParse(payload)
      if (!parsed.success) {
        log.warn({ message: parsed.error.issues[0]?.message }, 'reply invalid')
        return
      }
      const reply: AskAnyReply = parsed.data
      await ttsQueue.reset()
      const resume: { approved: boolean; selected?: number; custom?: string; answers?: AskUserQuestionAnswerItem[] } = {
        approved: true,
      }
      // dsh-user-questions parity: forward the answer items verbatim —
      // id-keyed, option labels in `selected`, free text in `custom`.
      // The `selected`/`custom` resume fields stay available for the
      // agent graph's other code paths, but the ask IPC never sends
      // them.
      resume.answers = reply.answers
      // A bus-surfaced ask (subagent / cron / task — `approval:pending`)
      // answers the PARKED session non-streamingly; the backend driver
      // keeps iterating.
      const parkedSid = takePendingApprovalSession()
      if (parkedSid) {
        void resumeParkedTurn(parkedSid, resume)
        return
      }
      // Same guard as approval:verdict — only resume when this window's
      // own SSE stream was interrupted. The ask:reply event broadcasts to
      // every window; without this the pet window would race the
      // agents-panel for the parked turn.
      if (!wasLastStreamInterrupted()) return
      void sendMessage({ message: '', resume })
    }
    return subscribeAskReply((_token, payload) => { void onAskReply(payload) })
  }, [])

  // Renderer-side tool dispatcher. The SSE consumer emits
  // `client-tool:<name>` for every running tool frame the backend forwards;
  // we run the local body for the tools this window owns (the Live2D stage).
  // The model-facing declarations reach the agent through the backend's dsh
  // tool registry, which projects the same module these bodies come from —
  // adding a stage tool means adding it there once.
  useEffect(() => {
    const offs = LIVE2D_TOOLS.flatMap(tool => [
      bus.on(`client-tool:${tool.name}`, (payload) => {
        const p = payload as { input?: unknown } | undefined
        // The args arrive already validated: the host ran them through the
        // same dsh gate that guards every tool call before it emitted this
        // frame. The catch is containment — a failed body must not take the
        // SSE frame loop down with it.
        void tool.invoke(p?.input as never).catch((error: unknown) => {
          log.warn({ err: error }, `${tool.name} failed`)
        })
      }),
      // Paired completion signal from sse-client's tool_call done branch.
      // No consumer behaviour today (the renderer ran the effect locally on
      // client-tool:<name>, so the backend's stub output isn't actionable
      // here), but the pairing keeps the lifecycle symmetric and gives
      // future per-tool-call state tracking a hook to attach to.
      bus.on(`client-tool-end:${tool.name}`, () => {
        /* hook point */
      }),
    ])
    return () => {
      for (const off of offs) off()
    }
  }, [])

  // Plugin tool bodies. The registry decides which names this window answers:
  // a registration adds its listener, a disposal drops it, and a replacement
  // rebinds. Built-ins keep the path above — their bodies close over state a
  // registry entry cannot carry.
  useEffect(() => {
    const builtin = new Set(LIVE2D_TOOLS.map(t => t.name))
    const bound = new Map<string, { tool: PetTool; off: () => void }>()
    const sync = (): void => {
      const rows = petTools.entries()
      for (const [id, b] of bound) {
        if (!rows.some(row => row.id === id && row.value === b.tool)) {
          b.off()
          bound.delete(id)
        }
      }
      for (const row of rows) {
        if (builtin.has(row.id) || bound.has(row.id)) continue
        bound.set(row.id, {
          tool: row.value,
          off: bus.on(`client-tool:${row.id}`, (payload) => {
            const p = payload as { input?: unknown } | undefined
            const args = (p?.input ?? {}) as Record<string, unknown>
            void Promise.resolve()
              .then(() => row.value.run(args))
              .catch((error: unknown) => {
                log.warn({ err: error }, `${row.id} failed`)
              })
          }),
        })
      }
    }
    sync()
    const offRegistry = petTools.subscribe(sync)
    return () => {
      offRegistry()
      for (const b of bound.values()) b.off()
    }
  }, [])

  useEffect(() => {
    return bus.on('chat:ai-start', (p) => {
      dispatchChat({ type: 'ai-start' })
      // The facade marks one-shot system notices (cron/task/background
      // results) as display-only, so another session's result never speaks.
      const speak = (p as { speak?: boolean } | null)?.speak === true
      speakRef.current = speak
      if (speak) {
        // Each bubble's reveal is relative to where its text begins in the
        // turn's TTS stream — a multi-bubble reply otherwise revealed the last
        // bubble's whole text because the queue's offsets were turn-global.
        setSpeechBase(ttsQueue.rawOffset)
      }
      // A turn whose first frame arrived without the local send path (a
      // resume/approval): hold the bubble at the loading dots until the
      // voice reaches its first segment.
      setSpeechActive(speak)
    })
  }, [dispatchChat])

  // The voice's own progress: segments as they start sounding, current one
  // last. Cleared when the queue drains or a new turn resets it.
  useEffect(() => ttsQueue.onSpeaking(setSpeech), [])

  // Thinking-phase bubble (Enhancement 1): the sse-client routes the
  // wire's thought/thinking frames onto these bus events; the store keeps
  // { active, label } and the pet-overlay push effect renders it as a
  // dots bubble with the native label text. The label arrives verbatim
  // from the backend — no local copy lives here.
  useEffect(() => {
    const offs = [
      bus.on('chat:thinking-start', () => {
        thinkingTokens.flush()
        dispatchChat({ type: 'thinking-start' })
      }),
      bus.on('chat:thinking-token', (p) => {
        const token = typeof p === 'string' ? p : (p as { token?: unknown } | undefined)?.token
        if (typeof token === 'string' && token) thinkingTokens.push(token)
      }),
      bus.on('chat:thinking-label', (p) => {
        const label = typeof p === 'string' ? p : (p as { label?: unknown } | undefined)?.label
        if (typeof label !== 'string') return
        // A phase transition must see every buffered delta first.
        thinkingTokens.flush()
        if (!label) {
          dispatchChat({ type: 'thinking-end' })
        } else {
          dispatchChat(
            getChatSnapshot().thinkingPhase.active
              ? { type: 'thinking-label', label }
              : { type: 'thinking-start', label },
          )
        }
      }),
      bus.on('chat:thinking-end', () => {
        thinkingTokens.flush()
        dispatchChat({ type: 'thinking-end' })
      }),
    ]
    return () => {
      for (const off of offs) off()
    }
  }, [dispatchChat, thinkingTokens])

  // Tool bubble tracking: tool_start records which message ID the
  // tool owns; tool_end appends the result to that specific message.
  // Works across sendMessage boundaries (approval/resume) because the
  // store persists messages — the writer from the original sendMessage
  // is already gone by the time approval resumes.
  useEffect(() => {
    const offTrack = bus.on('chat:tool-start', (p) => {
      const obj = p as { toolName?: unknown; toolCallId?: unknown } | undefined
      if (typeof obj?.toolName === 'string' && obj.toolName) {
        // tool-start retires the live reasoning phase: land its tail first.
        thinkingTokens.flush()
        dispatchChat({
          type: 'tool-start',
          toolName: obj.toolName,
          ...(typeof obj.toolCallId === 'string' ? { toolCallId: obj.toolCallId } : {}),
        })
      }
    })
    const offResult = bus.on('chat:tool-end', (p) => {
      const obj = p as { toolName?: unknown; toolCallId?: unknown } | undefined
      // Result frames can carry an empty name — dispatch on toolCallId alone
      // and let the store keep the bubble's last known label.
      const hasName = typeof obj?.toolName === 'string' && !!obj.toolName
      const hasId = typeof obj?.toolCallId === 'string' && !!obj.toolCallId
      if (!hasName && !hasId) return
      thinkingTokens.flush()
      dispatchChat({
        type: 'tool-end',
        ...(hasName ? { toolName: obj.toolName as string } : {}),
        ...(hasId ? { toolCallId: obj.toolCallId as string } : {}),
      })
    })
    return () => {
      offTrack()
      offResult()
    }
  }, [dispatchChat, thinkingTokens])

  // Facade `bubble.show({ anime })` / `open({ anime })` route raw animated
  // HTML through here as a standalone AI bubble on the anime render path.
  useEffect(() => {
    return bus.on('chat:anime-bubble', (p) => {
      const obj = p as { anime?: unknown } | undefined
      if (typeof obj?.anime === 'string' && obj.anime) {
        dispatchChat({ type: 'push-anime', anime: obj.anime })
      }
    })
  }, [dispatchChat])

  useEffect(() => {
    // Surface tag from sse-client's sendMessage: which renderer surface is
    // driving the bus right now. The pet-overlay push effect keys off this
    // so settings / agent-panel turns never leak into the mascot's bubbles.
    return bus.on('chat:set-surface', (p) => {
      const obj = p as { surface?: unknown } | undefined
      const s = obj?.surface
      if (s !== 'pet' && s !== 'console') return
      dispatchChat({ type: 'set-surface', surface: s })
    })
  }, [dispatchChat])

  useEffect(() => {
    return bus.on('chat:ai-token', (t) => {
      if (typeof t !== 'string') return
      // Any prose delta retires the reasoning phase in the store; land the
      // buffered reasoning tail first so commitThinking sees all of it.
      thinkingTokens.flush()
      dispatchChat({ type: 'ai-token', token: t })
      if (!speakRef.current) return
      // Stream the token into the TTS queue. The queue slices on
      // sentence boundaries, so the first sentence starts playing
      // while the LLM is still generating the second — playback
      // stays synchronised with the streamed text.
      if (!ttsEnabled || !autoPlayTTS) return
      ttsQueue.pushText(t, ttsOptions)
    })
  }, [dispatchChat, thinkingTokens, ttsEnabled, autoPlayTTS, ttsOptions])

  useEffect(() => {
    // A turn this window did not drive — the dsh web UI, cron, a platform
    // bridge — arrives settled rather than streamed, so the backend hands it
    // over whole. Same queue, same options, same mouth: this window is the one
    // that speaks, and it only hears about turns of the session it follows.
    const speak = (_event: string, payload: unknown): void => {
      const text = (payload as { text?: unknown } | null)?.text
      if (typeof text !== 'string' || !text.trim()) return
      if (!ttsEnabled || !autoPlayTTS) return
      ttsQueue.pushText(text, ttsOptions)
      ttsQueue.flush(ttsOptions)
    }
    registerHandler('tts.speak', speak)
    return () => { registerHandler('tts.speak', null) }
  }, [ttsEnabled, autoPlayTTS, ttsOptions])

  useEffect(() => {
    // Mid-stream bubble boundary: freeze the current bubble's text (no drop,
    // no segment) and flush the TTS tail. The overlay's auto-fade timer is
    // NOT triggered here — chat:ai-end alone owns it, so phase / thinking /
    // tool_start between segments don't start fading the stack prematurely.
    const finaliseBubble = (): void => {
      thinkingTokens.flush()
      dispatchChat({ type: 'ai-bubble-end' })
      // Flush whatever text remains in the queue's tail (e.g. a trailing
      // sentence that didn't close with a punctuation mark). Queue is
      // single-flight — this enqueues and the drain loop plays it as soon
      // as the previous segment ends.
      if (!ttsEnabled || !autoPlayTTS) return
      ttsQueue.flush(ttsOptions)
    }
    // True stream end: drop empty trailing bubble, trigger overlay auto-fade,
    // flush the TTS tail. Fade fires on every ai-end — UI concern, not gated
    // on voice playback (otherwise bubbles never clear when TTS is off).
    // Surface gate: overlay fade only fires for the pet surface — settings
    // / agent-panel turns don't own the overlay.
    const finaliseStream = (): void => {
      thinkingTokens.flush()
      dispatchChat({ type: 'ai-end' })
      // Tell the bubble overlay (separate OS window) to start its auto-fade
      // timer. Routed through main since the overlay window doesn't share
      // this renderer's bus.
      const endOverlay = (): void => {
        if (surface === 'pet') bubbleChannel?.postMessage({ type: 'ai-end' })
      }
      if (!ttsEnabled || !autoPlayTTS) {
        setSpeechActive(false)
        endOverlay()
        return
      }
      // The voice is the clock: flush the tail and hold the bubbles until the
      // queue runs dry, so a reply never clears while it is still being
      // spoken. A new user turn's reset() releases the hold immediately.
      ttsQueue.flush(ttsOptions)
      void ttsQueue.whenIdle().then(() => {
        ttsQueue.endSpeech()
        setSpeechActive(false)
        endOverlay()
      })
    }
    const offBubble = bus.on('chat:ai-bubble-end', finaliseBubble)
    const offAi = bus.on('chat:ai-end', finaliseStream)
    return () => {
      offBubble()
      offAi()
    }
  }, [
    dispatchChat,
    thinkingTokens,
    surface,
    ttsEnabled,
    autoPlayTTS,
    ttsOptions,
  ])

  // Multi-agent delegate (Claude Code Task model) — the leader LLM called
  // its `delegate` tool which now streams per-peer chunks via
  // bubble.openAgent(name). These three effects bridge those events into
  // the chat store's per-peer streaming buffer (peerStreaming); the bubble
  // overlay push effect (above) reads the buffer to render one in-flight
  // peer bubble per agent alongside the home bubbles. On delegate end
  // we drop the buffer — the peer reply is now fully captured by the
  // backend's tool_result and rendered as a subagent card on the home
  // thread, so the overlay's job is done.
  useEffect(() => {
    return bus.on('chat:delegate-start', (p) => {
      const obj = p as { agent?: unknown } | undefined
      const agent = typeof obj?.agent === 'string' ? obj.agent : null
      if (!agent) return
      dispatchChat({ type: 'peer-start', agent })
    })
  }, [dispatchChat])

  useEffect(() => {
    return bus.on('chat:delegate-token', (p) => {
      const obj = p as { agent?: unknown; text?: unknown } | undefined
      const agent = typeof obj?.agent === 'string' ? obj.agent : null
      const text = typeof obj?.text === 'string' ? obj.text : ''
      if (!agent || !text) return
      dispatchChat({ type: 'peer-token', agent, token: text })
    })
  }, [dispatchChat])

  useEffect(() => {
    return bus.on('chat:delegate-bubble-end', (p) => {
      const obj = p as { agent?: unknown } | undefined
      const agent = typeof obj?.agent === 'string' ? obj.agent : null
      if (!agent) return
      dispatchChat({ type: 'peer-bubble-end', agent })
    })
  }, [dispatchChat])

  useEffect(() => {
    return bus.on('ui:toast', (t) => {
      if (typeof t === 'string') {
        dispatchUI({ type: 'toast', text: t, durationMs: 3000 })
      } else if (t && typeof t === 'object') {
        const obj = t as {
          text?: string
          durationMs?: number
          onRetry?: () => void
          id?: string
          kind?: string
          summary?: string
        }
        dispatchUI({
          type: 'toast',
          text: obj.text ?? '',
          durationMs: obj.durationMs ?? 5000,
          onRetry: obj.onRetry,
          ...(obj.id ? { id: obj.id } : {}),
          ...(obj.kind ? { kind: obj.kind as ToastMsg['kind'] } : {}),
          ...(obj.summary ? { summary: obj.summary } : {}),
        })
      }
    })
  }, [dispatchUI])

  // Right-click → open the vertical action panel anchored to the character.
  function onContextMenu(e: React.MouseEvent): void {
    e.preventDefault()
    dispatchUI({ type: 'set-show-menu', show: true, pos: characterAnchor ?? { x: e.clientX, y: e.clientY } })
  }

  // Double-click → toggle input. Block while ask window is open — the LLM
  // is waiting for an answer and a new chat message would race the resume.
  function onDoubleClick(): void {
    if (askPending) return
    dispatchChat({ type: 'set-input-open', open: !inputOpen })
  }

  // Single click → close any open panel.
  function onWindowClick(): void {
    if (uiState.showMenu) dispatchUI({ type: 'set-show-menu', show: false, pos: null })
  }

  return (
    <div className="root" onContextMenu={onContextMenu} onDoubleClick={onDoubleClick} onClick={onWindowClick}>
      <InitEffects />
      <BubbleSync speech={speech} speechActive={speechActive} speechBase={speechBase} />
      <PetViewContext.Provider value={petView}>
        <Slot name="pet.stage" />

        <Slot name="pet.surfaces" />

        <Slot name="pet.input" />
        <Slot name="pet.actions" />

        <Slot name="pet.toasts" />

        <Slot name="pet.overlay" />
      </PetViewContext.Provider>
    </div>
  )
}
