/** Agent HTTP routes — list / inspect / spawn / delete. Backed by the
 *  in-memory agent registry (`src/agents/registry.ts`); the live2d frontend
 *  uses this to bind one window per registered agent. Chat turns go through
 *  the shared POST /api/v1/chat route (sessionId = the agent's session). */

import { Hono } from "hono";
import { z } from "zod";
import * as registry from "@/agents/core/registry.js";
import { createSession, deleteSession, resetSession, getActiveSessionId, getSession } from "@/services/session/sessions.js";
import { getSessionPersona } from "@/services/persona/persona.js";
import { writeAgent, deleteAgentFile, listAgentDefs } from "@/services/bootstrap/agent-store.js";
import { disposeAcpSession, checkCliStatus, listManagedAgents, invalidateCliIndex, getLiveAcpSession, getKnownCliById } from "@/agents/acp/index.js";
import type {
  AvailableCommand,
  SessionConfigOption,
  SessionConfigSelectGroup,
  SessionConfigSelectOption,
} from "@agentclientprotocol/sdk";
import logger from "@/utils/logger.js";

const log = logger("agents-route");

const app = new Hono();

app.get("/", async (c) => {
  // `main` is registered at boot by setup(); the list below reattaches
  // persisted agent defs (~/.lucky/agents/*.json) that aren't yet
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
        model: def.model,
        description: def.description,
        type: def.type,
        cli: def.cli,
        group: def.group,
        status: "idle",
      });
    }
  }
  const agents = await Promise.all(registry.listAgents().map(async (a) => ({
    name: a.name,
    sessionId: a.sessionId,
    parentName: a.parentName,
    type: a.type ?? "aionrs",
    status: a.status,
    description: a.description,
    createdAt: a.createdAt,
    lastActiveAt: a.lastActiveAt,
    pendingApproval: a.pendingApproval,
    personaName: (await getSessionPersona(a.sessionId))?.name ?? null,
    cli: a.cli,
    group: a.group,
  })));
  return c.json({ agents });
});

// --- CLI-proxy agent management (AionUi /api/agents/management parity) ------
// Custom acp agents live as AgentDefs with `type:'acp'` + `cli`; their "id"
// is the agent name. Management routes are registered BEFORE `/:name` so
// `/management`, `/custom/*` never collide with the single-segment lookup.

app.get("/management", async (c) => {
  const defs = await listAgentDefs();
  const custom = defs
    .filter((d) => d.type === "acp" && d.cli)
    .map((d) => ({ id: d.name, name: d.name, spec: d.cli!, enabled: d.enabled !== false }));
  const rows = await listManagedAgents(() => custom);
  return c.json({ agents: rows });
});

const TryConnectBody = z.object({
  command: z.string().min(1),
  acp_args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
});

/** Spawn the CLI, run the ACP handshake, tear down. Reports the probe step so
 *  the frontend can distinguish a missing binary (fail_cli) from a
 *  non-ACP binary (fail_acp). */
app.post("/custom/try-connect", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = TryConnectBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  const spec = { command: parsed.data.command, args: parsed.data.acp_args, env: parsed.data.env, cwd: parsed.data.cwd };
  const probe = await checkCliStatus(spec);
  if (probe.status === "online") return c.json({ step: "success", handshake: probe.handshake });
  if (probe.errorCode === "spawn_failed") return c.json({ step: "fail_cli", error: probe.errorMessage ?? "command not found" }, 422);
  return c.json({ step: "fail_acp", error: probe.errorMessage ?? "ACP handshake failed" }, 422);
});

const CustomBody = z.object({
  name: z.string().min(1).max(64),
  command: z.string().min(1),
  acp_args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
});

/** Create a custom acp agent from a CLI command (AionUi createCustomAgent). */
app.post("/custom", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = CustomBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  const name = parsed.data.name;
  if (registry.getAgent(name)) return c.json({ error: "name in use" }, 409);
  const cli = { command: parsed.data.command, args: parsed.data.acp_args, env: parsed.data.env };
  const sessionId = (await createSession(crypto.randomUUID())).id;
  registry.registerAgent({
    name, sessionId, type: "acp", cli,
    enabled: parsed.data.enabled,
    model: "", description: "",
    status: "idle",
  });
  await writeAgent({ name, sessionId, type: "acp", cli, enabled: parsed.data.enabled, model: "", description: "" });
  invalidateCliIndex();
  return c.json({ ok: true, id: name, sessionId }, 201);
});

