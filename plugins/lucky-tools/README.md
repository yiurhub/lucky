---
description: "The one dsh row that registers lucky's whole tool pool — mcp_auth, edit_persona and the four Live2D stage tools — on ctx.tools, for anyone adding or debugging a lucky tool."
kind: "package-reference"
---

# @lucky/dsh-tools

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-tools` is the one registration point through which lucky's builtin tools become model-visible. It is a single plugin with one module per tool family — [`src/mcp.ts`](src/mcp.ts) (`mcp_auth`), [`src/persona.ts`](src/persona.ts) (`edit_persona`) and [`src/live2d.ts`](src/live2d.ts) (the four Live2D stage tools) — and `apply()` mounts each as a child fiber on its own context, so each owns its `ctx.tools` rows under its own service name. The tool bodies stay in their owning packages (`@lucky/mcp`, `@lucky/persona`, `@lucky/live2d`) as real module edges, so the backend and the desktop renderer read one declaration, and the zod → JSON Schema projection is one implementation, in `@lucky/tools` (`src/dsh.ts`). A new tool is a module beside these — never a plugin of its own. Its only context dependency is `inject = ['tools']`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The bundle patch declares the row and nothing else:

```yaml
- id: lucky-tools
  name: '@lucky/dsh-tools'
```

dsh resolves a row by package name, so the directory (`plugins/lucky-tools`) and the package name (`@lucky/dsh-tools`) are two identities that must both stay as they are. `Config` is an empty schema — there is nothing to configure here; the tool modules carry their own rows.

### What mounting does

`apply()` walks `TOOL_PLUGINS` — `toolMcp`, `toolPersona`, `toolLive2d`, in that order — and mounts each module as a child fiber of this plugin's context. All three are this package's own files (`./mcp.js`, `./persona.js`, `./live2d.js`); a mount that rejects is caught and logged (`tool plugin mount failed: …`) at warn level, and never fails the boot or the plugin. Disposing this fiber disposes the children, and each child's disposal unregisters the tools it registered.

### When to choose it

Use it whenever a lucky tool should be callable by the model: this is the row that puts tools into the catalog, and adding one means adding a module here and a line in `TOOL_PLUGINS`. Never give a new tool a package or a patch row of its own — a second row would race the same `ctx.tools` slots, and the per-tool package shape was tried and rejected; the `live2d.ts` module is the shape every tool follows.

### User-visible effect

- `mcp_auth`, `edit_persona`, `live2d_expression`, `live2d_expression_stack_control`, `live2d_set_param` and `play_motion` appear in the console's tool list (`GET /api/v1/tools`), attributed by source (`builtin` vs `live2d`).
- Every child follows `~/.lucky/tools.json`: a tool disabled there is not registered at all, so the console is the only place it can be turned back on — the tools route pushes `sync()` after every toggle.
- The card a pending call draws comes from the tool's own `toolMeta`: `edit_persona` renders as an edit titled with the new name, `mcp_auth` as a generic card carrying the server name.

### Name collisions

A name a dsh-shipped definition already owns keeps its slot: the tool set each child mounts skips registration when `ctx.tools.get(name)` resolves, and this package's own note records that `ctx.tools.register` throws on duplicates within one layer. The reserved Code Mode transport name `run_code` is refused explicitly by the shared tool set every child mounts.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the plugin mounts its modules and what each one contributes; the observable effect is covered in [Use this package](#use-this-package).

### Design concept

- **One plugin, one row.** dsh loads a plugin per row, and lucky spends its single row for the whole tool pool: a tool is a module inside this package that mounts as a child fiber. Per-tool packages and per-tool patch rows were both rejected — a new tool must never mean a new plugin.
- **Mount, don't reimplement.** The tool bodies are real module edges into `@lucky/mcp`, `@lucky/persona` and `@lucky/live2d` — not copies. A child therefore owns exactly one thing: the `ctx.tools.register` call, made through `mountToolSet`. The zod → JSON Schema projection and the pending-call card hints are one implementation, in `@lucky/tools` (`src/dsh.ts`).
- **The declaration stays with its domain.** `mcp_auth` is declared in `@lucky/mcp`, `edit_persona` in `@lucky/persona`, the stage tools in `@lucky/live2d`; the module here names the const and the service name and nothing else. That is what lets the pet renderer and the backend read one declaration instead of two.
- **Registration is visibility.** A tool that is not registered is not in the catalog the turn binds, which is why every child applies the settings toggle by registering and unregistering rather than by filtering a call at request time.
- **Failure is contained.** A child that cannot mount is a missing tool, not a dead backend: the plugin logs and keeps the other children.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin: `name`/`inject`/`Config`, the `TOOL_PLUGINS` list, the contained `mount`, `apply` |
| [`src/mcp.ts`](src/mcp.ts) | The `mcp_auth` child — service `luckyToolMcp` |
| [`src/persona.ts`](src/persona.ts) | The `edit_persona` child — service `luckyToolPersona` |
| [`src/live2d.ts`](src/live2d.ts) | The Live2D stage-tool child — `LIVE2D_TOOLS` under service `luckyLive2dTools` |

### What a child registers

Each child calls `mountToolSet(ctx, { service, tools, label })` from `@lucky/tools/dsh.js` and nothing else. That call `ctx.effect`s a `ToolSet`, which adapts each `LuckyTool` into a dsh `ToolDefinition`: `name` and `description` pass through, the zod `schema` is converted to JSON Schema for `parameters`, `output.schema` stays open with a renderer that emits the returned value as one text block, `execute` calls the lucky implementation with `exec.signal` and the calling session (`exec.agent.session.header.id`) as `configurable.sessionId`, and `presentCall` reads the tool's `toolMeta` entry (`customLabel` first, else the `displayKeys` values joined) to title a generic card whose kind is `execute` for `bash`, `edit` when the meta mutates, `read` when it is read-only, and `other` otherwise. Forwarding the session matters wherever a body resolves one — the persona it edits, the voice it speaks in — and a call that arrives without one reads lucky's default session.

The service name is the bridge the console reaches: `DECLARATION_SERVICES` (`api/routes/capability/tools.ts`) lists `luckyLive2dTools`, `luckyToolMcp` and `luckyToolPersona`, and a settings toggle pushes `sync()` to each of them.

### The three children

- **`mcp.ts`** (`luckyToolMcp`) registers `mcp_auth`, declared in [`@lucky/mcp`](../../packages/mcp/mcp/src/mcp-auth.tool.ts). The tool takes one required string, `server`, and its body dynamically imports `@lucky/mcp/index.js` and calls `triggerMcpAuth(server)` — the dynamic import is deliberate, so loading this plugin does not pull the MCP stack into the module graph. It answers `Authorized MCP server "<server>" — its tools are now available.` on success, and on failure the reason plus the servers still parked (`Servers awaiting auth: …`, or `No servers are currently awaiting auth.`). The call is interactive: it opens a browser and waits for the callback, so the tools land on the next turn, not this one.
- **`persona.ts`** (`luckyToolPersona`) registers `edit_persona`, declared in [`@lucky/persona`](../../packages/persona/persona/src/edit-persona.tool.ts). Seven optional fields — `name`, `character`, `traits` (string array), `voice` (the `## Voice` block, prose rather than an engine voice id), `ttsEngine`, `ttsVoice`, `emotionVector` (string array) — with a refinement requiring at least one, merged over the persona already on disk. `id` is never writable and `live2d_model` / `live2d_config` are carried over untouched, so a call cannot move the file or disturb the stage configuration. The body resolves the session from `config?.configurable?.sessionId` (falling back to lucky's default) and then the persona bound to it; a successful call writes the merged persona and returns `Persona "<id>" updated. Changed: <field list>.` The write path is the service's — this plugin never touches a persona file.
- **`live2d.ts`** (`luckyLive2dTools`) registers the four stage tools from `LIVE2D_TOOLS` ([`@lucky/live2d`](../../packages/live2d/live2d/src/tools.ts)). They are the reason the child shape exists: the declarations live in a package the renderer also imports, and the host-side bodies report client-side execution while the pet renderer executes the calls.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../../packages/core/tools/src/dsh.ts`](../../packages/core/tools/src/dsh.ts) — `mountToolSet`, `ToolSet` and `toDefinition`: the projection every child mounts.
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) — `defineTool` and the `ToolMeta` side-table every child reads.
- [`../../packages/mcp/mcp/src/mcp-auth.tool.ts`](../../packages/mcp/mcp/src/mcp-auth.tool.ts) — the `mcp_auth` declaration and its `ToolMeta` hints.
- [`../../packages/persona/persona/src/edit-persona.tool.ts`](../../packages/persona/persona/src/edit-persona.tool.ts) — the `edit_persona` declaration, schema and card hint.
- [`../../packages/live2d/live2d/src/tools.ts`](../../packages/live2d/live2d/src/tools.ts) — the `LIVE2D_TOOLS` declarations and the stage-attachment contract.
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) — the composition row and its neighbors.
- [Root README](../../README.md) — how the backend, the desktop client and the dsh host relate.

-----

<a id="model-experience"></a>
## Model Experience

### Lucky's builtin tools

#### What the model sees

Six tool definitions, assembled by the children: `mcp_auth` (one required string, `server`), `edit_persona` (seven optional fields, at least one required), and the stage tools `live2d_expression`, `live2d_expression_stack_control`, `live2d_set_param` and `play_motion`. Each carries the description its declaration wrote, including why it exists and what it returns.

#### Token effect

One definition per registered tool — description plus argument schema — in every request's catalog while it stays registered. This plugin adds no prompt section and no system-prompt text; only the tool rows are its doing.

#### KV Cache effect

The definitions are fixed for the life of a registration, so a stable catalog reproduces a stable tool prefix. A registration or unregistration (a toggle, a host restart) changes the set, and the prefix rebuilds once behind it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what this package does not do today.

- **A failed child mount is only a log line** — a module whose plugin fails to mount is simply absent from the catalog and from the console list; nothing retries it before the next boot.
- **The tool set is static** — `TOOL_PLUGINS` is a module constant, so a tool can only join by being added there and rebuilding the plugin lib; there is no runtime add. That is the intended shape, not an oversight.
- **The settings toggle only reaches the bridges the tools route names** — `DECLARATION_SERVICES` (`api/routes/capability/tools.ts`) is the hardcoded list of bridge service names a toggle pushes `sync()` to, so a child added to `TOOL_PLUGINS` without its service name added there would keep its tool registered until the next boot, whatever `~/.lucky/tools.json` says.
- **A collision is silent** — when a dsh-shipped definition already owns a name, the child skips it with no warning; the tool simply keeps the dsh behavior.
- **The projection is one emitter for one zod line** — every child goes through the same `zod-to-json-schema` call in `@lucky/tools`, so a tool whose declaration moves to zod 4 would need that emitter revisited rather than a per-module override.
- **A schema that fails to convert degrades to an open object** — the fallback is `{ type: 'object', properties: {} }`, so the model would see the tool with no parameters at all rather than not seeing it.
- **The result is unconstrained text** — `output.schema` is `{}` and `render` emits whatever the body returned as one text block.
- **A call can block on a human** — `mcp_auth` is interactive by design; a turn that calls it waits for a browser round trip that nothing here bounds.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Two red lines. `name` must equal the package name (`@lucky/dsh-tools`) or dsh never loads the row, and `inject = ['tools']` is what guarantees the registry exists when a child applies. The other is the projection's emitter: the tools declare their schemas on the zod 3 line (`@lucky/mcp`, `@lucky/persona` and `@lucky/live2d` all pin `3.25.76`), and it is `zod-to-json-schema` + `target: 'openApi3'` with the `$schema` key stripped that reads a v3 shape — zod's own `toJSONSchema` reads only v4 and throws on these, which would fail the set's `sync()` and leave its tools unregistered. That emitter lives in `@lucky/tools` (`src/dsh.ts`), one implementation for all three children, so a change to the card shape or the schema conversion lands once.

Adding a tool means three lines: the declaration in its owning package, a module here in `live2d.ts`'s shape (its own `name` of the form `@lucky/dsh-tools/<x>`, its own service, one `mountToolSet` call), and an entry in `TOOL_PLUGINS`. Then its service name goes into `DECLARATION_SERVICES` or the console cannot list or toggle it. A package per tool is not an option: that shape was built and removed.

</details>
