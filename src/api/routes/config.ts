/**
 * Read-only export of ~/.lucky/config.json for the settings UI; the
 * file's mtime watcher picks up edits directly — no HTTP write path.
 */
import { Hono } from "hono";
import { loadConfig } from "@/config/index.js";

const app = new Hono();

app.get("/export", (c) => {
  return c.json(loadConfig());
});

export default app;
