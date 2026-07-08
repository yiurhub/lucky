/** Agent HTTP routes — list / inspect / spawn / send / kill. Backed by the
 *  in-memory agent registry (`src/agents/registry.ts`); the live2d frontend
 *  uses this to bind one window per registered agent. Sending a message
 *  blocks until the agent replies (synchronous invoke) — the frontend can
 *  switch to a streaming variant when it needs incremental chunks. */

import { Hono } from "hono";
import { z } from "zod";
import * as registry from "@/agents/registry.js";
import { invoke } from "@/agents/index.js";
import { createSession } from "@/services/sessions.js";
import logger from "@/utils/logger.js";

const log = logger("agents-route");

const app = new Hono();

app.get("/", (c) => {
  const agents = registry.listAgents().map((a) => ({
    name: a.name,
    sessionId: a.sessionId,
    parentName: a.parentName,
    status: a.status,
    description: a.description,
    createdAt: a.createdAt,
    lastActiveAt: a.lastActiveAt,
  }));
  return c.json({ agents });
});

app.get("/:name", (c) => {
  const a = registry.getAgent(c.req.param("name"));
  if (!a) return c.json({ error: "not found" }, 404);
  return c.json(a);
});

const CreateBody = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  persona: z.string().optional(),
  model: z.string().optional(),
  parentName: z.string().optional(),
});

app.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = CreateBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  if (registry.getAgent(parsed.data.name)) return c.json({ error: "name in use" }, 409);
  const sessionId = parsed.data.parentName
    ? registry.getAgent(parsed.data.parentName)?.sessionId ?? "main"
    : `agent-${parsed.data.name}-${Date.now().toString(36)}`;
  if (parsed.data.parentName && !registry.getAgent(parsed.data.parentName)) {
    await createSession(sessionId);
  }
  registry.registerAgent({
    name: parsed.data.name,
    sessionId,
    parentName: parsed.data.parentName,
    persona: parsed.data.persona ?? "lucky",
    model: parsed.data.model ?? "",
    description: parsed.data.description ?? "",
    status: "idle",
  });
  return c.json({ ok: true, name: parsed.data.name }, 201);
});

const MessageBody = z.object({
  prompt: z.string().min(1),
  mode: z.enum(["default", "plan", "accept-edits", "bypass-permissions"]).optional(),
});

app.post("/:name/messages", async (c) => {
  const name = c.req.param("name");
  const a = registry.getAgent(name);
  if (!a) return c.json({ error: "agent not found" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = MessageBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body" }, 400);
  registry.setAgentStatus(name, "running");
  try {
    const gen = await invoke(parsed.data.prompt, {
      sessionId: a.sessionId,
      streaming: true,
      agentName: name,
      mode: parsed.data.mode,
    });
    const acc: string[] = [];
    for await (const chunk of gen as AsyncGenerator<any>) {
      if (typeof chunk === "string") acc.push(chunk);
      else if (chunk?.type === "token") acc.push(chunk.content ?? "");
    }
    const text = acc.join("").slice(0, 8000) || "(no output)";
    registry.setAgentStatus(name, "done");
    return c.json({ ok: true, agent: name, text });
  } catch (e: any) {
    registry.setAgentStatus(name, "failed");
    log.error({ err: e?.message, agent: name }, "agent message failed");
    return c.json({ error: e?.message ?? String(e) }, 500);
  }
});

app.delete("/:name", (c) => {
  const name = c.req.param("name");
  if (name === "main") return c.json({ error: "cannot delete main" }, 400);
  if (!registry.getAgent(name)) return c.json({ error: "not found" }, 404);
  registry.unregisterAgent(name);
  return c.json({ ok: true });
});

export default app;