/** Update a custom acp agent's CLI command / args / env. */
app.put("/custom/:id", async (c) => {
  const name = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = CustomBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  const a = registry.getAgent(name);
  if (!a || a.type !== "acp") return c.json({ error: "not found" }, 404);
  const cli = { command: parsed.data.command, args: parsed.data.acp_args, env: parsed.data.env };
  Object.assign(a, { cli, enabled: parsed.data.enabled ?? a.enabled });
  await writeAgent({
    name, sessionId: a.sessionId, type: "acp", cli, enabled: parsed.data.enabled ?? a.enabled,
    model: a.model, description: a.description, group: a.group,
  });
  return c.json({ ok: true, id: name });
});

/** Delete a custom acp agent. */
app.delete("/custom/:id", async (c) => {
  const name = c.req.param("id");
  const a = registry.getAgent(name);
  if (!a || a.type !== "acp") return c.json({ error: "not found" }, 404);
  if (a.status === "running") return c.json({ error: "agent is running; stop it first" }, 409);
  disposeAcpSession(a.sessionId);
  registry.unregisterAgent(name);
  await deleteAgentFile(name).catch(() => {});
  invalidateCliIndex();
  return c.json({ ok: true });
});

/** Toggle a custom acp agent's enabled flag. */
app.patch("/custom/:id/enabled", async (c) => {
  const name = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const enabled = typeof (body as { enabled?: unknown })?.enabled === "boolean" ? (body as { enabled: boolean }).enabled : true;
  const a = registry.getAgent(name);
  if (!a || a.type !== "acp") return c.json({ error: "not found" }, 404);
  a.enabled = enabled;
  await writeAgent({
    name, sessionId: a.sessionId, type: "acp", cli: a.cli, enabled,
    model: a.model, description: a.description, group: a.group,
  });
  return c.json({ ok: true, enabled });
});

/** Force a fresh health probe of an acp agent (AionUi
 *  checkManagedAgentHealthById parity). Bypasses the probe cache. Handles
 *  BOTH custom agents (from the registry) and known CLIs (claude/codex/gemini,
 *  which are hardcoded in KNOWN_CLIS, not in the registry). */
app.post("/custom/:id/health-check", async (c) => {
  const name = c.req.param("id");
  const a = registry.getAgent(name);
  const spec = a?.type === "acp" && a.cli ? a.cli : getKnownCliById(name);
  if (!spec) return c.json({ error: "not found" }, 404);
  const probe = await checkCliStatus(spec, { force: true });
  return c.json({
    id: name,
    status: probe.status,
    errorCode: probe.errorCode,
    errorMessage: probe.errorMessage,
    handshake: probe.handshake,
  });
});

/** Read a custom acp agent's launch overrides (the persisted cli spec). */
app.get("/custom/:id/overrides", (c) => {
  const name = c.req.param("id");
  const a = registry.getAgent(name);
  if (!a || a.type !== "acp" || !a.cli) return c.json({ error: "not found" }, 404);
  return c.json({ command_override: a.cli.command, env_override: a.cli.env ?? {}, args: a.cli.args ?? [] });
});

/** Write a custom acp agent's launch overrides (whole-replace semantics —
 *  command + env, matching AionUi setAgentOverrides). */
app.put("/custom/:id/overrides", async (c) => {
  const name = c.req.param("id");
  const body = await c.req.json().catch(() => null) as { command_override?: string; env_override?: Record<string, string>; args?: string[] };
  const a = registry.getAgent(name);
  if (!a || a.type !== "acp" || !a.cli) return c.json({ error: "not found" }, 404);
  const cli = {
    command: body.command_override?.trim() || a.cli.command,
    args: body.args ?? a.cli.args,
    env: body.env_override ?? a.cli.env,
  };
  a.cli = cli;
  await writeAgent({
    name, sessionId: a.sessionId, type: "acp", cli, enabled: a.enabled,
    model: a.model, description: a.description, group: a.group,
  });
  return c.json({ ok: true });
});

// --- ACP config-options / commands contract (AionUi parity) -----------------
// The lucky-live2d ACP header reads these to render the model / mode / thought
// selectors + slash commands. Shapes match AionUi's stable API: `config_options`
// is the snake_case `AcpConfigOptionDto`, `model_info` mirrors `useAcpModelInfo`,
// and `commands` matches the live `available_commands_update` payload.

/** AionUi `AcpConfigOptionDto` (snake_case) — the wire shape the frontend's
 *  `useAcpConfigOptions` consumes. Both `type` and `option_type` are populated
 *  because AionUi reads `(option.option_type ?? option.type)` (acpTypes.ts). */
