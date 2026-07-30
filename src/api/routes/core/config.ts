/**
 * Read-only export of ~/.lucky/config.json for the settings UI; the
 * file's mtime watcher picks up edits directly — no HTTP write path.
 * Cache key off config.json mtime so editor saves are visible within
 * one poll instead of waiting for the next manual restart.
 */
import { Hono } from "hono";
import { join } from "path";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import { listMemoryProviders, getActiveProvider } from "@/services/providers/memory/provider.js";

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), "config.json");

app.get("/export", async (c) => {
  const body = await cachedJsonString("config:export", [CONFIG_FILE], async () => loadConfig());
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

/** Memory-provider observability for the settings UI dropdown: the configured
 *  id (config.memory.provider), the actually-active id (runtime registry), and
 *  every discoverable provider. Pure in-memory map state — sub-millisecond, no
 *  fs, so it skips the mtime cache and answers live. */
app.get("/memory-providers", (c) => {
  const configured = loadConfig().memory?.provider;
  const active = getActiveProvider()?.name ?? null;
  return c.json({ configured, active, available: listMemoryProviders() });
});

export default app;
