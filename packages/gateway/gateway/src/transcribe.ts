/** Inbound voice → words, before a turn sees it. Hermes' gateway does the
 *  same thing in `_enrich_message_with_transcription` (run_inbound.py:2038);
 *  here the recognizer is the one this tree already ships — `@lucky/stt`, the
 *  desktop dictation's own, models and all — and the container is decoded by
 *  the ffmpeg the voice sender already assumes (`media.ts`). Nothing in this
 *  module recognizes speech: it decodes, hands over PCM, and words the result
 *  the way the model reads best. */
import { transcribePcm } from '@lucky/stt'
import { ffmpegBytes } from './media.js'
import type { InboundAttachment } from './types.js'

/** What the model reads when a clip could not be transcribed. Deliberately
 *  silent about why — hermes' rule (run_inbound.py:2006): a reason persisted in
 *  history has the model volunteering setup advice forever after. */
const UNTRANSCRIBED = '[voice message could not be transcribed automatically]'

/** What it reads when the recognizer heard nothing at all (silence, a cut-off
 *  clip). Empty quotes make the agent answer nothing and loop (#41603 in
 *  hermes), so this one sentinel stands in for the whole clip. */
const EMPTY =
  '[The user sent a voice message but it came through empty or inaudible — ' +
  'speech-to-text returned no words. Do not guess at the content; ask the user ' +
  'to resend or type it out.]'

/** One inbound message's voice notes, transcribed. Returns the block to put in
 *  front of the turn's own text, the attachments transcription did not consume
 *  (they ride the turn as image/file blocks), and the lines to echo back into
 *  the chat — hermes' `stt_echo_transcripts`. */
export async function transcribeInbound(
  attachments: InboundAttachment[] | undefined,
  echo: boolean,
  isDuplicate?: (text: string) => boolean,
): Promise<{ prefix: string; rest: InboundAttachment[]; echo: string[]; dropped: number }> {
  const rest: InboundAttachment[] = []
  const notes: string[] = []
  const transcripts: string[] = []
  let dropped = 0
  for (const a of attachments ?? []) {
    if (a.kind !== 'voice') {
      rest.push(a)
      continue
    }
    // QQ ships its own transcript; Hermes trusts it before running STT.
    const given = typeof a.transcript === 'string' ? a.transcript.trim() : ''
    if (given) {
      if (isDuplicate?.(given)) {
        dropped += 1
        continue
      }
      notes.push(`"${given}"`)
      continue
    }
    if (!a.data) {
      rest.push(a)
      continue
    }
    // Whatever the platform sent — ogg/opus, amr, silk, wav, mpeg — as the
    // 16 kHz mono s16le the recognizer takes. Null when ffmpeg is missing or
    // the bytes are not audio this build can read.
    const pcm = await ffmpegBytes(Buffer.from(a.data, 'base64'), '.bin',
      ['-ar', '16000', '-ac', '1', '-f', 's16le'], '.pcm')
    const text = pcm ? await transcribePcm(pcm).catch(() => '') : ''
    if (!text.trim()) {
      // Undecodable, or decoded and heard nothing: the model gets a note either
      // way, because a silent drop would read as "nothing was sent" — and the
      // clip itself keeps riding the turn, so the saved bytes are reachable
      // (hermes caches an untranscribed voice the same way, run_inbound.py:2006).
      notes.push(pcm ? EMPTY : UNTRANSCRIBED)
      rest.push(a)
      continue
    }
    // Hermes suppresses a repeated STT output for the same recent utterance
    // (run.py `_is_duplicate_voice_transcript`): the clip is not echoed and
    // does not open a second turn.
    if (isDuplicate?.(text)) {
      dropped += 1
      continue
    }
    // A plain quoted line, never a "the user sent a voice message…" wrapper:
    // hermes found the wrapper read as a meta-instruction and had the model
    // comment on voice mode instead (run_inbound.py:2037). The block it lands
    // in rides above whatever the sender typed (`_prepend_media_prefix`, :1999).
    notes.push(`"${text}"`)
    transcripts.push(text)
  }
  return {
    prefix: notes.length ? `${notes.join('\n\n')}\n\n` : '',
    rest,
    echo: echo ? transcripts.map(t => `🎙️ "${t}"`) : [],
    dropped,
  }
}