type AcpConfigOptionDto = {
  id: string;
  name?: string | null;
  label?: string | null;
  description?: string | null;
  category?: string | null;
  type?: "select" | "boolean" | "string";
  option_type?: "select" | "boolean" | "string";
  current_value?: string | null;
  options: Array<{ value: string; name?: string | null; label?: string | null; description?: string | null }>;
};

/** Map an ACP SDK `SessionConfigOption` (camelCase, select/boolean union) to the
 *  snake_case DTO. Grouped select options are flattened — AionUi's DTO has no
 *  groups (acpTypes.ts `AcpConfigSelectOptionDto`). ACP's `name` doubles as the
 *  `label` (the agent exposes only `name`; AionUi reads `name || label`). */
function configOptionToDto(opt: SessionConfigOption): AcpConfigOptionDto {
  let flat: SessionConfigSelectOption[] = [];
  if (opt.type === "select" && opt.options && opt.options.length > 0) {
    flat = "group" in opt.options[0]
      ? (opt.options as SessionConfigSelectGroup[]).flatMap((g) => g.options ?? [])
      : (opt.options as SessionConfigSelectOption[]);
  }
  const currentValue = opt.type === "boolean" ? String(opt.currentValue ?? false) : (opt.currentValue ?? null);
  return {
    id: opt.id,
    name: opt.name ?? null,
    label: opt.name ?? null,
    description: opt.description ?? null,
    category: opt.category ?? null,
    type: opt.type,
    option_type: opt.type,
    current_value: currentValue,
    options: flat.map((o) => ({ value: o.value, name: o.name ?? null, label: o.name ?? null, description: o.description ?? null })),
  };
}

/** Resolve the live, handshaked ACP session for an agent — 404-shaped null when
 *  the agent isn't ACP, has no live CLI session, or never completed the
 *  `session/new` handshake (no config-options available yet). */
function requireLiveAcp(name: string): { session: NonNullable<ReturnType<typeof getLiveAcpSession>> } | { error: { status: number; body: unknown } } {
  const a = registry.getAgent(name);
  if (!a || a.type !== "acp") return { error: { status: 404, body: { error: "not an acp agent" } } };
  const session = getLiveAcpSession(a.sessionId);
  if (!session || !session.handshake) return { error: { status: 404, body: { error: "acp session not handshaked" } } };
  return { session };
}

/** GET /:name/config-options — ACP config-options catalog + projected model /
 *  mode selectors (AionUi `useAcpConfigOptions` / `useAcpModelInfo` parity). */
app.get("/:name/config-options", (c) => {
  const r = requireLiveAcp(c.req.param("name"));
  if ("error" in r) return c.json(r.error.body, r.error.status as 404);
  const mi = r.session.modelInfo;
  const availableModes = mi.availableModes ?? [];
  return c.json({
    config_options: r.session.configOptions.map(configOptionToDto),
    model_info: {
      model: mi.model ?? null,
      availableModels: mi.availableModels ?? [],
      availableModes,
      currentMode: mi.currentMode ?? null,
    },
    available_modes: availableModes,
  });
});

/** GET /:name/commands — slash-command catalog surfaced by
 *  `available_commands_update` (AionUi `AcpAvailableCommand` parity: `hint`
 *  comes from `command.input.hint`). */
app.get("/:name/commands", (c) => {
  const r = requireLiveAcp(c.req.param("name"));
  if ("error" in r) return c.json(r.error.body, r.error.status as 404);
  const commands = (r.session.availableCommands as AvailableCommand[]).map((cmd) => ({
    name: cmd.name,
    description: cmd.description,
    ...(typeof cmd.input?.hint === "string" ? { hint: cmd.input.hint } : {}),
  }));
  return c.json({ commands });
});

const ConfigOptionBody = z.object({
  id: z.string().min(1),
  value: z.union([z.string(), z.boolean()]),
});

/** PUT /:name/config-option — set one ACP config option via
 *  `session/set_config_option` (AionUi `setConfigOption` parity). The agent
 *  replies with the refreshed catalog; we derive the `observed` vs `command_ack`
 *  confirmation AionUi's `SetConfigOptionResponse` contract expects — `observed`
 *  (with the catalog) when the agent applied synchronously, else `command_ack`
 *  with a null catalog (async; the live `config_option_update` notification
 *  refreshes state, so no optimistic lock). */
