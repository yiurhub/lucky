---
description: "The dsh row that mounts lucky's per-tool plugins — mcp_auth, edit_persona and the four Live2D stage tools — onto ctx.tools, for anyone adding or debugging a lucky tool."
kind: "package-reference"
---

# @lucky/dsh-tools

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-tools` is the one dsh row through which lucky's builtin tools become model-visible. Each lucky tool is already an independent dsh-shaped plugin that registers itself into `ctx.tools`; this package's `apply()` mounts them all as child fibers on its own context — `@lucky/dsh-tool-mcp` (`mcp_auth`), `@lucky/dsh-tool-persona` (`edit_persona`) and its own `live2d.ts` child for the four Live2D stage tools. It declares no tool of its own: the bodies live in `@lucky/mcp`, `@lucky/persona` and `@lucky/live2d`, the children own their registration, and the aggregate contributes the single bundle-patch row that keeps them mounted. Its only context dependency is `inject = ['tools']`.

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

dsh resolves a row by package name, so the directory (`plugins/lucky-tools`) and the package name (`@lucky/dsh-tools`) are two identities that must both stay as they are. `Config` is an empty schema — there is nothing to configure here; the children carry their own behavior.

### What mounting does

`apply()` walks `TOOL_PLUGINS` — `toolMcp`, `toolPersona`, `toolLive2d`, in that order — and mounts each entry as a child fiber of this plugin's context. A mount that rejects is caught and logged (`tool plugin mount failed: …`) at warn level; it never fails the boot or the aggregate. Disposing this fiber disposes the children, and each child's disposal unregisters the tools it registered.

### When to choose it

Use it whenever a lucky tool should be callable by the model: this is the row that puts a tool into the catalog, and adding a tool means adding its plugin module to `TOOL_PLUGINS`. Do not add a second row for a tool this aggregate already mounts — two rows would race the same `ctx.tools` slots. If the per-tool rows ever move into the patch layer or a profile bundle list, this package shrinks to nothing; the children do not depend on it.

### User-visible effect

- `mcp_auth`, `edit_persona`, `live2d_expression`, `live2d_expression_stack_control`, `live2d_set_param` and `play_motion` appear in the console's tool list (`GET /api/v1/tools`), attributed by source (`builtin` vs `live2d`).
- The Live2D child follows `~/.lucky/tools.json`: a stage tool disabled there is not registered at all, so the console is the only place it can be turned back on — the tools route pushes `sync()` after every toggle.
- That toggle reaches nothing else. `mcp_auth` and `edit_persona` register unconditionally, so their entry in the same store is a preference the model never sees.

### Name collisions

A name a dsh-shipped definition already owns keeps its slot: the per-tool children skip registration when `ctx.tools.get(name)` resolves, and this package's own note records that `ctx.tools.register` throws on duplicates within one layer. The reserved Code Mode transport name `run_code` is refused explicitly by both children.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the aggregate mounts its children and what a child contributes; the observable effect is covered in [Use this package](#use-this-package).

### Design concept

- **One row, many tools.** dsh loads a plugin per row, and lucky's tools are already plugins; the aggregate exists so the patch layer keeps a single entry instead of one per tool. Everything downstream of `ctx.plugin` is ordinary cordis fiber mechanics.
- **Mount, don't reimplement.** The tool bodies are real module edges into `@lucky/mcp`, `@lucky/persona` and `@lucky/live2d` — not copies. A child therefore owns exactly three things: the `ctx.tools.register` call, the zod → JSON Schema projection, and the pending-call card hints.
- **Registration is visibility.** A tool that is not registered is not in the catalog the turn binds, which is why the Live2D child applies the settings toggle by registering and unregistering rather than by filtering a call at request time.
- **Failure is contained.** A child that cannot mount is a missing tool, not a dead backend: the aggregate logs and keeps the other children.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The aggregate plugin: `name`/`inject`/`Config`, the `TOOL_PLUGINS` list, the contained `mount`, `apply` |
| [`src/live2d.ts`](src/live2d.ts) | The Live2D child: `toDefinition`, the `~/.lucky/tools.json` `enabled` map, the `luckyLive2dTools` service with `sync`/`list`/`stop` |

### What a child registers

Each child adapts a `LuckyTool` into a dsh `ToolDefinition`: `name` and `description` pass through, the zod `schema` is converted to JSON Schema for `parameters`, `output.schema` stays open with a renderer that emits the returned value as one text block, `execute` calls the lucky implementation with `exec.signal`, and `presentCall` reads the tool's `toolMeta` entry (`customLabel` first, else the `displayKeys` values joined) to title a generic card whose kind is `execute` for `bash`, `edit` when the meta mutates, `read` when it is read-only, and `other` otherwise. Only `signal` is forwarded — a body that resolves a session of its own reads lucky's default session.

### The Live2D child

This one is not a per-tool module: it is a `Service` named `luckyLive2dTools` registered through `ctx.effect`, so a fiber disposal also disposes the registrations. `sync()` reads the `enabled` map (an absent file or entry reads as enabled), registers every declaration in `LIVE2D_TOOLS` that is on and unowned, and drops the ones the store turned off. `list()` returns the declarations as name plus description — the console needs it because a disabled tool is absent from the dsh registry and could otherwise never be listed back. The stage tools' host-side bodies report client-side execution; the pet renderer runs them.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../lucky-tool-mcp/src/index.ts`](../lucky-tool-mcp/src/index.ts) — the `mcp_auth` child.
- [`../lucky-tool-persona/src/index.ts`](../lucky-tool-persona/src/index.ts) — the `edit_persona` child.
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) — `defineTool` and the `ToolMeta` side-table every child reads.
- [`../../packages/live2d/live2d/src/tools.ts`](../../packages/live2d/live2d/src/tools.ts) — the `LIVE2D_TOOLS` declarations and the stage-attachment contract.
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) — the composition row and its neighbors.
- [Root README](../../README.md) — how the backend, the desktop client and the dsh host relate.

