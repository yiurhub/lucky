// Config — read-only export of ~/.lucky/config.json.
//
// The live2d settings window's "Backend" panel renders this
// payload as a read-only JSON tree. We return the raw config
// (not a schema-stripped view) so the renderer can highlight
// every key the user has, including ones the renderer doesn't
// know about yet. Schema validation is the source-of-truth's
// job (Zod on load); this endpoint is a passthrough.
//
// Editing is intentionally NOT exposed through HTTP — the user
// edits `~/.lucky/config.json` directly and the file's mtime
// watcher picks up the change.

import { Hono } from "hono";
import { loadConfig } from "@/config/index.js";

const app = new Hono();

app.get("/export", (c) => {
  return c.json(loadConfig());
});

export default app;
