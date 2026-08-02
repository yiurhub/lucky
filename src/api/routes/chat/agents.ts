/** Agent HTTP routes — list / inspect / spawn / send / kill. Backed by the
 *  in-memory agent registry (`src/agents/registry.ts`); the live2d frontend
 *  uses this to bind one window per registered agent. Sending a message
 *  blocks until the agent replies (synchronous invoke) — the frontend can
 *  switch to a streaming variant when it needs incremental chunks. */

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import * as registry from "@/agents/core/registry.js";
import { invoke, type StreamChunk, type InvokeOptions } from "@/agents/index.js";
import { truncateSafe } from "@/utils/token/truncate.js";
import { createSession, deleteSession, resetSession, getActiveSessionId, getSession } from "@/services/session/sessions.js";
import { getPersona } from "@/services/persona/persona.js";
import { writeAgent, deleteAgentFile, listAgentDefs } from "@/services/bootstrap/agent-store.js";
import logger from "@/utils/logger.js";

const log = logger("agents-route");

const app = new Hono();

app.get("/", async (c) => {
  // Materialize the default "main" agent before listing. The registry is
  // lazy — main self-fills only via getAgentOrMain, which the list path
  // never used to hit — so without this a fresh boot returns [] and the
  // live2d agents panel renders empty with nothing to select.
  await registry.getAgentOrMain("main");
  // Reattach persisted agent defs (~/.lucky/agents/*.json) that aren't yet
  // in the in-memory registry. Defs are durably written on POST/DELETE but
  // only loaded back here — the documented lazy-load point — so without
  // this a fresh boot lists none of the user's saved agents (only main +
  // live-spawned ones). listAgentDefs is mtime-cached, so repeated listings
  // are a stat. Idempotent: skips names already registered so a live agent's
  // runtime fields (status / pendingApproval / timestamps) survive.
  const defs = await listAgentDefs();
  for (const def of defs) {
    if (!registry.getAgent(def.name)) {
      registry.registerAgent({
        name: def.name,
        sessionId: def.sessionId,
        parentName: def.parentName,
        persona: def.persona,
        model: def.model,
        description: def.description,
        status: "idle",
      });
    }
  }
  const agents = await Promise.all(registry.listAgents().map(async (a) => ({
    name: a.name,
    sessionId: a.sessionId,
    parentName: a.parentName,
    status: a.status,
    description: a.description,
    createdAt: a.createdAt,
    lastActiveAt: a.lastActiveAt,
    pendingApproval: a.pendingApproval,
    personaName: (await getPersona(a.persona))?.name ?? null,
  })));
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
  // Persist the definition so the agent comes back on restart. Runtime
  // fields (status / pendingApproval / pendingCommand / timestamps)
  // stay memory-only — recomputed on load. `main` is registered in
  // bootstrap directly and never reaches this path.
  await writeAgent({
    name: parsed.data.name,
    sessionId,
    parentName: parsed.data.parentName,
    persona: parsed.data.persona ?? "lucky",
    model: parsed.data.model ?? "",
    description: parsed.data.description ?? "",
  });
  return c.json({ ok: true, name: parsed.data.name, sessionId }, 201);
});

const MessageBody = z.object({
  // Empty is valid ONLY on a resume — the turn continues from its last
  // interrupt, so there's no new user text to send. The refine below still
  // requires a prompt (or content) on a fresh turn; mirrors /api/v1/chat.
  prompt: z.string().default(""),
  /** Multimodal content blocks (OpenAI shape: text / image_url / input_audio /
   *  file). When present, takes precedence over `prompt` for the turn's
   *  HumanMessage — attachments are inlined as data URLs and externalised to
   *  blob storage at checkpoint time. No separate
   *  upload route: the data URL rides inline and is deduped by sha1. */
  content: z.array(z.any()).optional(),
  mode: z.enum(["default", "plan", "accept-edits", "bypass-permissions"]).optional(),
  /** Stream the single-agent turn as SSE (mirrors /api/v1/chat). */
  stream: z.boolean().optional(),
  /** Client-supplied id for the turn's HumanMessage - the backend honors it
   *  verbatim so the client can delete/edit the just-sent user message without
   *  a round-trip. See ChatRequestSchema.userMessageId. */
  userMessageId: z.string().optional(),
  /** Continue generating the last assistant message (no new HumanMessage). */
  continue: z.boolean().optional(),
  /** Resume a paused turn (tool approval / ask tool). Only honored on the
   *  stream path; the agent continues from its last interrupt instead of
   *  starting a new turn, so `prompt` is ignored when `resume` is present.
   *  Field set mirrors `ChatRequestSchema.resume` — `answers` carries the
   *  CC AskUserQuestion multi-question reply so the backend ask tool
   *  receives the questionText → answer map verbatim. Without it zod
   *  strips the field and the ask tool falls back to "(no answer)". */
  resume: z.object({
    behavior: z.enum(["allow", "deny"]).optional(),
    option: z.enum(["accept-once", "accept-session", "reject"]).optional(),
    destination: z.enum(["userSettings", "projectSettings", "localSettings", "session"]).optional(),
    selected: z.number().optional(),
    custom: z.string().optional(),
    feedback: z.string().optional(),
    /** ask tool interrupt (CC-parity multi-question): questionText → answer. */
    answers: z.record(z.string(), z.string()).optional(),
  }).optional(),
}).refine((b) => b.resume !== undefined || b.continue === true || b.prompt.length > 0 || (b.content?.length ?? 0) > 0, {
  message: "prompt or content is required unless resuming or continuing",
  path: ["prompt"],
});

