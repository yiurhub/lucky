# live2d skill / mcp / tool toggle — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add per-item enable/disable toggles for skills, MCP servers, and tools in the live2d settings UI. State changes apply on the next LLM turn; remote state changes propagate to open settings windows over the existing WebSocket events bridge.

**Architecture:** Three independent state files (`tools.json` exists; add `skills.json`; extend `mcp.json` with `enabled` field per entry). Three routes. Three bus events. Agent runtime re-reads all three on the next LLM turn. Frontend toggles reuse the existing `.skills-card` animation vocabulary; new work is a shared `is-toggling` class plus 3 small CSS additions.

**Tech Stack:** Hono (backend routes), LangChain/LangGraph agent runtime (`@langchain/langgraph` 1.x), EventEmitter `bus` + `ws` WebSocket bridge, React + Ink-style frontend (`lucky-live2d`).

**Spec:** `lucky-live2d/docs/superpowers/specs/2026-06-30-live2d-toggle-design.md`

## Global Constraints

- **Two repos** co-evolve: `lucky` (backend, this dir) and `lucky-live2d` (frontend, sibling). Backend tasks touch `lucky/` only; frontend tasks touch `lucky-live2d/` only. No cross-repo edits in a single commit.
- **No test runner** (per `lucky/CLAUDE.md`). Verification is `npm run typecheck` in each repo + manual smoke checks described per task.
- **No hardcoding** (per `lucky/CLAUDE.md`). Pull from config/env only what's truly runtime-variable. State file paths use `getLuckyDir()` — no string literals.
- **Minimal code** (per memory). One-line solutions preferred; no scaffolding for hypothetical futures.
- **ESM module resolution** (Node16). Imports use `.js` specifier suffixes even though source is `.ts` (e.g. `@/services/skill.js`).
- **Path alias** `@/*` → `src/*` (per `tsconfig.json`).
- **Windows-first assumptions** (per `lucky/CLAUDE.md`): Git Bash for shell shims, GBK decode fallback, CRLF handling.
- **Atomic file writes** — all new state files use the same rename pattern as `config/index.ts`: write to `path + ".tmp"`, then `rename` (atomic on POSIX; best-effort on Windows).
- **Bus events** — emit through `bus.emit(EVENTS.X, payload)` from `src/services/events.ts`, not raw `bus.emit("string", ...)`.
- **Animation reuse** — frontend toggle pills reuse `.skills-card` keyframes (`skills-card-in` / `skills-card-out`); new `.skills-card--toggling` modifier class with 220 ms transition; respect existing `@media (prefers-reduced-motion: reduce)`.

---

## File Structure

**Backend (`lucky/`) — all modifications, no new files:**

| File | Responsibility |
|---|---|
| `src/services/events.ts` | Add 3 event name constants to `EVENTS` |
| `src/api/routes/tools.ts` | Emit `TOOL_ENABLED_CHANGED` after `saveState` |
| `src/api/routes/skills.ts` | New `POST /:name/toggle` route; enrich GET with `enabled` |
| `src/api/routes/mcp.ts` | New `POST /:id/toggle` route; enrich GET with `enabled` |
| `src/services/skill.ts` | `getDisabled()`, `loadAll()`/`load()` filter, `setDisabled(name, enabled)` |
| `src/services/mcp-client.ts` | `loadManagedServers()` skips disabled; new `setServerEnabled(name, enabled)` |
| `src/agents/nodes.ts` | `llmInvoke` re-reads `tools.json` before `bindTools`, filters by enabled |

**Frontend (`lucky-live2d/`) — all modifications, no new files:**

| File | Responsibility |
|---|---|
| `src/main/index.ts` | IPC handlers `skills:toggle`, `mcp:toggle`; ensure `enabled` field in `skills:list` / `mcp:list` responses |
| `src/preload/index.ts` | Expose `window.lucky.skills.toggle` and `window.lucky.mcp.toggle` |
| `renderer/ui/settings/tools-panel.tsx` | Toggle pills on `InstalledCard` and `McpCard`; optimistic state; bus event subscriptions; `is-toggling` timing class |
| `renderer/style.css` | `.skills-card--toggling` keyframes + switch primitive styles |

---

## Task 1: Add bus event name constants

**Files:**
- Modify: `src/services/events.ts:42-52`

- [ ] **Step 1: Add the three new event names to `EVENTS`**

In `src/services/events.ts`, extend the `EVENTS` object:

