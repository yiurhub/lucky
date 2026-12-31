// Pure projection of the pet chat slice onto the overlay's bubble stack.
// Pet is the single source of truth; the overlay owns no chat state.

import { CHAT_LIMITS } from '@lucky/client-runtime/core/config.js'
import type { TtsSpeechState } from '@lucky/client-runtime/tts/queue.js'
import type { ChatState } from '@lucky/client-runtime/stores/index.js'
import type { BubbleMessage } from './bubble.js'

/** Build the visible-overlay stack for the active round: AI prose, committed
 *  think/tool rows, per-peer streams, and the live reasoning phase. The voice
 *  is the clock for the newest prose bubble while a turn is spoken. */
export function deriveBubbleStack(
  chatState: Pick<
    ChatState,
    'messages' | 'streaming' | 'peerStreaming' | 'thinkingPhase' | 'ttsEnabled' | 'autoPlayTTS'
  >,
  speech: TtsSpeechState | null,
  speechActive: boolean,
  speechBase: number,
): BubbleMessage[] {
  // "Active" = AI messages after the last user message; older rows are history.
  let lastUserIdx = -1
  for (let i = chatState.messages.length - 1; i >= 0; i--) {
    if (chatState.messages[i].role === 'user') {
      lastUserIdx = i
      break
    }
  }
  const afterLastUser = lastUserIdx >= 0 ? chatState.messages.slice(lastUserIdx + 1) : chatState.messages
  const activeAI = afterLastUser.filter(m => m.role === 'ai')
  const streaming = chatState.streaming
  const peerEntries = Object.entries(chatState.peerStreaming).filter(([, text]) => text.length > 0)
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
    ...visibleAI.map((m, i) => ({
      id: m.id,
      text: i === lastProseIdx ? m.text + streaming : m.text,
      anime: m.anime,
      think: m.think,
      kind: m.kind,
      // The voice is the clock: the live prose bubble paints only what has
      // been spoken; once the turn's speech ends the field drops so the full
      // reply paints and no empty bubble trails it.
      speech: i === lastProseIdx && ttsActive && speechActive
        ? { revealTo: Math.max(0, (speech?.revealTo ?? 0) - speechBase), current: speech?.current ?? null }
        : undefined,
    })),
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
  // Cap only tool rows; prose / thinking / peer bubbles are unaffected.
  const toolIdx: number[] = []
  bubbles.forEach((b, i) => {
    if (b.kind === 'tool') toolIdx.push(i)
  })
  const hiddenTools = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - CHAT_LIMITS.maxToolBubbles)))
  return hiddenTools.size > 0 ? bubbles.filter((_, i) => !hiddenTools.has(i)) : bubbles
}
