/** Hermes `prepare_tts_text` (base.py:3007): chat markdown → a spoken script.
 *  Fenced blocks and think blocks are dropped and emphasis markers stripped so
 *  a reply is never read out loud with its formatting. */
export function prepareSpokenText(text: string): string {
  return text
    .replace(/<think[\s>][\s\S]*?<\/think>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