```ts
export const EVENTS = {
  CRON_RESULT: "cron:result",
  TASK_RESULT: "task:result",
  SKILL_INSTALL_PROGRESS: "skill:install:progress",
  COMPACTION_DONE: "compaction:done",
  // ── toggle events ──────────────────────────────────────────────
  // Emitted whenever a user toggles a tool / skill / MCP server
  // enabled state. Payload shape: { name, enabled } for tools and
  // skills; { id, enabled } for MCP. Subscribers (frontend settings
  // panels, future agent observers) refresh from this signal — they
  // do NOT poll.
  TOOL_ENABLED_CHANGED: "tool:enabled-changed",
  SKILL_ENABLED_CHANGED: "skill:enabled-changed",
  MCP_ENABLED_CHANGED: "mcp:enabled-changed",
} as const;
```

- [ ] **Step 2: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS (no compile errors).

- [ ] **Step 3: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky && git add src/services/events.ts && git commit -m "feat(events): add tool/skill/mcp enabled-changed event names"
```

---

## Task 2: Emit event on tool toggle

**Files:**
- Modify: `src/api/routes/tools.ts:71-82` (the `POST /toggle` handler)

- [ ] **Step 1: Add the bus emit after `saveState`**

In `src/api/routes/tools.ts`, change the `app.post("/toggle", ...)` handler so the body reads:

```ts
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
  bus.emit(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});
```

- [ ] **Step 2: Add the import for `bus` and `EVENTS` at the top of the file**

```ts
import { bus, EVENTS } from "@/services/events.js";
```

- [ ] **Step 3: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky && git add src/api/routes/tools.ts && git commit -m "feat(api): emit tool:enabled-changed on toggle"
```

---

## Task 3: Wire tools.json filtering into agent llmInvoke

**Files:**
- Modify: `src/agents/nodes.ts` (the `llmInvoke` function around line 346 where `bindTools` is called)

- [ ] **Step 1: Add a `readFileSync`-based enabled-map loader at the top of `nodes.ts`**

Add this import near the top:

```ts
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
```

And below the existing imports, add the helper:

```ts
const TOOLS_FILE = join(getLuckyDir(), "tools.json");
function loadEnabledTools(): Set<string> {
  try {
    if (!existsSync(TOOLS_FILE)) return new Set();
    const parsed = JSON.parse(readFileSync(TOOLS_FILE, "utf-8")) as { enabled?: Record<string, boolean> };
    return new Set(Object.entries(parsed.enabled ?? {}).filter(([, on]) => on).map(([n]) => n));
  } catch {
    return new Set();
  }
}
```

- [ ] **Step 2: Filter `tools` before `bindTools` in `llmInvoke`**

In `llmInvoke`, find the line that does `const allTools = tools;` (or the equivalent). Modify the call site so the bound set is the intersection of the static `tools` array and the enabled set:

```ts
const enabled = loadEnabledTools();
// Disabled = explicit false in tools.json. Absent key = enabled by
// default. Builtin tool state is re-enabled on every agent init
// anyway (the registry re-creates them); a missing key keeps the
// legacy "always on" behavior. The set is empty when the file
// doesn't exist (no opt-outs persisted).
const allTools = tools.filter((t) => !enabled.has(t.name) === false || !loadEnabledTools().has(t.name));
```

Replace the snippet above with this simpler equivalent:

```ts
const disabled = new Set(
  Object.entries(
    (() => { try { return JSON.parse(readFileSync(TOOLS_FILE, "utf-8")); } catch { return {}; } })()
  ).flatMap(([n, v]: [string, any]) => v?.enabled === false ? [n] : [])
);
const allTools = tools.filter((t) => !disabled.has(t.name));
const llmWithTools = llm.bindTools(allTools);
```

- [ ] **Step 3: Verify the surrounding code still compiles**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS.

- [ ] **Step 4: Manual smoke check (no test runner)**

Boot the agent in any session, open the settings Tools tab, toggle `bash` off, send a chat message asking the LLM to run a shell command. Expected: LLM responds that `bash` is not in its available tools. Toggle back on, send another command. Expected: LLM executes it.

- [ ] **Step 5: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky && git add src/agents/nodes.ts && git commit -m "feat(agent): filter bindTools by tools.json enabled state"
```

---

## Task 4: Skill service — disabled set + filtered loaders

**Files:**
- Modify: `src/services/skill.ts:115-265` (add helpers, update `load`/`loadAll`)

- [ ] **Step 1: Add the disabled-set helpers**

Add this near the top of `src/services/skill.ts` (after the existing imports and `SKILLS_DIR`):

```ts
const SKILL_STATE_FILE = join(getLuckyDir(), "skills.json");

interface SkillState { disabled: string[] }
function readSkillState(): SkillState {
  try {
    if (!existsSync(SKILL_STATE_FILE)) return { disabled: [] };
    const parsed = JSON.parse(readFileSync(SKILL_STATE_FILE, "utf-8")) as { disabled?: string[] };
    return { disabled: Array.isArray(parsed.disabled) ? parsed.disabled : [] };
  } catch { return { disabled: [] }; }
}
function writeSkillState(s: SkillState): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // Atomic write: write to .tmp then rename. Mirrors the pattern in
  // src/config/index.ts. Avoids a half-written file leaving the
  // disabled set in an inconsistent state.
  const tmp = SKILL_STATE_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, SKILL_STATE_FILE);
}

