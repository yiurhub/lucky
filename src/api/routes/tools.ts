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
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { dispatch, EVENTS } from "@/services/events.js";
import logger from "@/utils/logger.js";

const log = logger("tools-route");

const TOOLS_FILE = join(getLuckyDir(), "tools.json");

interface ToolState { enabled: Record<string, boolean> }

function loadState(): ToolState {
  try {
    if (!existsSync(TOOLS_FILE)) return { enabled: {} };
    return JSON.parse(readFileSync(TOOLS_FILE, "utf-8"));
  } catch {
    return { enabled: {} };
  }
}

function saveState(s: ToolState): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(TOOLS_FILE, JSON.stringify(s, null, 2));
}

const app = new Hono();

app.get("/", (c) => {
  const state = loadState();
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
  return c.json({ tools: list, enabled: state.enabled });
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
  const state = loadState();
  state.enabled[parsed.data.name] = parsed.data.enabled;
  saveState(state);
  log.info({ name: parsed.data.name, enabled: parsed.data.enabled }, "tool toggled");
  dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

export default app;