app.put("/:name/config-option", async (c) => {
  const r = requireLiveAcp(c.req.param("name"));
  if ("error" in r) return c.json(r.error.body, r.error.status as 404);
  const body = await c.req.json().catch(() => null);
  const parsed = ConfigOptionBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  const { id, value } = parsed.data;
  let options: SessionConfigOption[];
  try {
    options = await r.session.setConfig(id, value);
  } catch (e: any) {
    return c.json({ error: "set_config_option failed", message: e?.message ?? String(e) }, 502);
  }
  const opt = options.find((o) => o.id === id);
  const observed = !!opt && opt.currentValue === value;
  return c.json({
    confirmation: observed ? "observed" : "command_ack",
    config_options: observed ? options.map(configOptionToDto) : null,
  });
});

app.get("/:name", (c) => {
  const a = registry.getAgent(c.req.param("name"));
  if (!a) return c.json({ error: "not found" }, 404);
  return c.json(a);
});

const CliSpawnSpecSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
});

const CreateBody = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  model: z.string().optional(),
  parentName: z.string().optional(),
  /** Conversation type (AionUi parity): 'aionrs' (lucky runtime, default)
   *  or 'acp' (ACP/CLI agent driven by the CLI-proxy runtime). */
  type: z.enum(["acp", "aionrs"]).optional(),
  /** CLI spawn spec — required for `type:'acp'` agents. */
  cli: CliSpawnSpecSchema.optional(),
  /** Optional group label (AionUi "projects" parity). */
  group: z.string().max(120).optional(),
  /** Custom-agent enable toggle. Default true. */
  enabled: z.boolean().optional(),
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

  // An acp agent requires a spawn spec — without it the CLI proxy can't drive
  // it and the turn would 500. Enforce here so the panel's create flow (which
  // sends `cli` only for acp) surfaces the error at creation, not first send.
  if (parsed.data.type === "acp" && !parsed.data.cli) {
    return c.json({ error: "cli spec required for acp agents" }, 400);
  }
  registry.registerAgent({
    name: parsed.data.name,
    sessionId,
    parentName: parsed.data.parentName,
    type: parsed.data.type,
    cli: parsed.data.cli,
    group: parsed.data.group,
    enabled: parsed.data.enabled,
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
    type: parsed.data.type,
    cli: parsed.data.cli,
    group: parsed.data.group,
    enabled: parsed.data.enabled,
    model: parsed.data.model ?? "",
    description: parsed.data.description ?? "",
  });
  return c.json({ ok: true, name: parsed.data.name, sessionId }, 201);
});

const UpdateBody = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  group: z.string().max(120).nullable().optional(),
  cli: CliSpawnSpecSchema.optional(),
});

/** Rename / edit an agent (AionUi ChatTitleEditor parity). The registry
 *  entry moves to the new name keeping sessionId + runtime fields
 *  (status / pendingApproval / pendingCommand); the def file is rewritten
 *  under the new name and the old file removed. `main` can't be renamed —
 *  it is hard-coded in bootstrap. Persona bindings key off sessionId, so a
 *  name change never orphans them. */
app.put("/:name", async (c) => {
  const oldName = c.req.param("name");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateBody.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid body", details: parsed.error.flatten() }, 400);
  const a = registry.getAgent(oldName);
  if (!a) return c.json({ error: "not found" }, 404);
  const nextName = parsed.data.name;
  if (nextName === "main" && oldName === "main") return c.json({ error: "cannot rename main" }, 400);
  if (nextName !== oldName && registry.getAgent(nextName)) return c.json({ error: "name in use" }, 409);
  registry.unregisterAgent(oldName);
  registry.registerAgent({
    name: nextName,
    sessionId: a.sessionId,
    parentName: a.parentName,
    type: a.type,
    cli: parsed.data.cli ?? a.cli,
    group: parsed.data.group !== undefined ? parsed.data.group ?? undefined : a.group,
    enabled: a.enabled,
    model: a.model,
    description: parsed.data.description ?? a.description,
    status: a.status,
  });
  registry.setPendingApproval(nextName, a.pendingApproval ?? null);
  await writeAgent({
    name: nextName,
    sessionId: a.sessionId,
    parentName: a.parentName,
    type: a.type,
    cli: parsed.data.cli ?? a.cli,
    group: parsed.data.group !== undefined ? parsed.data.group ?? undefined : a.group,
    enabled: a.enabled,
    model: a.model,
    description: parsed.data.description ?? a.description,
  });
  if (nextName !== oldName) {
    await deleteAgentFile(oldName).catch((e) => log.warn({ err: e?.message, name: oldName }, "agent file delete failed"));
  }
  return c.json({ ok: true, name: nextName });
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
  // An acp agent owns a live CLI process — tear it down so deleting the agent
  // doesn't orphan a claude/codex child on the box.
  if (a.type === "acp") disposeAcpSession(sid);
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
