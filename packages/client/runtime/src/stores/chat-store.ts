import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { useMemo } from 'react'
import { CHAT_LIMITS, TTS_DEFAULTS } from '@lucky/client-runtime/core/config.js'
import type { ChatMessage } from '@lucky/client-runtime/core/types.js'
import { toolBubbleAnime } from '@lucky/client-runtime/utils/tool-bubble-html.js'
import { useChatDispatch } from './context'

export interface ChatState {
  messages: ChatMessage[]
  streaming: string
  inputOpen: boolean
  sending: boolean
  ttsEnabled: boolean
  autoPlayTTS: boolean
  /** How loud the pet speaks (0..1) — sent with every synthesis request.
   *  The voice itself is not a window preference: the backend resolves it
   *  from the session's persona card and the engine's own row. */
  ttsVolume: number
  /** How fast the pet speaks (0.5..2) — sent with every synthesis request. */
  ttsSpeed: number
  aiSideCounter: number
  /** True while the ask window is open. */
  askPending: boolean
  /** Which chat surface is driving the bus right now. The pet window
   *  streams its own turns (`'pet'`); the console / agent-panel
   *  streams its own (`'console'`). The pet-overlay push effect keys
   *  off this — the overlay belongs to the pet surface only, so a
   *  console turn must not leak into the mascot's bubble stack. */
  surface: 'pet' | 'console'
  /** Per-peer live streaming text for the active turn (multi-agent
   *  delegation). Each entry is a peer agent name → accumulating text.
   *  The pet window reads this to render one in-flight bubble per
   *  peer above the home bubble. Committed on `peer-bubble-end`. */
  peerStreaming: Record<string, string>
  /** Tool call key (toolCallId ?? toolName) → the bubble tool_start opened
   *  (message id + the display name it carried). tool_end looks the entry up
   *  so the result updates THIS message's anime in place — and an end frame
   *  arriving with an empty name still has the start-time label to fall
   *  back to. */
  toolBubbles: Record<string, { id: string; name: string } | undefined>
  /** Thinking-phase state for the LIVE reasoning stream. `active` flips on
   *  the wire's `thought`/`thinking` frames; `label` is whatever native
   *  status text the wire carries (ThoughtData.subject today); `text`
   *  accumulates the raw chain-of-thought deltas; `id` is the bubble id
   *  the live Think row renders under — reused verbatim when the phase
   *  is COMMITTED (see commitThinking) so the settled row is the same
   *  React node (no unmount flicker, it just stops running). */
  thinkingPhase: ThinkingPhase
  /** True while `messages` is a transcript loaded from disk (`reset`) that no
   *  live turn has touched yet. The pet's bubble overlay renders a turn's
   *  activity, so a hydrated transcript must not reach it — otherwise
   *  switching sessions pops the other session's last reply as a bubble and
   *  nothing ever takes it down. Cleared by the first live frame. */
  hydrated: boolean
  /** One-shot system notices (tips, cron/task/background results). Kept apart
   *  from `messages` so a notice arriving mid-turn never resets the live
   *  stream's `streaming` buffer or displaced placeholder; the pet drops each
   *  after its overlay lifetime. */
  notices: ChatNotice[]
}

export interface ChatNotice {
  id: string
  text: string
}

export interface ThinkingPhase {
  active: boolean
  label: string
  text: string
  id: string
}

/** Retired-phase sentinel. Shared by reference: every write path builds a
 *  fresh object, so a stable empty keeps the app.tsx push effect from
 *  refiring on unrelated rounds. */
const EMPTY_THINKING: ThinkingPhase = { active: false, label: '', text: '', id: '' }

/** Commit the live thinking phase as a settled `kind:'thinking'` message so
 *  the Think row keeps its chronological slot as an old bubble (dsh message
 *  list shows every reasoning block; the pet stack demotes it exactly like
 *  a prose/tool bubble). A label-only phase (no reasoning text) commits
 *  nothing — it was dots-only and the empty-placeholder logic owns it. An
 *  empty prose placeholder at the tail is superseded: the Think message
 *  takes its slot, mirroring tool-start's replaceEmpty. */
