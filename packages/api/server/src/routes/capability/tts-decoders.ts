/** The decoder the streaming TTS engines decode with, and the ffmpeg install
 *  the user asked the product to provide. The refusal in the PUT is the
 *  feature: a decoder the machine cannot run is never selected, so a streaming
 *  engine never answers in a format the server cannot produce. */
import { Hono } from 'hono'
import { z } from 'zod'
import { decoderStatus, ffmpegInstalling, installFfmpeg, selectedDecoder } from '@lucky/tts/decoders.js'
import { loadConfig, writeConfig, reloadConfig } from '@lucky/settings/store.js'

const app = new Hono()

const SelectSchema = z.object({ selected: z.enum(['wasm', 'ffmpeg']) })

function decoders() {
  return { selected: selectedDecoder(), installing: ffmpegInstalling(), decoders: decoderStatus() }
}

app.get('/tts/decoders', c => c.json(decoders()))

app.put('/tts/decoders', async (c) => {
  const parsed = SelectSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const { selected } = parsed.data
  const status = decoderStatus().find(d => d.id === selected)
  if (!status?.available) {
    return c.json({ error: `decoder "${selected}" is not available${status?.detail ? `: ${status.detail}` : ''}` }, 400)
  }
  const cfg = loadConfig()
  // `defaults.tts.decoder`, written through the same load/write/reload pair
  // every other TTS setting uses.
  cfg.defaults.tts.decoder = selected
  writeConfig(cfg)
  reloadConfig()
  return c.json({ ok: true, ...decoders() })
})

app.post('/tts/decoders/ffmpeg/install', c => c.json(installFfmpeg() ? { started: true } : { ok: true }))

export default app
