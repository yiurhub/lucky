/** Field-level equality for the pet overlay's bubble payloads. The overlay
 *  receives the list over BroadcastChannel, whose structured clone mints
 *  fresh object identities every push, so identity comparison would re-render
 *  every settled bubble; compare the fields the bubble actually paints. */
import type { BubbleMessage } from './bubble.js'

export function sameBubbleMessage(a: BubbleMessage, b: BubbleMessage): boolean {
  if (a === b) return true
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