function commitThinking(state: ChatState): { messages: ChatMessage[]; thinkingPhase: ThinkingPhase } {
  const p = state.thinkingPhase
  // Whitespace-only reasoning (a trailing blank delta) is not a thought and
  // must not leave an empty committed Think row under the finished prose.
  if (!p.active || p.text.trim() === '') return { messages: state.messages, thinkingPhase: EMPTY_THINKING }
  const msgs = state.messages
  const last = msgs.at(-1)
  const thinkMsg: ChatMessage = {
    id: p.id,
    role: 'ai',
    kind: 'thinking',
    text: '',
    think: p.text,
    createdAt: Date.now(),
  }
  const messages =
    last && last.role === 'ai' && last.kind === undefined && !last.anime && last.text === ''
      ? [...msgs.slice(0, -1), thinkMsg]
      : [...msgs, thinkMsg]
  return { messages: messages.slice(-MAX_MESSAGES), thinkingPhase: EMPTY_THINKING }
}

export type ChatAction =
  | { type: 'push-user'; text: string }
  | { type: 'ai-start' }
  | { type: 'ai-token'; token: string }
  | { type: 'ai-bubble-end' }
  | { type: 'ai-end' }
  | { type: 'thinking-start'; label?: string }
  | { type: 'thinking-token'; token: string }
  | { type: 'thinking-end' }
  | { type: 'thinking-label'; label: string }
  | { type: 'thinking-clear' }
  | { type: 'tool-start'; toolName: string; toolCallId?: string }
  | { type: 'tool-end'; toolName?: string; toolCallId?: string }
  | { type: 'peer-start'; agent: string }
  | { type: 'peer-token'; agent: string; token: string }
  | { type: 'peer-bubble-end'; agent: string }
  | { type: 'set-surface'; surface: 'pet' | 'console' }
  | { type: 'set-input-open'; open: boolean }
  | { type: 'set-sending'; sending: boolean }
  | { type: 'set-tts-enabled'; enabled: boolean }
  | { type: 'set-auto-play'; enabled: boolean }
  | { type: 'set-tts-min-segment-chars'; value: number }
  | { type: 'set-tts-volume'; volume: number }
  | { type: 'set-tts-speed'; speed: number }
  | { type: 'set-ask-pending'; pending: boolean }
  | { type: 'push-anime'; anime: string }
  | { type: 'push-notice'; id: string; text: string }
  | { type: 'remove-notice'; id: string }
  | { type: 'reset'; messages: ChatMessage[] }

const MAX_MESSAGES = CHAT_LIMITS.maxMessages
const MAX_NOTICES = 4

/** The turn stream's own actions. The first one to arrive means the store's
 *  transcript is being written live rather than loaded from disk. */