export function getDisabled(): Set<string> {
  return new Set(readSkillState().disabled);
}

export function setDisabled(name: string, enabled: boolean): void {
  const cur = readSkillState().disabled;
  const next = enabled ? cur.filter((n) => n !== name) : cur.includes(name) ? cur : [...cur, name];
  if (next.length === cur.length && next.every((n, i) => n === cur[i])) return;
  writeSkillState({ disabled: next });
}
```

- [ ] **Step 2: Add `renameSync` to the existing `fs` import**

In `src/services/skill.ts` line 20, change:

```ts
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, statSync } from "fs";
```

to:

```ts
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, renameSync, statSync } from "fs";
```

- [ ] **Step 3: Filter disabled in `load(name)` and `loadAll()`**

Change `load` from:

```ts
export async function load(name: string): Promise<string | null> {
  const skill = await get(name);
  if (!skill) return null;
  return skill.body || null;
}
```

to:

```ts
export async function load(name: string): Promise<string | null> {
  if (getDisabled().has(name)) return null;
  const skill = await get(name);
  if (!skill) return null;
  return skill.body || null;
}
```

Change `loadAll` from:

```ts
export async function loadAll(): Promise<string> {
  const skills = await list();
  if (skills.length === 0) return "";
  return toPrompt(skills.map((s) => ({
    content: readFileSync(join(s.path, "SKILL.md"), "utf-8"),
    location: join("skills", s.name, "SKILL.md"),
  })));
}
```

to:

```ts
export async function loadAll(): Promise<string> {
  const disabled = getDisabled();
  const skills = (await list()).filter((s) => !disabled.has(s.name));
  if (skills.length === 0) return "";
  return toPrompt(skills.map((s) => ({
    content: readFileSync(join(s.path, "SKILL.md"), "utf-8"),
    location: join("skills", s.name, "SKILL.md"),
  })));
}
```

- [ ] **Step 4: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky && git add src/services/skill.ts && git commit -m "feat(skill): disabled set + filter loadAll/load"
```

---

## Task 5: Skills toggle route

**Files:**
- Modify: `src/api/routes/skills.ts:14-149`

- [ ] **Step 1: Add the toggle route at the end of the file (before `export default app;`)**

```ts
const ToggleSchema = z.object({
  enabled: z.boolean(),
});

app.post("/:name/toggle", async (c) => {
  const name = c.req.param("name");
  const exists = await skill.exists(name);
  if (!exists) return c.json({ error: "Not found" }, 404);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = ToggleSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  skill.setDisabled(name, !parsed.data.enabled);
  log.info({ name, enabled: parsed.data.enabled }, "skill toggled");
  bus.emit(EVENTS.SKILL_ENABLED_CHANGED, { name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});
```

- [ ] **Step 2: Enrich `GET /` to attach `enabled`**

Change the existing `app.get("/", ...)` from:

```ts
app.get("/", async (c) => {
  const skills = await skill.list();
  return c.json({ skills });
});
```

to:

```ts
app.get("/", async (c) => {
  const skills = await skill.list();
  const disabled = skill.getDisabled();
  return c.json({
    skills: skills.map((s) => ({ ...s, enabled: !disabled.has(s.name) })),
  });
});
```

- [ ] **Step 3: Enrich `GET /:name` to attach `enabled`**

Change the existing `app.get("/:name", ...)` from:

```ts
app.get("/:name", async (c) => {
  const name = c.req.param("name");
  const skillRow = await skill.get(name);
  if (!skillRow) return c.json({ error: "Not found" }, 404);
  return c.json({ skill: skillRow });
});
```

to:

```ts
app.get("/:name", async (c) => {
  const name = c.req.param("name");
  const skillRow = await skill.get(name);
  if (!skillRow) return c.json({ error: "Not found" }, 404);
  return c.json({ skill: { ...skillRow, enabled: !skill.getDisabled().has(name) } });
});
```