-----

<a id="model-experience"></a>
## Model Experience

### Lucky's builtin tools

#### What the model sees

Six tool definitions, assembled by the children: `mcp_auth` (one required string, `server`), `edit_persona` (five optional fields, at least one required), and the stage tools `live2d_expression`, `live2d_expression_stack_control`, `live2d_set_param` and `play_motion`. Each carries the description its declaration wrote, including why it exists and what it returns.

#### Token effect

One definition per registered tool — description plus argument schema — in every request's catalog while it stays registered. This package adds no prompt section and no system-prompt text; only the tool rows are its doing.

#### KV Cache effect

The definitions are fixed for the life of a registration, so a stable catalog reproduces a stable tool prefix. A registration or unregistration (a Live2D toggle, a host restart) changes the set, and the prefix rebuilds once behind it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what this package does not do today.

- **A failed child mount is only a log line** — a tool whose plugin fails to mount is simply absent from the catalog and from the console list; nothing retries it before the next boot.
- **The tool set is static** — `TOOL_PLUGINS` is a module constant, so a tool can only join by being added there and rebuilding the plugin lib; there is no runtime add.
- **The settings toggle only reaches the Live2D child** — the tools route records `enabled` for every tool but pushes a registration re-sync only through `luckyLive2dTools`, so disabling `mcp_auth` or `edit_persona` changes nothing the model sees.
- **A collision is silent** — when a dsh-shipped definition already owns a name, the child skips it with no warning; the tool simply keeps the dsh behavior.
- **The card projection is duplicated** — the same `toDefinition`/`presentCallOf` pair lives in each child, and the Live2D copy's schema conversion differs from the other two.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Two red lines. `name` must equal the package name (`@lucky/dsh-tools`) or dsh never loads the row, and `inject = ['tools']` is what guarantees the registry exists when a child applies. The second is the schema projection in the Live2D child: it goes through zod's own emitter and then a `JSON.parse(JSON.stringify(…))` round-trip, because the emitter leaves a Standard-Schema carrier under a `~standard` key that is not lossless JSON, and dsh refuses to project any tool whose parameters contain one — the console then reads no tools at all. The other two children use `zod-to-json-schema` with `target: 'openApi3'` and strip `$schema`; that difference is real and worth knowing before "unifying" the three modules. The card projection itself is copy-pasted across all three children on purpose (different module graphs, same three consumers of the meta table), so a change to the card shape has to land in all three or the cards diverge by tool.

</details>
