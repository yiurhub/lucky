/** Agent HTTP routes — list / inspect / spawn / delete. Backed by the
 *  in-memory agent registry (`src/agents/registry.ts`); the live2d frontend
 *  uses this to bind one window per registered agent. Chat turns go through
 *  the shared POST /api/v1/chat route (sessionId = the agent's session). */

import { Hono } from "hono";
import { z } from "zod";
import * as registry from "@/agents/core/registry.js";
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