/** Run one agent and collect its final text. Streaming under the hood so the
 *  LLM can short-circuit early on interrupts. Errors are caught and surfaced
 *  as `(error: …)` text; a client abort (Stop button, Hono disconnect) is
 *  reflected as `(stopped)` so the caller can tell a user cancel apart from a
 *  real failure — the status flip mirrors the `subagent` tool's peer-dispatch
 *  path. */
async function runOneAgent(
  name: string,
  prompt: string,
  mode: InvokeOptions["mode"],
  signal?: AbortSignal,
  content?: any[],
): Promise<string> {
  const a = registry.getAgent(name);
  if (!a) throw new Error(`agent "${name}" not registered`);
  registry.setAgentStatus(name, "running");
  try {
    const gen = await invoke(prompt, {
      sessionId: a.sessionId,
      streaming: true,
      agentName: name,
      mode,
      content,
      // Buffered (non-SSE) replies can't surface an approval to anyone —
      // run unattended so an interactive tool never dead-ends the turn.
      unattended: true,
      signal,
    });
    const acc: string[] = [];
    for await (const chunk of gen as AsyncGenerator<StreamChunk>) {
      if (signal?.aborted) break;
      if (typeof chunk === "string") acc.push(chunk);
      else if (chunk?.type === "token") acc.push(chunk.content ?? "");
    }
    if (signal?.aborted) {
      registry.setAgentStatus(name, "idle");
      return "(stopped)";
    }
    const text = truncateSafe(acc.join(""), 8000) || "(no output)";
    registry.setAgentStatus(name, "done");
    return text;
  } catch (e: any) {
    if (signal?.aborted || e?.name === "AbortError") {
      registry.setAgentStatus(name, "idle");
      return "(stopped)";
    }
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
  const { prompt, mode, resume, content, userMessageId, continue: continueFlag } = parsed.data;
  // Starting a fresh turn or resuming a paused one — either way the prior
  // pending approval is no longer the live decision. Clear it so a frontend
  // reload during this turn doesn't rehydrate a stale card.
  registry.setPendingApproval(name, null);

  // Streaming single-agent turn — SSE wire identical to /api/v1/chat
  // (token / message_start / tool_start / tool_end / thinking / interrupt /
  // phase / error, terminated by [DONE]). Each chunk is tagged with the
  // owning agent so a multi-agent stream could route parts to threads later.
  if (parsed.data.stream) {
    return streamSSE(c, async (sse) => {
      // Plumb client disconnect to the LLM fetch so a closed window can't
      // keep a provider connection open behind the server's back.
      const controller = new AbortController();
      let closed = false;
      sse.onAbort(() => {
        closed = true;
        if (!controller.signal.aborted) controller.abort();
      });
      const safeWriteSSE = async (data: string): Promise<void> => {
        if (closed) return;
        try { await sse.writeSSE({ data }); } catch { closed = true; }
      };
      registry.setAgentStatus(name, "running");
      try {
        // Claude Code model: the home agent's system prompt is STATIC. Peer
        // replies are never spliced into it (that was the wrong path — Claude
        // Code returns a subagent's output as a tool_result message, not a
        // system-prompt rewrite). @mentioned peers stay in the prompt text;
        // the home LLM reaches them via its `subagent` tool, whose result
        // flows back to the model as a tool_result — exactly how the Task
        // tool behaves in Claude Code. No deterministic pre-fan-out, no
        // per-turn system mutation.
        const gen = await invoke(continueFlag ? "" : (resume ? "" : prompt), {
          sessionId: a.sessionId,
          streaming: true,
          agentName: name,
          mode,
          content,
          signal: controller.signal,
          ...(resume ? { resume } : {}),
          ...(continueFlag ? { continue: true } : {}),
          ...(userMessageId && !continueFlag ? { userMessageId } : {}),
        });
        for await (const chunk of gen as AsyncGenerator<StreamChunk>) {
          if (closed) break;
          if (typeof chunk === "string") {
            await safeWriteSSE(JSON.stringify({ token: chunk, agent: name }));
          } else {
            await safeWriteSSE(JSON.stringify({ ...chunk, agent: name }));
            // Persist a paused approval so a frontend that reloads mid-approval
            // can rehydrate the card (GET /agents) and resume the paused turn.
            // Mirrors the frontend's "first non-ask approval" pick so both
            // sides agree on which tool the card represents.
            if (chunk.type === "interrupt" && chunk.approvals.length > 0) {
              const ap = chunk.approvals.find((x) => x.toolName !== "ask") ?? chunk.approvals[0];
              registry.setPendingApproval(name, {
                toolCallId: ap.toolCallId,
                toolName: ap.toolName,
                args: ap.args,
                riskLevel: ap.riskLevel,
                reason: ap.reason,
              });
            }
          }
        }
        registry.setAgentStatus(name, "done");
        await safeWriteSSE("[DONE]");
      } catch (e: any) {
        // Client gone → silence; only surface a real failure as an error chunk.
        if (!controller.signal.aborted) {
          registry.setAgentStatus(name, "failed");
          registry.setPendingApproval(name, null);
          log.error({ err: e?.message, agent: name }, "agent stream failed");
          await safeWriteSSE(JSON.stringify({ error: e?.message ?? String(e), agent: name }));
        } else {
          // Aborted mid-turn (line 278 'done' was skipped because invoke threw
          // before yielding) — flip back to idle so the registry doesn't leak a
          // phantom 'running' status that other windows poll via GET /agents.
          registry.setAgentStatus(name, "idle");
          registry.setPendingApproval(name, null);
        }
      }
    });
  }

  // Buffered (non-streaming) path — collects the whole turn into one JSON
  // reply. Multi-agent fan-out is NOT a route concern: Claude Code's model is
  // the home LLM self-dispatching via its `subagent` tool, whose result
  // returns as a tool_result — no batch "cc" fan-out here.
  registry.setAgentStatus(name, "running");
  try {
    const text = await runOneAgent(name, prompt, mode, c.req.raw.signal, content);
    return c.json({ ok: true, agent: name, text });
  } catch (e: any) {
    registry.setAgentStatus(name, "failed");
    return c.json({ error: e?.message ?? String(e) }, 500);
  }
});