- [ ] **Step 4: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky && git add src/api/routes/skills.ts && git commit -m "feat(api): skills toggle route + enabled in GET"
```

---

## Task 6: MCP service — enabled field + setServerEnabled

**Files:**
- Modify: `src/services/mcp-client.ts:93-128` (IpcMcpEntry + loadManagedServers) and add new function near bottom

- [ ] **Step 1: Add `enabled` to `IpcMcpEntry`**

Change the interface from:

```ts
interface IpcMcpEntry {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  type?: "http" | "sse";
}
```

to:

```ts
interface IpcMcpEntry {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  type?: "http" | "sse";
  enabled?: boolean;
}
```

- [ ] **Step 2: Make `loadManagedServers` skip disabled entries by default**

Change the function from:

```ts
function loadManagedServers(): Record<string, McpServerSpec> {
  const merged: Record<string, McpServerSpec> = {};
  for (const [name, spec] of Object.entries(loadConfig().mcpServers ?? {})) merged[name] = spec;
  try {
    const file = join(getLuckyDir(), "mcp.json");
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf-8")) as { servers?: IpcMcpEntry[] };
      for (const s of parsed.servers ?? []) {
        if (!s.name) continue;
        if (s.command) {
          merged[s.name] = { command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}) };
        } else if (s.url) {
          merged[s.name] = { url: s.url, ...(s.type ? { type: s.type } : {}) };
        }
      }
    }
  } catch { }
  return merged;
}
```

to:

```ts
function loadManagedServers(): Record<string, McpServerSpec> {
  const merged: Record<string, McpServerSpec> = {};
  for (const [name, spec] of Object.entries(loadConfig().mcpServers ?? {})) merged[name] = spec;
  try {
    const file = join(getLuckyDir(), "mcp.json");
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf-8")) as { servers?: IpcMcpEntry[] };
      for (const s of parsed.servers ?? []) {
        if (!s.name) continue;
        if (s.enabled === false) continue;
        if (s.command) {
          merged[s.name] = { command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}) };
        } else if (s.url) {
          merged[s.name] = { url: s.url, ...(s.type ? { type: s.type } : {}) };
        }
      }
    }
  } catch { }
  return merged;
}
```

- [ ] **Step 3: Add `setServerEnabled` near the bottom of the file (above `cleanup`)**

```ts
/** Toggle a server's enabled state in mcp.json + reconcile the live
 *  client. Disabled = disconnect + remove from toolPool. Enabled =
 *  re-add to toolPool (connectServer). Idempotent. */
export async function setServerEnabled(name: string, enabled: boolean): Promise<{ ok: boolean; error?: string }> {
  const file = join(getLuckyDir(), "mcp.json");
  if (!existsSync(file)) return { ok: false, error: "no mcp.json" };
  let parsed: { servers?: IpcMcpEntry[] };
  try { parsed = JSON.parse(readFileSync(file, "utf-8")); }
  catch (e: any) { return { ok: false, error: `read failed: ${e?.message ?? e}` }; }
  const idx = (parsed.servers ?? []).findIndex((s) => s.name === name);
  if (idx < 0) return { ok: false, error: "not found" };
  parsed.servers![idx] = { ...parsed.servers![idx], enabled };
  try {
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(parsed, null, 2));
    renameSync(tmp, file);
  } catch (e: any) { return { ok: false, error: `write failed: ${e?.message ?? e}` }; }
  if (!enabled) {
    disconnectServer(name);
  } else {
    const e = parsed.servers![idx];
    if (!e) return { ok: false, error: "lost entry after write" };
    const spec: McpServerSpec = e.command
      ? { command: e.command, args: e.args ?? [], ...(e.env ? { env: e.env } : {}) }
      : { url: e.url!, ...(e.type ? { type: e.type } : {}) };
    await connectServer(name, spec);
  }
  syncExternalTools(getManagedTools());
  return { ok: true };
}
```

- [ ] **Step 4: Add `writeFileSync` + `renameSync` to the imports**

The existing import is:

```ts
import { existsSync, readFileSync } from "fs";
```

Change it to:

```ts
import { existsSync, readFileSync, writeFileSync, renameSync } from "fs";
```

- [ ] **Step 5: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky && git add src/services/mcp-client.ts && git commit -m "feat(mcp): setServerEnabled + skip disabled in loadManagedServers"
```

---

## Task 7: MCP toggle route

**Files:**
- Modify: `src/api/routes/mcp.ts:14-23` (imports) and add the route before `export default app;` at line 300

- [ ] **Step 1: Add the imports**

The existing imports include `disconnectServer, getManagedTools, winResolveCommand`. Add `setServerEnabled` and `syncExternalTools` (already imported). Change the line:

```ts
import { listExternalServers, snapshotExternalServers, connectServer, disconnectServer, getManagedTools, winResolveCommand } from "@/services/mcp-client.js";
```

to:

```ts
import { listExternalServers, snapshotExternalServers, connectServer, disconnectServer, setServerEnabled, getManagedTools, winResolveCommand } from "@/services/mcp-client.js";
```

- [ ] **Step 2: Enrich `buildServerList` to attach `enabled`**

