// Pure projection of the pet chat slice onto the overlay's bubble stack.
// Pet is the single source of truth; the overlay owns no chat state.

import { CHAT_LIMITS } from '@lucky/client-runtime/core/config.js'
import type { TtsSpeechState } from '@lucky/client-runtime/tts/queue.js'
import type { ChatState } from '@lucky/client-runtime/stores/index.js'
import type { BubbleMessage } from './bubble.js'

/** Raw TTS stream range of one spoken prose bubble. */
export interface BubbleSpeechMeta {
  /** Raw offset where this bubble's text starts in the turn's TTS stream. */
  readonly base: number
  /** False for display-only bubbles (system notices) that never enter TTS. */
  readonly speak: boolean
}

export type BubbleSpeechMetaMap = ReadonlyMap<string, BubbleSpeechMeta>

/** Whether a prose bubble still owes TTS playback: more text to reveal, or
 *  its last sounding segment is still playing (`current` only survives on the
 *  bubble that owns the sounding segment). */
export function bubbleIsSpeaking(msg: BubbleMessage): boolean {
  if (msg.kind !== undefined || msg.speech === undefined) return false
  return msg.speech.revealTo < msg.text.length || msg.speech.current !== null
}

/** Per-bubble voice state: reveal is relative to the bubble's own raw base,
 *  and `current` belongs only to the bubble whose range ends at the sounding
 *  segment's raw end. */
function bubbleSpeech(
  id: string,
  text: string,
  speech: TtsSpeechState | null,
  speechActive: boolean,
  speechMeta: BubbleSpeechMetaMap,
): BubbleMessage['speech'] {
  const meta = speechMeta.get(id)
  if (meta === undefined || !meta.speak || !speechActive) return undefined
  const absolute = speech?.revealTo ?? 0
  const end = meta.base + text.length
  const revealTo = Math.min(text.length, Math.max(0, absolute - meta.base))
  const ownsCurrent = text.length > 0 && absolute > meta.base && absolute <= end
  return { revealTo, current: ownsCurrent ? (speech?.current ?? null) : null }
}

/** Build the visible-overlay stack for the active round: AI prose, committed
 *  think/tool rows, per-peer streams, the live reasoning phase and one-shot
 *  notices. While a spoken prose bubble is still sounding, later prose bubbles
 *  queue behind it and appear as soon as its TTS finishes. */
