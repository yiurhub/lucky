/**
 * Read + targeted-write of ~/.lucky/config.json for the settings UI; the
 * file's mtime watcher picks up edits directly — no full-file HTTP write
 * path. Cache key off config.json mtime so editor saves are visible within
 * one poll instead of waiting for the next manual restart.
 */
import { join } from 'path';
import { Hono } from 'hono';
import { loadConfig, getLuckyDir } from '@/config/index.js';
import { cachedJsonString } from '@/services/bootstrap/cache.js';

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), 'config.json');

app.get('/export', async (c) => {
  const body = await cachedJsonString('config:export', [CONFIG_FILE], async () => loadConfig());
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

export default app;
