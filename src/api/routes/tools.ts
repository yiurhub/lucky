// Tools — list / toggle.
//
// The agent runtime registers every builtin + skill + MCP tool
// into a single `tools` array. This route exposes that list so
// the live2d settings window's Tools tab can render it without
// the renderer having to ship its own copy.
//
// Toggle persists to ~/.lucky/tools.json. Builtin tools are
// always re-enabled on next agent init (the registry re-creates
// them); skill + MCP tools honour the persisted state.

import { Hono } from "hono";
import { z } from "zod";
import { tools } from "@/agents/tools.js";
import { writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { dispatch, EVENTS } from "@/services/events.js";
import { cachedJson, cachedJsonString, invalidate } from "@/services/cache.js";
import logger from "@/utils/logger.js";

const log = logger("tools-route");

const TOOLS_FILE = join(getLuckyDir(), "tools.json");

interface ToolState { enabled: Record<string, boolean> }

async function loadState(): Promise<ToolState> {
  return cachedJson<ToolState>("tools:state", TOOLS_FILE, async () => {
    try {
      const fs = await import("fs/promises");
      return JSON.parse(await fs.readFile(TOOLS_FILE, "utf-8")) as ToolState;
    } catch {
      return { enabled: {} };
    }
  });
}

function saveState(s: ToolState): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(TOOLS_FILE, JSON.stringify(s, null, 2));
  // Both cache keys are keyed off the same file mtime, so the
  // writeFileSync above invalidates them on the next read without
  // needing explicit invalidate() calls. Kept here as a belt-and-
  // suspenders bypass for callers that batch many toggles and want
  // a fresh read before the mtime check fires.
  invalidate("tools:state");
  invalidate("tools:list");
}

const app = new Hono();

app.get("/", async (c) => {
  // The renderer polls this on every settings paint. Pre-serialise
  // the full response so cache hits skip both the file read and
  // JSON.stringify — only the cache lookup + send remain.
  const body = await cachedJsonString("tools:list", [TOOLS_FILE], async () => {
    const state = await loadState();
    // Tag each tool with its real source (builtin vs mcp-injected) so the
    // settings Tools tab can group by provenance. MCP tools are included so the
    // user can SEE them grouped; the frontend renders that group read-only
    // (they live/die with their server, so a per-tool ON/OFF would mislead).
    const list = tools.map((t) => {
      const isMcp = (t as any)._source === "mcp";
      return {
        name: t.name,
        description: t.description,
        enabled: state.enabled[t.name] ?? true,
        source: (isMcp ? "mcp" : "builtin") as "builtin" | "mcp",
        // Originating server name (stamped by mcp-client at probe time) so the
        // Tools tab's MCP group can show which server each tool belongs to.
        mcpServer: isMcp ? ((t as any)._mcpServer as string | undefined) : undefined,
      };
    });
    // Expose the raw toggle map so the frontend can read the enabled state of
    // renderer-side (live2d) tools, which aren't in the backend `tools` array.
    return { tools: list, enabled: state.enabled };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

const ToggleSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
});

app.post("/toggle", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = ToggleSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const state = await loadState();
  state.enabled[parsed.data.name] = parsed.data.enabled;
  saveState(state);
  log.info({ name: parsed.data.name, enabled: parsed.data.enabled }, "tool toggled");
  dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

export default app;
