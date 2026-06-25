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
  const list = tools.filter(t => (t as any)._source !== 'mcp').map((t) => ({
    name: t.name,
    description: t.description,
    enabled: state.enabled[t.name] ?? true,
    source: "builtin" as const,
  }));
  return c.json({ tools: list });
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
  return c.json({ ok: true });
});

export default app;