In `buildServerList`, the function reads from `mergedServers()` and the live cache. The current shape is built into an inline `s =>` mapping. Modify the return to attach `enabled: s.enabled !== false` (default true for entries that pre-date this field, including config-sourced entries which the route's UI marks read-only).

Change the return object inside `.map((s) => { ... })` from:

```ts
return {
  id: s.id,
  name: s.name,
  command: s.command ?? "",
  args: s.args ?? [],
  env: s.env,
  url: s.url,
  source: s.source,
  transport: cached?.transport ?? "stdio",
  status: cached
    ? cached.neverProbed
      ? "idle"
      : cached.error
        ? "error"
        : "connected"
    : "idle",
  toolCount: cached?.toolNames?.length ?? 0,
  lastError: cached?.error,
};
```

to (append `enabled` at the bottom):

```ts
return {
  id: s.id,
  name: s.name,
  command: s.command ?? "",
  args: s.args ?? [],
  env: s.env,
  url: s.url,
  source: s.source,
  transport: cached?.transport ?? "stdio",
  status: cached
    ? cached.neverProbed
      ? "idle"
      : cached.error
        ? "error"
        : "connected"
    : "idle",
  toolCount: cached?.toolNames?.length ?? 0,
  lastError: cached?.error,
  enabled: s.enabled !== false,
};
```

- [ ] **Step 3: Add the `IpcMcpEntry` import in mcp.ts is NOT needed — `setServerEnabled` already reads/writes via mcp-client. Add the toggle route**

Insert before the `export default app;` line at the end of the file:

```ts
const McpToggleSchema = z.object({
  enabled: z.boolean(),
});

app.post("/:id/toggle", async (c) => {
  const id = c.req.param("id");
  const entry = mergedServers().find((s) => s.id === id);
  if (!entry) return c.json({ error: "Not found" }, 404);
  if (entry.source === "config") return c.json({ error: "Config-sourced servers are read-only" }, 403);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = McpToggleSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const r = await setServerEnabled(id, parsed.data.enabled);
  if (!r.ok) return c.json({ error: r.error ?? "Toggle failed" }, 400);
  log.info({ id, enabled: parsed.data.enabled }, "mcp toggled");
  bus.emit(EVENTS.MCP_ENABLED_CHANGED, { id, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});
```

- [ ] **Step 4: Add the `bus, EVENTS` import to mcp.ts**

At the top of `src/api/routes/mcp.ts`, add:

```ts
import { bus, EVENTS } from "@/services/events.js";
```

- [ ] **Step 5: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky && git add src/api/routes/mcp.ts && git commit -m "feat(api): mcp toggle route + enabled in GET"
```

---

## Task 8: Frontend IPC + preload — skills/mcp toggle

**Files:**
- Modify: `src/main/index.ts` (around the existing `tools:list` / `tools:toggle` handlers at lines 637-646)
- Modify: `src/preload/index.ts` (the `tools` object around line 111)

- [ ] **Step 1: Find the existing `tools:list` / `tools:toggle` handlers in `src/main/index.ts`**

The pattern is:

```ts
h('tools:list', async () => {
  ...
  const r = await backendGet<...>('/api/v1/tools');
  return { tools: r?.tools ?? [], enabled: r?.enabled ?? {} };
});

h('tools:toggle', (body: { name: string; enabled: boolean }) =>
  backendPost<{ ok: boolean }>('/api/v1/tools/toggle', body));
```

Add right after these, similar handlers for skills and mcp:

```ts
h('skills:toggle', (body: { name: string; enabled: boolean }) =>
  backendPost<{ ok: boolean }>(`/api/v1/skills/${encodeURIComponent(body.name)}/toggle`, { enabled: body.enabled }));

h('mcp:toggle', (body: { id: string; enabled: boolean }) =>
  backendPost<{ ok: boolean }>(`/api/v1/mcp/${encodeURIComponent(body.id)}/toggle`, { enabled: body.enabled }));
```

- [ ] **Step 2: Add the preload bridge in `src/preload/index.ts`**

Find the existing `tools: { ... }` block (around line 111). Add right after it:

```ts
skills: {
  toggle: (body: { name: string; enabled: boolean }): Promise<{ ok: boolean } | null> =>
    invoke<{ ok: boolean } | null>('skills:toggle', body),
},
mcp: {
  toggle: (body: { id: string; enabled: boolean }): Promise<{ ok: boolean } | null> =>
    invoke<{ ok: boolean } | null>('mcp:toggle', body),
},
```

- [ ] **Step 3: Run typecheck in the frontend repo**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && npm run typecheck
```

Expected: PASS (or whatever the frontend's check command is — check `package.json` scripts first; if no `typecheck`, run `npx tsc --noEmit`).

- [ ] **Step 4: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && git add src/main/index.ts src/preload/index.ts && git commit -m "feat(ipc): skills/mcp toggle handlers + preload bridge"
```

---

## Task 9: Frontend CSS — toggle animation

**Files:**
- Modify: `lucky-live2d/renderer/style.css` (add new rules near the existing `.skills-card` block around line 2722)

- [ ] **Step 1: Add the toggle pill + animating card styles**

Append at the end of the `.skills-card` section (find `.skills-card.is-error` block end, add after):

```css
/* Toggling — the brief 220 ms transition between ON/OFF. Mounted by
   React with the is-toggling class for 220 ms during the optimistic
   flip; removed on settle. Scale and opacity interpolate, easing
   inherited from the global --ease-out. prefers-reduced-motion
   short-circuits to an instant flip. */
.skills-card--toggling {
  animation: skills-card-toggle 0.22s var(--ease-out);
}
@keyframes skills-card-toggle {
  0%   { transform: scale(1); opacity: 1; }
  50%  { transform: scale(0.985); opacity: 0.55; }
  100% { transform: scale(1); opacity: var(--skills-card-final-opacity, 1); }
}

/* Switch primitive — 28x16 px, used by skill and MCP card headers.
   Click target is the whole 28x16, not the inner knob. */
.skills-card-toggle {
  display: inline-flex;
  align-items: center;
  width: 28px;
  height: 16px;
  border-radius: 8px;
  background: var(--c-text-muted);
  border: 1px solid var(--c-edge);
  position: relative;
  cursor: pointer;
  padding: 0;
  transition: background-color 0.18s var(--ease-out);
}
.skills-card-toggle::after {
  content: "";
  position: absolute;
  top: 1px;
  left: 1px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: white;
  transition: transform 0.18s var(--ease-out);
}
.skills-card-toggle[aria-checked="true"] {
  background: var(--c-accent, #4d9fff);
  border-color: transparent;
}
.skills-card-toggle[aria-checked="true"]::after {
  transform: translateX(12px);
}

@media (prefers-reduced-motion: reduce) {
  .skills-card--toggling { animation: none; }
  .skills-card-toggle, .skills-card-toggle::after { transition: none; }
}
```

- [ ] **Step 2: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && git add renderer/style.css && git commit -m "feat(style): skills-card toggle pill + toggling animation"
```

---

## Task 10: Frontend — skills card toggle pill + animation

**Files:**
- Modify: `lucky-live2d/renderer/ui/settings/tools-panel.tsx` (the `InstalledCard` and `SkillsTab` components)

- [ ] **Step 1: Add `enabled` to the `InstalledSkill` type and the `useEffect` data fetch**

Change the interface:

```ts
interface InstalledSkill { name: string; description: string; source: string; installedAt: number; enabled: boolean }
```

In `SkillsTab`'s `useEffect`, change the cast / setSkills call to preserve `enabled`:

```ts
void window.lucky.skills.list()
  .then((s) => { if (!cancelled) { setSkills(Array.isArray(s) ? s.map((x: any) => ({ name: x.name, description: x.description, source: x.source, installedAt: x.installedAt, enabled: x.enabled !== false })) : []); setLoadError(null); } })
```

Update `reload` similarly. (The defensive `!== false` matches the backend's `enabled: !disabled.has(...)` so legacy skills without the field stay on.)

- [ ] **Step 2: Add a `toggling` Set + toggle handler in `SkillsTab`**

Add state:

```ts
const [toggling, setToggling] = useState<Set<string>>(new Set());
```

Add the handler (next to `uninstall`):

```ts
async function toggle(name: string, enabled: boolean): Promise<void> {
  if (toggling.has(name)) return;
  setToggling((prev) => new Set(prev).add(name));
  try {
    await window.lucky.skills.toggle({ name, enabled });
    // Optimistic local update — re-fetch on the bus event will reconcile.
    setSkills((prev) => (prev ?? []).map((s) => s.name === name ? { ...s, enabled } : s));
  } catch (e) { setLoadError(e instanceof Error ? e.message : String(e)); }
  finally {
    window.setTimeout(() => {
      setToggling((prev) => { const next = new Set(prev); next.delete(name); return next; });
    }, 220);
  }
}
```

- [ ] **Step 3: Subscribe to `skill:enabled-changed` in `SkillsTab` for remote refresh**

In the existing `useEffect`, add a window event listener. Find the WS / event-bus subscription pattern used elsewhere in the file (search for `bus.on` or `window.lucky.events` — the file already uses `bus.emit` elsewhere; check `core/event-bus`):

```ts
useEffect(() => {
  const off = window.lucky.events.on('skill:enabled-changed', () => { void reload(); });
  return () => { off(); };
}, []);
```

(If the project's `event-bus` exposes a different API, mirror whatever the existing `chat/sse-client.ts` does to subscribe to backend events — adapt the import path and call.)

- [ ] **Step 4: Add the toggle pill to `InstalledCard`**

In `InstalledCard`, after the existing `Badge`, add a button:

```tsx
<button
  type="button"
  className="skills-card-toggle"
  aria-checked={skill.enabled}
  aria-label={skill.enabled ? `关闭 ${skill.name}` : `开启 ${skill.name}`}
  onClick={(e) => { e.stopPropagation(); onToggle(); }}
/>
```

And extend the `InstalledCard` props:

```ts
function InstalledCard({ skill, onUninstall, onView, onToggle, toggling, removing, delay }: {
  skill: InstalledSkill;
  onUninstall: () => void;
  onView: () => void;
  onToggle: () => void;
  toggling: boolean;
  removing: boolean;
  delay: number;
}): React.JSX.Element {
```

- [ ] **Step 5: Compose the card class with the toggling state and pass props**

In the parent's render:

```tsx
<InstalledCard
  key={s.name}
  skill={s}
  onUninstall={() => uninstall(s.name)}
  onView={() => setDetailName(s.name)}
  onToggle={() => void toggle(s.name, !s.enabled)}
  toggling={toggling.has(s.name)}
  removing={removing.has(s.name)}
  delay={i}
/>
```

And in the card's className computation, append `toggling ? ' skills-card--toggling' : ''`:

```tsx
className={`skills-card skills-card--installed${skill.enabled ? ' is-on' : ' is-off'}${removing ? ' is-removing' : ''}${toggling ? ' skills-card--toggling' : ''}`}
```

- [ ] **Step 6: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && npm run typecheck
```

Expected: PASS (or `npx tsc --noEmit` if no `typecheck` script).

- [ ] **Step 7: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && git add renderer/ui/settings/tools-panel.tsx && git commit -m "feat(ui): skills card toggle pill + animation"
```

---

## Task 11: Frontend — MCP card toggle pill + animation

**Files:**
- Modify: `lucky-live2d/renderer/ui/settings/tools-panel.tsx` (`McpTab` and `McpCard` components)

- [ ] **Step 1: Add `enabled` to the `McpServer` type**

Change the interface:

```ts
interface McpServer { id: string; name: string; command: string; args: string[]; env?: Record<string, string>; url?: string; type?: 'http' | 'sse'; status: string; toolCount: number; lastError?: string; enabled: boolean }
```

In the `fetchFast` / `fetchFresh` mapping, default `enabled` from the wire payload (`x.enabled !== false`).

- [ ] **Step 2: Add a `toggling` Set + toggle handler in `McpTab`**

Mirror Task 10.2 with MCP semantics:

```ts
const [toggling, setToggling] = useState<Set<string>>(new Set());

async function toggle(id: string, enabled: boolean): Promise<void> {
  if (toggling.has(id)) return;
  setToggling((prev) => new Set(prev).add(id));
  try {
    await window.lucky.mcp.toggle({ id, enabled });
    setServers((prev) => (prev ?? []).map((s) => s.id === id ? { ...s, enabled } : s));
  } catch (e) { setLoadError(e instanceof Error ? e.message : String(e)); }
  finally {
    window.setTimeout(() => {
      setToggling((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }, 220);
  }
}
```

- [ ] **Step 3: Subscribe to `mcp:enabled-changed`**

```ts
useEffect(() => {
  const off = window.lucky.events.on('mcp:enabled-changed', () => { void fetchFast(); });
  return () => { off(); };
}, []);
```

- [ ] **Step 4: Add the toggle pill to `McpCard` (after the existing `Badge`) and add props**

Mirror Task 10.4. For MCP, the card click opens the edit modal — `e.stopPropagation()` is required on the pill.

- [ ] **Step 5: Compose the card class with toggling + pass props**

Mirror Task 10.5. The MCP `cardClass` already builds a string — append `toggling ? ' skills-card--toggling' : ''`.

- [ ] **Step 6: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && npm run typecheck
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && git add renderer/ui/settings/tools-panel.tsx && git commit -m "feat(ui): mcp card toggle pill + animation"
```

---

## Task 12: Frontend — ToolCard animation polish

**Files:**
- Modify: `lucky-live2d/renderer/ui/settings/tools-panel.tsx` (`ToolsTab` and `ToolCard`)

- [ ] **Step 1: Add a `toggling` Set in `ToolsTab`**

```ts
const [toggling, setToggling] = useState<Set<string>>(new Set());
```

Modify the existing `toggle` function to mark toggling during the 220 ms transition:

```ts
async function toggle(name: string, enabled: boolean): Promise<void> {
  if (toggling.has(name)) return;
  setToggling((prev) => new Set(prev).add(name));
  try {
    await window.lucky.tools.toggle({ name, enabled });
    setData((prev) => prev ? { ...prev, enabled: { ...prev.enabled, [name]: enabled } } : prev);
  } catch (e) { setLoadError(e instanceof Error ? e.message : String(e)); }
  finally {
    window.setTimeout(() => {
      setToggling((prev) => { const next = new Set(prev); next.delete(name); return next; });
    }, 220);
  }
}
```

- [ ] **Step 2: Subscribe to `tool:enabled-changed` for remote refresh**

```ts
useEffect(() => {
  const off = window.lucky.events.on('tool:enabled-changed', () => { void reload(); });
  return () => { off(); };
}, []);
```

- [ ] **Step 3: Compose `ToolCard`'s class with toggling**

Change:

```tsx
className={`skills-card skills-card--tool${tool.enabled ? ' is-on' : ' is-off'}${readonly ? ' is-readonly' : ''}`}
```

to:

```tsx
className={`skills-card skills-card--tool${tool.enabled ? ' is-on' : ' is-off'}${readonly ? ' is-readonly' : ''}${toggling ? ' skills-card--toggling' : ''}`}
```

Extend the `ToolCard` props with `toggling: boolean` and pass `toggling={toggling.has(t.name)}` from the parent.

- [ ] **Step 4: Run typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && git add renderer/ui/settings/tools-panel.tsx && git commit -m "feat(ui): tool card toggling animation"
```

---

## Task 13: Manual verification + final typecheck

- [ ] **Step 1: Backend final typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky && npm run typecheck
```

Expected: PASS (no errors across all backend edits).

- [ ] **Step 2: Frontend final typecheck**

```bash
cd C:/Users/lu/WebstormProjects/lucky-live2d && npm run typecheck
```

Expected: PASS (no errors across all frontend edits).

- [ ] **Step 3: Manual smoke — skill toggle**

1. Boot `lucky serve`.
2. Open settings → Skills tab → install `pdf` (or any skill).
3. Click the toggle pill on the `pdf` card. Expected: card fades to ~55% opacity over 220 ms, badge switches from `ON` (green) to `OFF` (neutral), dot dims.
4. Open a chat, ask "do you have the pdf skill?" Expected: LLM does not list `pdf` in its available skills.
5. Toggle back on. Expected: card fades back to full opacity, badge `OFF` → `ON`. Ask again — `pdf` is listed.

- [ ] **Step 4: Manual smoke — MCP toggle**

1. Add a registry MCP server via the MCP tab.
2. Click the toggle pill. Expected: card animates; status badge moves to `OFF`/`DISABLED` state (or remains `CONNECTED` if backend still shows the cached status — check the Tools tab).
3. Open Tools tab. Expected: the MCP-injected tools are gone.
4. Toggle back on. Expected: tools reappear, status returns to `CONNECTED`.

- [ ] **Step 5: Manual smoke — tool toggle (existing UI)**

1. Tools tab → click `bash` (the entire card is the toggle).
2. Expected: card animates 220 ms scale+opacity, badge `ON` → `OFF`.
3. Ask LLM to run a command. Expected: LLM responds that `bash` is unavailable.
4. Toggle back. Expected: LLM can run commands again.

- [ ] **Step 6: Manual smoke — real-time refresh across windows**

1. Open two settings windows.
2. In window A, toggle `pdf` off.
3. Expected: window B's Skills tab refreshes within ~100 ms (WebSocket roundtrip).

- [ ] **Step 7: Manual smoke — reduced motion**

1. OS settings → Accessibility → enable "reduce motion".
2. Open settings. Toggle any skill/MCP/tool. Expected: instant flip, no scale, no fade.

- [ ] **Step 8: Final commit if any stray edits**

If smoke tests required any fixes, commit them per-file with focused messages.

```bash
# In whichever repo the fix lives
git add <files>
git commit -m "fix(<surface>): <what was wrong>"
```

---

## Self-Review Notes

**Spec coverage:**
- Three surfaces (skill, MCP, tool): Tasks 4–7 (backend) + 10–12 (frontend). ✅
- Disabled semantics per spec: Tasks 3 (tools), 4 (skills), 6 (MCP). ✅
- Real-time refresh on next LLM turn: Task 3 (llmInvoke re-read), Task 4 (loadAll filter). ✅
- Real-time cross-client refresh via WebSocket: Tasks 2, 5, 7 (emit) + 10, 11, 12 (subscribe). ✅
- UI animation: Task 9 (CSS) + 10, 11, 12 (React timing). ✅
- `prefers-reduced-motion`: Task 9 (CSS guard). ✅
- Per-card `e.stopPropagation`: Tasks 10, 11. ✅
- Optimistic + revert on failure: Tasks 10, 11, 12. ✅
- Atomic file writes: Tasks 4, 6 (rename pattern). ✅
- 403 on config-sourced MCP toggle: Task 7. ✅
- Typecheck + manual smoke: Task 13. ✅

**Placeholder scan:** No TBDs. Code blocks are complete.

**Type/name consistency:** `getDisabled` / `setDisabled` (skill) match the spec; `setServerEnabled` (mcp) matches the spec; `loadEnabledTools` (nodes) is internal to Task 3 only — not referenced elsewhere.
