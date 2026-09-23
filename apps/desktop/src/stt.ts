// Speech-to-text, the Electron half: the IPC-facing flow main.ts registers.
// The recognizer, the model cache and the downloads are @lucky/stt's — this
// module only turns the calling renderer's WebContents into the sink that
// package reports on, so the renderer keeps receiving exactly the events it
// always has (voice:status / voice:listening / voice:transcript /
// voice:download-done) and a destroyed window stays the package's to swallow.
import type { WebContents } from 'electron'
import type { VoiceSink } from '@lucky/stt'
import * as stt from '@lucky/stt'

function sinkFor(sender: WebContents): VoiceSink {
  return (channel, payload) => {
    sender.send(channel, payload)
  }
}

/** Begin a dictation; `sinkFor(sender)` carries every event back to the window
 *  that asked, including live partials for the streaming model. */
export function startVoice(sender: WebContents, opts: { modelId?: string }): Promise<void> {
  return stt.startVoice(sinkFor(sender), opts)
}

/** Feed one 16 kHz mono 16-bit PCM buffer. Fire-and-forget IPC: the live
 *  session already holds the sink the start call installed, so the sender the
 *  renderer passes is not what the partials go back on. */
export function feedVoice(_sender: WebContents, buf: Buffer): void {
  stt.feedVoice(buf)
}

export function stopVoice(sender: WebContents): void {
  stt.stopVoice(sinkFor(sender))
}

export function downloadVoiceModel(sender: WebContents, modelId: string): Promise<void> {
  return stt.downloadVoiceModel(sinkFor(sender), modelId)
}

export {
  listVoiceModels,
  removeVoiceModel,
  pauseVoiceDownload,
  cancelVoiceDownload,
} from '@lucky/stt'