export function deriveBubbleStack(
  chatState: Pick<
    ChatState,
    'messages' | 'streaming' | 'peerStreaming' | 'thinkingPhase' | 'notices' | 'hydrated' | 'ttsEnabled' | 'autoPlayTTS'
  >,
  speech: TtsSpeechState | null,
  speechActive: boolean,
  speechMeta: BubbleSpeechMetaMap,
): BubbleMessage[] {
  // A hydrated transcript is history, not a turn in flight: only one-shot
  // notices (which live apart from `messages`) may reach the overlay.
  const messages = chatState.hydrated ? [] : chatState.messages
  // "Active" = AI messages after the last user message; older rows are history.
  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIdx = i
      break
    }
  }
  const afterLastUser = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : messages
  const activeAI = afterLastUser.filter(m => m.role === 'ai')
  const streaming = chatState.hydrated ? '' : chatState.streaming
  const peerEntries = chatState.hydrated ? [] : Object.entries(chatState.peerStreaming).filter(([, text]) => text.length > 0)
  const peerBubbles: BubbleMessage[] = peerEntries.map(([agent, text]) => ({
    id: `peer:${agent}`,
    text: `@${agent} — ${text}`,
    kind: undefined,
  }))
  const phase = chatState.thinkingPhase
  // A whitespace-only reasoning delta is not a thought.
  const hasThinkContent = phase.active && phase.text.trim() !== ''
  const ttsActive = chatState.ttsEnabled && chatState.autoPlayTTS
  // The stream's empty AI placeholder IS the loading bubble while the turn
  // has nothing else to show. A live Think row, a committed Think/tool row
  // or a peer bubble supersedes it: an empty dots bubble lingering under
  // real activity reads as a stuck reply.
  const hasActivity = hasThinkContent
    || peerBubbles.length > 0
    || activeAI.some(m => m.kind !== undefined || m.text !== '' || !!m.anime)
  const visibleAI = activeAI.filter(m =>
    m.kind !== undefined || m.text !== '' || !!m.anime || streaming !== '' || !hasActivity)
  // Streaming merges ONLY into the last prose bubble (kind undefined).
  let lastProseIdx = -1
  visibleAI.forEach((m, i) => {
    if (m.kind === undefined) lastProseIdx = i
  })
  const bubbles: BubbleMessage[] = [
    ...visibleAI.map((m, i) => {
      const text = i === lastProseIdx ? m.text + streaming : m.text
      // The voice is the clock: every spoken prose bubble paints only what
      // has been spoken; once the turn's speech ends the fields drop so the
      // full reply paints and no empty bubble trails it.
      const liveSpeech = m.kind === undefined && ttsActive
        ? bubbleSpeech(m.id, text, speech, speechActive, speechMeta)
        : undefined
      return {
        id: m.id,
        text,
        anime: m.anime,
        think: m.think,
        kind: m.kind,
        speech: liveSpeech,
        ...(liveSpeech === undefined && i === lastProseIdx && streaming !== '' ? { streaming: true } : {}),
      }
    }),
    ...peerBubbles,
  ]
  // The LIVE Think bubble is appended last — it IS the newest activity while
  // reasoning streams. Its id comes from the phase so the commit reuses it.
  if (hasThinkContent) {
    bubbles.push({
      id: phase.id,
      text: phase.label,
      think: phase.text,
      anime: undefined,
      kind: 'thinking',
      running: true,
    })
  }
  // One-shot notices are their own bubbles (never stream-merged, never spoken)
  // and ride at the top of the stack.
  for (const notice of chatState.notices) {
    bubbles.push({ id: notice.id, text: notice.text, kind: 'notice' })
  }
  // Queue spoken prose bubbles behind a still-speaking prose bubble: it keeps
  // the stage until its TTS finishes, then the queued bubble shows immediately.
  // Tool/thinking/notice/peer rows keep their own slots; TTS-off bubbles have
  // no speech field and pass straight through. Cap only tool rows.
  const visible: BubbleMessage[] = []
  let speechBlocked = false
  const toolIdx: number[] = []
  bubbles.forEach((b) => {
    if (b.kind === undefined && b.speech !== undefined) {
      if (speechBlocked) return
      if (bubbleIsSpeaking(b)) speechBlocked = true
    }
    if (b.kind === 'tool') toolIdx.push(visible.length)
    visible.push(b)
  })
  const hiddenTools = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - CHAT_LIMITS.maxToolBubbles)))
  const capped = hiddenTools.size > 0 ? visible.filter((_, i) => !hiddenTools.has(i)) : visible
  // Display cap applies to intermediate rows (Think/tool) only: prose bubbles
  // are never evicted by a count — the speech queue holds later prose behind
  // the sounding one and the overlay retires finished prose on its own clock.
  const rowIdx: number[] = []
  capped.forEach((b, i) => {
    if (b.kind === 'thinking' || b.kind === 'tool') rowIdx.push(i)
  })
  const hiddenRows = new Set(rowIdx.slice(0, Math.max(0, rowIdx.length - CHAT_LIMITS.maxVisible)))
  const kept = hiddenRows.size > 0 ? capped.filter((_, i) => !hiddenRows.has(i)) : capped
  // The sounding prose bubble owns the primary slot — last in the stack, which
  // the overlay renders nearest the model head with full opacity and the trail
  // — regardless of newer Think/tool rows behind it.
  const speakingIdx = kept.findIndex(b => b.kind === undefined && bubbleIsSpeaking(b))
  if (speakingIdx === -1 || speakingIdx === kept.length - 1) return kept
  const speaking = kept[speakingIdx]
  return [...kept.filter((_, i) => i !== speakingIdx), speaking]
}
