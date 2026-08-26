// Models — list every configured model with its context window
// + max output tokens. The session-detail modal reads this to
// draw the "X% of context window" usage bar.

import { Hono } from 'hono';
import { join } from 'path';
import { loadConfig, getLuckyDir } from '@/config/index.js';
import { getEffectiveProviders } from '@/services/providers/providers.js';
import { cachedJsonString } from '@/services/bootstrap/cache.js';

const app = new Hono();

app.get('/', async (c) => {
  const providersFile = join(getLuckyDir(), 'providers.json');
  const cfgFile = join(getLuckyDir(), 'config.json');
  const body = await cachedJsonString('models:list', [providersFile, cfgFile], async () => {
    const cfg = loadConfig();
    const providers = getEffectiveProviders();
    const models: Array<{
      id: string;
      provider: string;
      contextWindow: number;
      maxTokens: number;
      displayName?: string;
    }> = [];
    for (const [providerName, provider] of Object.entries(providers)) {
      for (const model of provider.models ?? []) {
        // Drop models that declare a modality but not text — tts/image/audio-only
        // entries must never surface as selectable chat models. A model with no
        // declared input is assumed text-capable (the common chat case).
        if (model.input && model.input.length > 0 && !model.input.includes('text')) continue;
        models.push({
          id: `${providerName}/${model.id}`,
          provider: providerName,
          contextWindow: model.contextWindow ?? 0,
          maxTokens: model.maxTokens ?? 0,
          displayName: model.name,
        });
      }
    }
    return { defaultModel: cfg.defaults?.model?.primary, models };
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

export default app;
