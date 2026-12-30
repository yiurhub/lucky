// Speech-to-text, the Electron half: the IPC-facing flow main.ts registers.
// The desktop main process has no dsh host tree, so it mounts a small Cordis
// context with the @lucky/stt service and the builtin sherpa-onnx provider
// plugin. This module turns the calling renderer's WebContents into the sink
// the service reports on, keeping the renderer's voice:* events unchanged.
import { Context } from '@deepseek-ai/cordis'
import type { WebContents } from 'electron'
import SttService, { type VoiceSink } from '@lucky/stt'
import {
  apply as applyDefaultStt,
  inject as defaultSttInject,
  name as defaultSttName,
} from '@lucky/stt-default'

let service: SttService | null = null
let ready: Promise<SttService> | null = null
/** Bumped by stop so a start still waiting for the Cordis context is dropped. */
let startSeq = 0

function sttService(): Promise<SttService> {
  ready ??= (async () => {
    const ctx = new Context()
    await ctx.plugin(SttService)
    await ctx.plugin({
      name: defaultSttName,
      inject: [...defaultSttInject],
      apply: applyDefaultStt,
    })
    const resolved = ctx.get('stt') as SttService
    service = resolved
    return resolved
  })()
  return ready
}

function sinkFor(sender: WebContents): VoiceSink {
  return (channel, payload) => {
    sender.send(channel, payload)
  }
}

/** Begin a dictation; `sinkFor(sender)` carries every event back to the window
 *  that asked, including live partials for the streaming model. */
export async function startVoice(sender: WebContents, opts: { modelId?: string }): Promise<void> {
  const token = ++startSeq
  const stt = await sttService()
  if (token !== startSeq) return
  await stt.startVoice(sinkFor(sender), opts)
}

/** Feed one 16 kHz mono 16-bit PCM buffer. Fire-and-forget IPC: the live
 *  session already holds the sink the start call installed, so the sender the
 *  renderer passes is not what the partials go back on. */
export function feedVoice(_sender: WebContents, buf: Buffer): void {
  service?.feedVoice(buf)
}

export function stopVoice(sender: WebContents): void {
  startSeq += 1
  service?.stopVoice(sinkFor(sender))
}

export async function downloadVoiceModel(sender: WebContents, modelId: string): Promise<void> {
  return (await sttService()).downloadVoiceModel(sinkFor(sender), modelId)
}

export async function listVoiceModels() {
  return (await sttService()).listVoiceModels()
}

export async function removeVoiceModel(modelId: string): Promise<void> {
  return (await sttService()).removeVoiceModel(modelId)
}

export async function pauseVoiceDownload(modelId: string): Promise<boolean> {
  return (await sttService()).pauseVoiceDownload(modelId)
}

export async function cancelVoiceDownload(modelId: string): Promise<boolean> {
  return (await sttService()).cancelVoiceDownload(modelId)
}