const LIVE_ACTIONS: ReadonlySet<ChatAction['type']> = new Set([
  'push-user',
  'ai-start',
  'ai-token',
  'ai-bubble-end',
  'ai-end',
  'thinking-start',
  'thinking-token',
  'thinking-label',
  'thinking-end',
  'tool-start',
  'tool-end',
  'peer-start',
  'peer-token',
  'peer-bubble-end',
  'push-anime',
])

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  // One place ends the hydrated window; every live case would otherwise have
  // to remember to clear it. The spread only runs on the hydrated → live
  // transition — a per-token spread on an already-live state is dead work.
  if (state.hydrated && LIVE_ACTIONS.has(action.type)) state = { ...state, hydrated: false }
  switch (action.type) {
    case 'push-user': {
      const msg: ChatMessage = {
        id: randomUUID(),
        role: 'user',
        text: action.text,
        createdAt: Date.now(),
      }
      // A new round starts: the previous round's one-shot notices belong to
      // the old stack, not this turn.
      return { ...state, messages: [...state.messages, msg].slice(-MAX_MESSAGES), notices: [] }
    }
    case 'ai-start': {
      const msg: ChatMessage = {
        id: randomUUID(),
        role: 'ai',
        text: '',
        createdAt: Date.now(),
      }
      return {
        ...state,
        aiSideCounter: state.aiSideCounter + 1,
        messages: [...state.messages, msg].slice(-MAX_MESSAGES),
        streaming: '',
      }
    }
    case 'ai-token': {
      if (!action.token) return state
      // Streaming text lives in its own field — NOT in messages[].text
      // — so the messages array reference stays stable for the whole
      // stream. The IPC push (app.tsx) injects state.streaming into the
      // last AI bubble's text on the way out, and the chat-history
      // persistence path only sees committed text (committed on
      // ai-bubble-end / ai-end). Stable messages reference also stops
      // cascading re-renders through any consumer that depends on it.
      if (!state.thinkingPhase.active) {
        const last = state.messages.at(-1)
        // Prose deltas need a trailing empty placeholder: the overlay only
        // merges `streaming` into one, and a committed Think row / tool card
        // left at the tail would otherwise swallow the whole reply.
        if (last && last.role === 'ai' && last.kind === undefined && !last.anime && last.text === '') {
          return { ...state, streaming: state.streaming + action.token }
        }
        return {
          ...state,
          messages: [...state.messages, {
            id: randomUUID(),
            role: 'ai' as const,
            text: '',
            createdAt: Date.now(),
          }].slice(-MAX_MESSAGES),
          streaming: state.streaming + action.token,
        }
      }
      // First prose token retires the live Think row: commit it so it
      // demotes to an old bubble, then guarantee a prose placeholder at
      // the tail for the stream (the commit may have replaced the
      // placeholder with the Think message).
      const committed = commitThinking(state)
      const msgs = committed.messages
      const last = msgs.at(-1)
      const messages =
        last && last.role === 'ai' && last.kind === undefined && !last.anime && last.text === ''
          ? msgs
          : [
            ...msgs,
            {
              id: randomUUID(),
              role: 'ai' as const,
              text: '',
              createdAt: Date.now(),
            },
          ]
      return {
        ...state,
        messages: messages.slice(-MAX_MESSAGES),
        streaming: state.streaming + action.token,
        thinkingPhase: committed.thinkingPhase,
      }
    }
    case 'ai-bubble-end': {
      // Mid-stream bubble boundary driven by the chat frame stream.
      // Boundaries come from the `message_start` chunk (one per AI reply).
      // Segmentation is NOT done here — chunk shape drives boundaries; the
      // sse-client fires `chat:ai-start` to reopen on the next reply.
      // Commit streaming text into the last AI message so it persists
      // for the history view, then reset the streaming buffer for the
      // next bubble.
      const msgs = state.messages
      const last = msgs.at(-1)
      // Commit prose streaming ONLY into a prose placeholder (kind
      // undefined) — a tool_end that races a boundary must not graft
      // reply text onto the tool card, nor onto a committed Think row.
      if (!last || last.role !== 'ai' || last.kind !== undefined || !!last.anime) return { ...state, streaming: '' }
      if (state.streaming === '') return { ...state, streaming: '' }
      const messages = msgs.map((m, i) => (i === msgs.length - 1 ? { ...m, text: state.streaming } : m))
      return { ...state, messages, streaming: '' }
    }
    case 'ai-end': {
      // True stream end. Commit any remaining streaming text into the
      // last prose message, then drop EVERY empty prose placeholder — a
      // one-shot bubble (a tips/error line) opens a stream of its own, so
      // a round can end holding more than the trailing one, and neither
      // may survive here. sending:false here is the single source of truth
      // for "input is idle" — the input component used to flip it back via
      // setTimeout, which race-clobbered fast double-Enter sends. Also
      // retires the thinking phase via commitThinking: an error-aborted
      // turn skips the backend's clear-signal thought frame, so ai-end is
      // the guaranteed teardown — and a still-live Think row settles into
      // the round (it fades with the round's grace window like every
      // other bubble instead of snapping away).
      const committed = commitThinking(state)
      const teardown = { ...state, streaming: '', sending: false, thinkingPhase: committed.thinkingPhase }
      let msgs = committed.messages
      const last = msgs.at(-1)
      if (state.streaming !== '' && last && last.role === 'ai' && last.kind === undefined && !last.anime) {
        msgs = msgs.map((m, i) => (i === msgs.length - 1 ? { ...m, text: state.streaming } : m))
      }
      // A tool-only turn keeps its tool bubble (it carries the tool name
      // even with an empty result); a committed Think row keeps its slot.
      return {
        ...teardown,
        messages: msgs.filter(
          m => m.role !== 'ai' || m.kind !== undefined || m.text !== '' || m.anime !== undefined,
        ),
      }
    }
    case 'thinking-start':
      // Phase bubble opens (or re-opens for the next tool round). The
      // label is optional native text off the wire — never a local
      // literal; empty means dots-only. Idempotent while live: the wire
      // sends a start flag on EVERY thinking delta frame, so an already-
      // active phase keeps its label + accumulated text untouched. A
      // fresh phase gets a fresh bubble id — each reasoning round in the
      // turn is its own Think row (dsh shows one per reasoning block).
      if (state.thinkingPhase.active && action.label === undefined) return state
      if (state.thinkingPhase.active) {
        return action.label ? { ...state, thinkingPhase: { ...state.thinkingPhase, label: action.label } } : state
      }
      return {
        ...state,
        thinkingPhase: { active: true, label: action.label ?? '', text: '', id: randomUUID() },
      }
    case 'thinking-token':
      // Reasoning delta — accumulate into the phase bubble's text so it
      // renders dsh-style while the model thinks. Also self-activates the
      // phase (a delta before any start flag still shows the bubble).
      if (!action.token) return state
      return {
        ...state,
        thinkingPhase: {
          ...state.thinkingPhase,
          active: true,
          text: state.thinkingPhase.text + action.token,
          id: state.thinkingPhase.id || randomUUID(),
        },
      }
    case 'thinking-label': {
      // Label refresh while the phase is live. Ignored once content has
      // retired the phase so a late thought frame can't resurrect it.
      if (!state.thinkingPhase.active) return state
      return { ...state, thinkingPhase: { ...state.thinkingPhase, label: action.label } }
    }
    case 'thinking-end':
      // Phase settled (status done / turn-end clear signal) — commit the
      // Think row so it demotes to an old bubble in place.
      if (!state.thinkingPhase.active) return state
      return { ...state, ...commitThinking(state) }
    case 'thinking-clear':
      // Abandon a live phase without committing it (a new user round aborted
      // the reasoning that produced it).
      return state.thinkingPhase.active ? { ...state, thinkingPhase: EMPTY_THINKING } : state
    case 'tool-start': {
      // A tool call RETIRES the live reasoning phase first: the reasoning
      // that produced the call is complete, so its Think row commits in
      // place (old bubble) and the tool bubble lands AFTER it — the
      // chronology the dsh message list shows (think row above the tool
      // rows it produced). Then open a tool bubble SEPARATE from the prose
      // reply, styled identically (same glass + trail). It shows the tool
      // NAME + status only — the result is never surfaced. One tool call =
      // one bubble, keyed by toolCallId: tool_end updates THIS SAME
      // message's anime in place (running spinner -> done checkmark), it
      // never spawns a second bubble. First commit any in-flight streaming
      // text into the current prose bubble so the tool doesn't swallow a
      // half-spoken sentence; then take the place of an empty loading
      // placeholder if present (avoids an orphaned dots bubble),
      // otherwise append a fresh tool message.
      const retired = commitThinking(state)
      let messages = retired.messages
      let streaming = state.streaming
      if (streaming !== '') {
        const last = messages.at(-1)
        if (last && last.role === 'ai' && last.kind === undefined) {
          messages = messages.map((m, i) => (i === messages.length - 1 ? { ...m, text: streaming } : m))
        }
        streaming = ''
      }
      const key = action.toolCallId ?? action.toolName
      // A park (permission/ask) ends the pre-park stream before the tool's
      // result frame; the verdict resume streams the result alone. That
      // re-sighted start must not append a second row for a call that
      // still owns its bubble — keep the original message so the paired
      // tool_end flips THIS bubble in place (one call = one bubble).
      if (state.toolBubbles[key]) return state
      const msg: ChatMessage = {
        id: randomUUID(),
        role: 'ai',
        kind: 'tool',
        text: '',
        anime: toolBubbleAnime(action.toolName, 'running'),
        createdAt: Date.now(),
      }
      const last = messages.at(-1)
      // Only a pure prose placeholder (kind undefined) may be replaced — a
      // committed Think row keeps its slot even though its text is empty.
      const replaceEmpty = !!last && last.role === 'ai' && last.kind === undefined && !last.anime && last.text === ''
      const nextMessages = replaceEmpty ? [...messages.slice(0, -1), msg] : [...messages, msg]
      return {
        ...state,
        messages: nextMessages.slice(-MAX_MESSAGES),
        streaming,
        thinkingPhase: retired.thinkingPhase,
        toolBubbles: { ...state.toolBubbles, [key]: { id: msg.id, name: action.toolName } },
      }
    }
    case 'tool-end': {
      // Update the tool's OWN bubble (looked up by toolCallId) in place —
      // status anime swaps running spinner -> done checkmark. No result
      // text; no new bubble. The end frame's name can be empty (upstream
      // result frames omit it) — fall back to the name tool-start stored
      // so the label never regresses to a generic "tool".
      const key = action.toolCallId ?? action.toolName ?? ''
      const entry = state.toolBubbles[key]
      if (!entry) return state
      const name = action.toolName || entry.name
      const { [key]: _drop, ...rest } = state.toolBubbles
      const messages = state.messages.map(m =>
        m.id === entry.id ? { ...m, text: '', anime: toolBubbleAnime(name, 'done') } : m,
      )
      return { ...state, messages, toolBubbles: rest }
    }
    case 'push-anime': {
      const msg: ChatMessage = {
        id: randomUUID(),
        role: 'ai',
        text: '',
        anime: action.anime,
        createdAt: Date.now(),
      }
      return { ...state, messages: [...state.messages, msg].slice(-MAX_MESSAGES) }
    }
    case 'push-notice': {
      if (!action.text) return state
      const notices = [...state.notices.filter(n => n.id !== action.id), { id: action.id, text: action.text }]
      return { ...state, notices: notices.slice(-MAX_NOTICES) }
    }
    case 'remove-notice': {
      if (!state.notices.some(n => n.id === action.id)) return state
      return { ...state, notices: state.notices.filter(n => n.id !== action.id) }
    }
    case 'peer-start': {
      // Open a per-peer streaming entry. Multiple peers run in parallel
      // during a turn; each owns its own buffer and commits independently
      // via `peer-bubble-end`. We keep the buffer as a record (not a
      // list) so token-by-name dispatch stays O(1) and React renders
      // only the touched peer.
      return { ...state, peerStreaming: { ...state.peerStreaming, [action.agent]: '' } }
    }
    case 'peer-token': {
      const cur = state.peerStreaming[action.agent] ?? ''
      if (!action.token) return state
      return { ...state, peerStreaming: { ...state.peerStreaming, [action.agent]: cur + action.token } }
    }
    case 'peer-bubble-end': {
      // Drop the peer's in-flight buffer. The peer's reply is now fully
      // captured by the backend's tool_result (and rendered by
      // agents-panel as a subagent card on the home thread) — the
      // overlay only showed it during streaming, so releasing the
      // buffer is enough.
      if (!(action.agent in state.peerStreaming)) return state
      const next = { ...state.peerStreaming }
      Reflect.deleteProperty(next, action.agent)
      return { ...state, peerStreaming: next }
    }
    case 'set-surface':
      // Switch which chat surface owns the bus. Pet vs settings are
      // mutually exclusive — only one streams at a time per renderer.
      return { ...state, surface: action.surface }
    case 'set-input-open':
      return { ...state, inputOpen: action.open }
    case 'set-sending':
      return { ...state, sending: action.sending }
    case 'set-tts-enabled':
      return { ...state, ttsEnabled: action.enabled }
    case 'set-auto-play':
      return { ...state, autoPlayTTS: action.enabled }
    case 'set-tts-volume':
      return { ...state, ttsVolume: action.volume }
    case 'set-tts-speed':
      return { ...state, ttsSpeed: action.speed }
    case 'set-ask-pending':
      return { ...state, askPending: action.pending }
    case 'reset':
      // Streaming buffer cleared so a stale `streaming` value never
      // leaks into the new session's first bubble. Drop peer buffers
      // too — a fresh session means fresh peer agents. What arrives here is
      // a transcript read from disk, so the overlay stays empty until a live
      // frame clears `hydrated`.
      return {
        ...state,
        messages: action.messages,
        streaming: '',
        peerStreaming: {},
        toolBubbles: {},
        thinkingPhase: EMPTY_THINKING,
        notices: [],
        hydrated: true,
      }
    default:
      return state
  }
}

