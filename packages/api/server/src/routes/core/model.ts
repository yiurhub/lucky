// Models — list every configured model with its context window
// + max output tokens. The session-detail modal reads this to
// draw the "X% of context window" usage bar.

import { join } from 'path'
import { Hono } from 'hono'
import { getLuckyDir } from '@lucky/home-paths'
import { getEffectiveProviders, getGlobalDefaultModel, providersVersion } from '@lucky/providers'
import { cachedJsonString } from '@lucky/bootstrap/cache.js'

const app = new Hono()

app.get('/', async (c) => {
  const cfgFile = join(getLuckyDir(), 'config.json')
  // The default is dsh's (read live, no file behind it), so it rides the cache
  // KEY rather than a watched mtime — otherwise a pick in dsh's own selector
  // would leave this list badging the model it replaced.
  const body = await cachedJsonString(`models:list:${providersVersion()}:${getGlobalDefaultModel()}`, [cfgFile], () => {
    const providers = getEffectiveProviders()
    const models: Array<{
      id: string
      provider: string
      contextWindow: number
      maxTokens: number
      displayName?: string
    }> = []
    for (const [providerName, provider] of Object.entries(providers)) {
      for (const model of provider.models) {
        // Drop models that declare a modality but not text — tts/image/audio-only
        // entries must never surface as selectable chat models. A model with no
        // declared input is assumed text-capable (the common chat case).
        if (model.input.length > 0 && !model.input.includes('text')) continue
        models.push({
          id: `${providerName}/${model.id}`,
          provider: providerName,
          contextWindow: model.contextWindow ?? 0,
          maxTokens: model.maxTokens ?? 0,
          displayName: model.name,
        })
      }
    }
    return { defaultModel: getGlobalDefaultModel(), models }
  })
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

export default app