app.delete("/:name", async (c) => {
  const name = c.req.param("name");
  if (name === "main") return c.json({ error: "cannot delete main" }, 400);
  const a = registry.getAgent(name);
  if (!a) return c.json({ error: "not found" }, 404);
  // Refuse while a turn is in flight — yanking the registry entry mid-run
  // leaves an in-flight graph writing to a session that's about to be wiped.
  if (a.status === "running") return c.json({ error: "agent is running; stop it first" }, 409);
  const sid = a.sessionId;
  registry.unregisterAgent(name);
  // Drop the persisted definition; safe to ignore failures — the
  // worst case is an orphan file, surfaced again on next boot.
  await deleteAgentFile(name).catch((e) => log.warn({ err: e?.message, name }, "agent file delete failed"));
  // Always wipe the conversation context — checkpoints, memory, file-history —
  // so deleting an agent truly removes its messages (open-webui "delete chat"),
  // including when the prior guard silently skipped it. A session that is still
  // in use (shared with a surviving agent, the active pet session, or `main`)
  // can't be rm'd without yanking state out from under its other users, so it
  // is reset in place; an owned, inactive, non-main session is removed whole.
  const shared = registry.listAgents().some((x) => x.sessionId === sid);
  const removable = sid !== "main" && !shared && getActiveSessionId() !== sid;
  const wipe = removable ? deleteSession(sid) : resetSession(sid);
  await wipe.catch((e) => log.error({ err: e?.message, sid }, removable ? "session delete failed" : "session reset failed"));
  return c.json({ ok: true });
});

export default app;
