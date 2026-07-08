/** Agent HTTP routes — list / inspect / spawn / send / kill. Backed by the
 *  in-memory agent registry (`src/agents/registry.ts`); the live2d frontend
 *  uses this to bind one window per registered agent. Sending a message
 *  blocks until the agent replies (synchronous invoke) — the frontend can
 *  switch to a streaming variant when it needs incremental chunks. */

import { Hono } from "hono";
import { z } from "zod";
import * as registry from "@/agents/registry.js";
import { invoke, type StreamChunk, type InvokeOptions } from "@/agents/index.js";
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
  /** Optional. Bind the new agent to an existing session (so the agent
   *  inherits that session's history) instead of allocating a fresh one.
   *  Must not collide with a session another live agent already owns —
   *  otherwise two agents would share conversation state. */
  sessionId: z.string().optional(),
});

app.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = CreateBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  if (registry.getAgent(parsed.data.name)) return c.json({ error: "name in use" }, 409);

  // Resolve which session this agent belongs to, in priority order:
  //   1. Explicit `sessionId` from the caller — bind to an existing
  //      session they want the new agent to inherit.
  //   2. `parentName` set + parent registered → share parent's session
  //      (sub-agent convention; the parent already knows how to talk
  //      to this name and the child's history piggy-backs on the parent).
  //   3. Otherwise → fresh session. createSession() with no id picks
  //      `crypto.randomUUID()` for us — no hand-rolled id scheme here.
  let sessionId: string;
  if (parsed.data.sessionId) {
    sessionId = parsed.data.sessionId;
  } else if (parsed.data.parentName) {
    const parent = registry.getAgent(parsed.data.parentName);
    if (!parent) return c.json({ error: `parent "${parsed.data.parentName}" not found` }, 400);
    sessionId = parent.sessionId;
  } else {
    // createSession requires an id; pass a fresh UUID so each
    // independent agent gets its own session. (The id || randomUUID
    // fallback inside createSession also handles this — passing one
    // explicitly here makes the intent obvious.)
    sessionId = (await createSession(crypto.randomUUID())).id;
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
  return c.json({ ok: true, name: parsed.data.name, sessionId }, 201);
});

const MessageBody = z.object({
  prompt: z.string().min(1),
  mode: z.enum(["default", "plan", "accept-edits", "bypass-permissions"]).optional(),
  /** Other agent names that should also reply, in array order. The target
   *  (`name`) runs first; each `cc` agent then sees the user message AND
   *  every earlier agent's reply in its own session history before
   *  answering. */
  cc: z.array(z.string().min(1)).optional(),
});

/** Run one agent and collect its final text. Streaming mode — same as
 *  the legacy single-agent path — so the LLM can short-circuit early
 *  on interrupts. Errors are caught and surfaced as `(error: …)` text
 *  so the multi-agent batch can continue with the next peer. */
async function runOneAgent(name: string, prompt: string, mode: InvokeOptions["mode"]): Promise<string> {
  const a = registry.getAgent(name);
  if (!a) throw new Error(`agent "${name}" not registered`);
  registry.setAgentStatus(name, "running");
  try {
    const gen = await invoke(prompt, {
      sessionId: a.sessionId,
      streaming: true,
      agentName: name,
      mode,
    });
    const acc: string[] = [];
    for await (const chunk of gen as AsyncGenerator<StreamChunk>) {
      if (typeof chunk === "string") acc.push(chunk);
      else if (chunk?.type === "token") acc.push(chunk.content ?? "");
    }
    const text = acc.join("").slice(0, 8000) || "(no output)";
    registry.setAgentStatus(name, "done");
    return text;
  } catch (e: any) {
    registry.setAgentStatus(name, "failed");
    log.error({ err: e?.message, agent: name }, "agent message failed");
    return `(error: ${e?.message ?? String(e)})`;
  }
}

app.post("/:name/messages", async (c) => {
  const name = c.req.param("name");
  const a = registry.getAgent(name);
  if (!a) return c.json({ error: "agent not found" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = MessageBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body" }, 400);
  const { prompt, mode, cc } = parsed.data;

  // No cc → legacy single-agent path; preserves the existing shape so
  // current callers (and the frontend's no-mention default) keep working.
  if (!cc || cc.length === 0) {
    registry.setAgentStatus(name, "running");
    try {
      const text = await runOneAgent(name, prompt, mode);
      return c.json({ ok: true, agent: name, text });
    } catch (e: any) {
      registry.setAgentStatus(name, "failed");
      return c.json({ error: e?.message ?? String(e) }, 500);
    }
  }

  // Validate every cc peer up front — fail fast on a typo before we
  // start sequencing real work.
  for (const peer of cc) {
    if (!registry.getAgent(peer)) return c.json({ error: `cc agent "${peer}" not found` }, 404);
  }
  const order = [name, ...cc];

  // Each peer's own invoke() appends its own HumanMessage — we DON'T
  // mirror prior replies into peer checkpoints via updateAgentState:
  // doing so leaves an assistant message BEFORE the next peer's
  // HumanMessage on disk, which the LLM reads as an out-of-order turn
  // ("assistant replied before the user asked"). Instead, fold prior
  // peer replies into the prompt prefix for the next peer, so each
  // peer's checkpoint stays internally consistent.
  const replies: Array<{ agent: string; text: string }> = [];
  for (let i = 0; i < order.length; i++) {
    const peer = order[i];
    const prior = replies;
    const peerPrompt = prior.length === 0
      ? prompt
      : `${prompt}\n\n---\nEarlier replies in this turn:\n${prior.map((r) => `[${r.agent}]: ${r.text}`).join("\n\n")}`;
    const text = await runOneAgent(peer, peerPrompt, mode);
    replies.push({ agent: peer, text });
  }

  return c.json({ ok: true, target: name, replies });
});

app.delete("/:name", (c) => {
  const name = c.req.param("name");
  if (name === "main") return c.json({ error: "cannot delete main" }, 400);
  if (!registry.getAgent(name)) return c.json({ error: "not found" }, 404);
  registry.unregisterAgent(name);
  return c.json({ ok: true });
});

export default app;
