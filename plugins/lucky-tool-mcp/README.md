---
description: "The dsh tool plugin that registers lucky's mcp_auth tool on ctx.tools — one tool, no behavior of its own — for anyone changing what the model sees when an MCP server needs authorizing."
kind: "package-reference"
---

# @lucky/dsh-tool-mcp

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-tool-mcp` registers exactly one tool, `mcp_auth`, on the dsh `ctx.tools` registry. The tool's implementation object (`mcpAuthTool`) stays in lucky's own module graph — a real module edge into `@lucky/mcp`, not a copy — and this package owns only the three things dsh needs: the `ctx.tools.register` call, the zod → JSON Schema projection of the tool's parameters, and the pending-call card hints. It reads the same `toolMeta` side-table as every other lucky tool consumer, so the render hints are declared once, in the tool's own file. Nothing here talks to an MCP server: the OAuth flow this tool triggers belongs to `@lucky/mcp`.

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

There is no patch row of its own today: the plugin is mounted as a child fiber by `@lucky/dsh-tools`, the aggregate row the bundle patch declares. Its header records that it can become a loader row once per-tool rows replace the aggregate. `Config` is an empty schema and registration is unconditional — there is nothing to enable, configure or pass in. Its only context dependency is `inject = ['tools']`.

### When it applies

It applies whenever a turn's tool catalog should offer `mcp_auth`: a server parked in the needs-auth state, or a token that expired and left its tools missing. If an MCP server never needs authorization, the tool is simply never called.

### User-visible effect

`mcp_auth` appears in the console's tool list (`GET /api/v1/tools`) attributed to `builtin`, and in the catalog every turn binds. It is not governed by `~/.lucky/tools.json`: that store is read by the Live2D child of the aggregate, not by this plugin, so no toggle removes it.

### When it steps aside

A name dsh already ships keeps its slot. Before registering, `apply()` skips a tool whose name resolves through `ctx.tools.get(name)`, and refuses the reserved Code Mode transport name `run_code` outright. Both are silent: the plugin registers nothing and the tool keeps whatever behavior owned the name.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section is the projection that produces it.

### Design concept

- **A registration seam, not a tool.** The tool's identity, description and zod schema are declared in `@lucky/mcp`; this module adapts that object to dsh's `ToolDefinition` shape. Losing this plugin loses the tool from the catalog, never the implementation.
- **One contract, three consumers.** The tool is declared with `defineTool` and wrapped in `ToolMeta` from `@lucky/tools`, so the card hints here and the ones the desktop reads are the same table — nothing is redeclared per consumer.
- **Lazy where it is expensive.** The tool body imports `@lucky/mcp`'s service at call time, so loading the plugin does not pull the MCP stack into the module graph.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin identity (`name`/`inject`/`Config`), `jsonSchemaOf`, `presentCallOf`, `toDefinition`, `apply` |

### The projection

`toDefinition` maps one `LuckyTool` onto a dsh definition:

| Field | Source |
|---|---|
| `name`, `description` | the tool declaration (`description` falls back to an empty string) |
| `parameters` | `jsonSchemaOf` — `zodToJsonSchema(schema, { target: 'openApi3' })` with the `$schema` key dropped |
| `output` | an open `schema` plus a `render` that emits the returned value as one text block (`JSON.stringify(value, null, 2)` when it is not a string) |
| `execute` | `t.invoke(args, { signal: exec.signal })` — the lucky implementation, cancellation forwarded |
| `presentCall` | `presentCallOf` over the tool's `toolMeta` entry |

`presentCallOf` titles a `generic` card: the label comes from `meta.customLabel(args)` first, else the values of `meta.displayKeys` that are strings, joined by a space; the title becomes `mcp_auth (github)` when a label exists and the bare name otherwise; the kind is `edit` when the meta mutates, `read` when it is read-only, `execute` for `bash`, and `other` here — `mcp_auth`'s meta only declares `displayKeys`.

### The tool being registered

`mcpAuthTool` takes one required string, `server` — the MCP server's display name. Its body dynamically imports `@lucky/mcp/index.js` and calls `triggerMcpAuth(server)`: on success it answers `Authorized MCP server "<server>" — its tools are now available.`; on failure it appends either the servers currently awaiting auth (`Servers awaiting auth: …`) or `No servers are currently awaiting auth.` The call is interactive — the flow opens a browser and waits for the callback — and the tools arrive on the next turn, not this one.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../../packages/mcp/mcp/src/mcp-auth.tool.ts`](../../packages/mcp/mcp/src/mcp-auth.tool.ts) — the declaration this plugin projects, including its `ToolMeta` hints.
- [`../../packages/mcp/mcp/README.md`](../../packages/mcp/mcp/README.md) — the OAuth flow and the parked-server state the tool resolves.
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) — `defineTool` and the `ToolMeta` side-table.
- [`../lucky-tools/src/index.ts`](../lucky-tools/src/index.ts) — the aggregate that mounts this plugin.
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) — the composition rows, where the aggregate is declared.

-----

<a id="model-experience"></a>
## Model Experience

### The mcp_auth tool

#### What the model sees

One tool definition named `mcp_auth` with a single required string, `server`, and a description that states the situation it exists for (a tool call reporting that an MCP server needs OAuth, or the server's tools missing after a token expiry), what it does (opens a browser and waits for the callback), and when the effect lands (the tools become available on the next turn).

#### Token effect

One definition — description plus argument schema — in every request while the plugin is mounted, plus the result text of any call. No prompt section, no system-prompt text.

#### KV Cache effect

The definition is fixed for the life of the registration; only the result text of a call appends to the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what this plugin does not do today.

- **Registration cannot be undone at runtime** — the tool is registered once in `apply` and leaves only when the fiber is disposed (a host restart or a re-mount); no store or route unregisters it.
- **The settings toggle does not reach it** — `~/.lucky/tools.json` is not read here, so an `enabled: false` entry for `mcp_auth` changes nothing model-facing.
- **A schema that fails to convert degrades to an open object** — the fallback is `{ type: 'object', properties: {} }`, so the model would see the tool with no parameters at all rather than not seeing it.
- **The result is unconstrained text** — `output.schema` is `{}` and `render` emits whatever the body returned as one text block.
- **Only `signal` is forwarded** — the projection passes no `configurable.sessionId`, so a body that resolves a session of its own falls back to lucky's default session. `mcp_auth` reads no session, so it is unaffected today.
- **A call can block on a human** — the tool is interactive by design; a turn that calls it waits for a browser round trip that nothing here bounds.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`name` must equal the package name (`@lucky/dsh-tool-mcp`) or dsh never loads the plugin, and `inject = ['tools']` is what guarantees the registry exists when `apply` runs. The `z` imported here is schemastery and is used only for `Config`; the tool's own schema is zod and reaches dsh through `zod-to-json-schema`, so a zod shape that emitter cannot read would surface as the open-object fallback rather than as an error. The projection functions — `jsonSchemaOf`, `presentCallOf`, `toDefinition` — are deliberate copies of the ones in `@lucky/dsh-tool-persona` and in the aggregate's Live2D child, because the three load through different module graphs; a change to the card shape has to land in all three. Adding a second tool to the loop means adding it here and accepting that the settings store still will not govern it. The `run_code` guard is not decoration: that name is a reserved dsh transport and registering it would be a hard failure.

</details>
