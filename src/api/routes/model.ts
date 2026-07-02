// Models — list every configured model with its context window
// + max output tokens. The session-detail modal reads this to
// draw the "X% of context window" usage bar.

import { Hono } from "hono";
import { loadConfig } from "@/config/index.js";
import { getEffectiveProviders } from "@/services/providers.js";

const app = new Hono();

app.get("/", (c) => {
  const cfg = loadConfig();
  const providers = getEffectiveProviders();
  const models: Array<{ id: string; provider: string; contextWindow: number; maxTokens: number; displayName?: string }> = [];
  for (const [providerName, provider] of Object.entries(providers)) {
    for (const model of provider.models ?? []) {
      models.push({
        id: `${providerName}/${model.id}`,
        provider: providerName,
        contextWindow: model.contextWindow ?? 0,
        maxTokens: model.maxTokens ?? 0,
        displayName: model.name,
      });
    }
  }
  return c.json({ defaultModel: cfg.defaults?.model?.primary, models });
});

export default app;
