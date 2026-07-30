/** Live2D model HTTP routes. Lists the model directories under
 *  ~/.lucky/live2d/ so the lucky-live2d persona modal can populate its
 *  Live2D-model dropdown straight from the backend — the single owner of the
 *  on-disk model tree — instead of the Electron main process's local IPC. A
 *  directory counts as a model when it (recursively) holds a Cubism manifest
 *  (*.model3.json), matching the renderer's own model resolution. */

import { Hono } from "hono";
import { readdir } from "fs/promises";
import { join } from "path";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import { getLuckyDir } from "@/config/index.js";

const LIVE2D_DIR = join(getLuckyDir(), "live2d");

const app = new Hono();

// Cubism manifest + prune list. Mirrors the renderer's MODEL_GLOBS /
// MODEL_SKIP_DIRS (lucky-live2d src/shared/app-config.ts) — kept in sync
// manually like the inlined findGitBash, since the two repos share no package.
const MODEL3_RE = /\.model3\.json$/i;
const SKIP_DIRS = new Set(["node_modules"]);

/** Walk `root`, collecting every directory that directly holds a Cubism
 *  manifest, each returned as its path relative to LIVE2D_DIR using forward
 *  slashes — the same form persona.json stores in `live2d_model` (e.g.
 *  "lucky/model" for ~/.lucky/live2d/lucky/model/). That relative path is both
 *  the dropdown value the persona modal binds to and the literal written to
 *  disk, so a stored binding round-trips instead of mismatching a top-level-
 *  only option list. Hidden dirs and node_modules are pruned. */
async function findModelDirs(
  root: string,
  rel: string,
): Promise<Array<{ id: string; name: string }>> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ id: string; name: string }> = [];
  // rel === "" means the manifest sits directly in LIVE2D_DIR root — not a
  // usable binding (an empty live2d_model is the "default" sentinel), so skip
  // it rather than emit a "" option that collides with the modal's default row.
  if (rel && entries.some((e) => e.isFile() && MODEL3_RE.test(e.name))) {
    out.push({ id: rel, name: rel });
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    out.push(...(await findModelDirs(join(root, e.name), childRel)));
  }
  return out;
}

async function listModels(): Promise<Array<{ id: string; name: string }>> {
  return findModelDirs(LIVE2D_DIR, "");
}

app.get("/models", async (c) => {
  // Keyed off the live2d dir mtime — adding/removing a model dir bumps it, so
  // the cache invalidates exactly when the list could change.
  const body = await cachedJsonString("live2d:models", [LIVE2D_DIR], async () => ({
    models: await listModels(),
  }));
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

export default app;
