/** Pure composition of the pet overlay's bubble stack from chat state.
 *
 *  The pet window pushes this list to the overlay window; keeping the
 *  derivation out of the component lets the streaming-merge, thinking,
 *  speech-reveal, peer and tool-cap rules be tested without a DOM. */

import type { ChatMessage } from '@lucky/client-runtime/core/types.js'
import { CHAT_LIMITS } from '@lucky/client-runtime/core/config.js'
import type { BubbleMessage } from './bubble.js'

export interface BubbleStackInput {
  messages: readonly ChatMessage[]
  streaming: string
  peerStreaming: Readonly<Record<string, string>>
  thinkingPhase: { readonly active: boolean; readonly label: string; readonly text: string; readonly id: string }
  notices: readonly { readonly id: string; readonly text: string }[]
  hydrated: boolean
  ttsEnabled: boolean
  autoPlayTTS: boolean
  speech: { readonly revealTo: number; readonly current: string | null } | null
  speechActive: boolean
  speechBase: number
}

export function buildBubbleStack(input: BubbleStackInput): BubbleMessage[] {
  const {
    messages, streaming, peerStreaming, thinkingPhase: phase, notices, hydrated,
    ttsEnabled, autoPlayTTS, speech, speechActive, speechBase,
  } = input
  let activeAI: ChatMessage[] = []
  if (!hydrated) {
    // The round's "active" AI messages follow the LAST user message —
    // anything older is conversation history and never reaches the overlay.
    let lastUserIdx = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === 'user') {
        lastUserIdx = i
        break
      }
    }
    activeAI = (lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : messages)
      .filter(m => m.role === 'ai')
  }
  // Per-peer in-flight bubbles for the active turn (multi-agent delegation).
  const peerBubbles: BubbleMessage[] = Object.entries(peerStreaming)
    .filter(([, text]) => text.length > 0)
    .map(([agent, text]) => ({ id: `peer:${agent}`, text: `@${agent} — ${text}` }))
  // A whitespace-only reasoning delta is not a thought.
  const hasThinkContent = phase.active && phase.text.trim() !== ''
  const ttsActive = ttsEnabled && autoPlayTTS
  // While a live Think row exists it IS the bubble; the stream's empty prose
  // placeholder is dropped from view.
  const visibleAI = hasThinkContent
    ? activeAI.filter(m => m.kind !== undefined || m.text !== '' || !!m.anime)
    : activeAI
  // Streaming merges only into the last prose bubble (kind undefined, no
  // anime HTML payload — a tool/anime card never absorbs the stream).
  let lastProseIdx = -1
  visibleAI.forEach((m, i) => {
    if (m.kind === undefined && !m.anime) lastProseIdx = i
  })
  const allBubbles: BubbleMessage[] = [
    ...visibleAI.map((m, i) => ({
      id: m.id,
      text: i === lastProseIdx ? m.text + streaming : m.text,
      anime: m.anime,
      think: m.think,
      kind: m.kind,
      // The voice is the clock: the live prose bubble paints only what has
      // been spoken, relative to where its text begins in the turn's stream.
      speech: i === lastProseIdx && ttsActive && speechActive
        ? { revealTo: Math.max(0, (speech?.revealTo ?? 0) - speechBase), current: speech?.current ?? null }
        : undefined,
    })),
    ...peerBubbles,
  ]
  // The live Think bubble is appended last — it is the newest activity while
  // reasoning streams; the commit later reuses its id (no remount bloom).
  if (hasThinkContent) {
    allBubbles.push({
      id: phase.id,
      text: phase.label,
      think: phase.text,
      kind: 'thinking',
      running: true,
    })
  }
  // One-shot system notices are their own bubbles (never stream-merged) and
  // always ride at the top of the stack.
  for (const notice of notices) {
    allBubbles.push({ id: notice.id, text: notice.text, kind: 'notice' })
  }
  // Tool-row cap: keep only the newest maxToolBubbles tool rows on the stack.
  const toolIdx: number[] = []
  allBubbles.forEach((b, i) => {
    if (b.kind === 'tool') toolIdx.push(i)
  })
  const hiddenTools = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - CHAT_LIMITS.maxToolBubbles)))
  return hiddenTools.size > 0 ? allBubbles.filter((_, i) => !hiddenTools.has(i)) : allBubbles
}