export const initialChat: ChatState = {
  messages: [],
  streaming: '',
  inputOpen: false,
  sending: false,
  ttsEnabled: TTS_DEFAULTS.ttsEnabled,
  autoPlayTTS: TTS_DEFAULTS.autoPlayTTS,
  ttsVolume: TTS_DEFAULTS.voiceVolume,
  ttsSpeed: TTS_DEFAULTS.voiceSpeed,
  aiSideCounter: 0,
  askPending: false,
  // Default to pet: each renderer (main.tsx for the pet window,
  // settings.tsx for the agent panel) overwrites this on mount.
  surface: 'pet',
  peerStreaming: {},
  toolBubbles: {},
  thinkingPhase: EMPTY_THINKING,
  hydrated: false,
  notices: [],
}

/** Action bundle for the chat store — thin wrappers over dispatch. The
 *  useMemo keeps the bundle referentially stable across renders so
 *  effects with `[chatActions]` as a dep don't re-fire on every
 *  streaming token. */
export function useChatActions() {
  const dispatch = useChatDispatch()
  return useMemo(
    () => ({
      pushUser: (text: string) => { dispatch({ type: 'push-user', text }) },
      startAI: () => { dispatch({ type: 'ai-start' }) },
      token: (t: string) => { dispatch({ type: 'ai-token', token: t }) },
      endAI: () => { dispatch({ type: 'ai-end' }) },
      peerStart: (agent: string) => { dispatch({ type: 'peer-start', agent }) },
      peerToken: (agent: string, t: string) => { dispatch({ type: 'peer-token', agent, token: t }) },
      peerEnd: (agent: string) => { dispatch({ type: 'peer-bubble-end', agent }) },
      thinkingStart: (label?: string) => {
        dispatch({ type: 'thinking-start', ...(label !== undefined ? { label } : {}) }) },
      thinkingToken: (t: string) => { dispatch({ type: 'thinking-token', token: t }) },
      thinkingLabel: (label: string) => { dispatch({ type: 'thinking-label', label }) },
      thinkingEnd: () => { dispatch({ type: 'thinking-end' }) },
      setSurface: (surface: 'pet' | 'console') => { dispatch({ type: 'set-surface', surface }) },
      setInputOpen: (open: boolean) => { dispatch({ type: 'set-input-open', open }) },
      setSending: (s: boolean) => { dispatch({ type: 'set-sending', sending: s }) },
      setTtsEnabled: (e: boolean) => { dispatch({ type: 'set-tts-enabled', enabled: e }) },
      setAutoPlay: (e: boolean) => { dispatch({ type: 'set-auto-play', enabled: e }) },
      setTtsVolume: (volume: number) => { dispatch({ type: 'set-tts-volume', volume }) },
      setTtsSpeed: (speed: number) => { dispatch({ type: 'set-tts-speed', speed }) },
      setAskPending: (pending: boolean) => { dispatch({ type: 'set-ask-pending', pending }) },
      reset: (messages: ChatMessage[]) => { dispatch({ type: 'reset', messages }) },
    }),
    [dispatch],
  )
}
