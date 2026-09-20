---
description: "The dsh tool plugin that registers lucky's edit_persona tool on ctx.tools — one tool, no behavior of its own — for anyone changing how the model edits the active character card."
kind: "package-reference"
---

# @lucky/dsh-tool-persona

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-tool-persona` registers exactly one tool, `edit_persona`, on the dsh `ctx.tools` registry. The tool's implementation object (`editPersonaTool`) stays in lucky's own module graph — a real module edge into `@lucky/persona`, not a copy — and this package owns only the three things dsh needs: the `ctx.tools.register` call, the zod → JSON Schema projection of the tool's parameters, and the pending-call card hints. It reads the same `toolMeta` side-table as every other lucky tool consumer, so the render hints and the `mutates` flag that turns the card into an edit are declared once, in the tool's own file. It reads no persona file itself; every write belongs to `@lucky/persona`.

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

It applies whenever the user asks the character to change how it behaves, talks or feels — a persona edit the model is expected to make itself, persisted to disk so it survives a restart. A user who never asks for that never sees the tool called.

### User-visible effect

`edit_persona` appears in the console's tool list (`GET /api/v1/tools`) attributed to `builtin`, and in the catalog every turn binds; its pending-call card renders as an edit, titled with the new `name` when the call carries one. It is not governed by `~/.lucky/tools.json`: that store is read by the Live2D child of the aggregate, not by this plugin, so no toggle removes it. A successful call rewrites the persona file on disk, so the next turn's persona prompt section carries the change.

### When it steps aside

A name dsh already ships keeps its slot. Before registering, `apply()` skips a tool whose name resolves through `ctx.tools.get(name)`, and refuses the reserved Code Mode transport name `run_code` outright. Both are silent: the plugin registers nothing and the tool keeps whatever behavior owned the name.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section is the projection and the body it lands on.

### Design concept

- **A registration seam, not a tool.** The tool's identity, description and zod schema are declared in `@lucky/persona`; this module adapts that object to dsh's `ToolDefinition` shape. Losing this plugin loses the tool from the catalog, never the implementation.
- **One contract, three consumers.** The tool is declared with `defineTool` and wrapped in `ToolMeta` from `@lucky/tools`, so the card hints here and the ones the desktop reads are the same table — nothing is redeclared per consumer.
- **The write path is the service's.** The body merges and calls `writePersona`; this plugin never touches a file, so the on-disk shape and the cache invalidation stay in one place.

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

`presentCallOf` titles a `generic` card: the label comes from `meta.customLabel(args)` first, else the values of `meta.displayKeys` that are strings, joined by a space — here `displayKeys` is `['name']`, so the title becomes `edit_persona (<the new name>)` when the patch carries one, and the bare name otherwise. The kind is `edit`, because the tool's meta declares `mutates: true`; a read-only meta would give `read` and `bash` would give `execute`.

### The tool being registered

`edit_persona` accepts five optional fields — `name`, `character`, `traits` (string array), `voice`, `emotionVector` (string array) — with a refinement requiring at least one, and merges them over the persona already on disk. `id` is never writable, and `live2d_model` / `live2d_config` are carried over untouched, so a call cannot move the file or disturb the stage configuration. The body resolves the session from `config?.configurable?.sessionId`, falling back to lucky's default session, then the persona bound to that session, and answers with an error string when the id is empty or when the resolved persona has no on-disk file. On success it writes the merged persona and returns `Persona "<id>" updated. Changed: <field list>.`

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../../packages/persona/persona/src/edit-persona.tool.ts`](../../packages/persona/persona/src/edit-persona.tool.ts) — the declaration this plugin projects, including its `ToolMeta` hints.
- [`../../packages/persona/persona/README.md`](../../packages/persona/persona/README.md) — the persona service: the store, the default seed, the session binding.
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) — `defineTool` and the `ToolMeta` side-table.
- [`../lucky-tools/src/index.ts`](../lucky-tools/src/index.ts) — the aggregate that mounts this plugin.
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) — the composition rows, where the aggregate is declared.

-----

<a id="model-experience"></a>
## Model Experience

### The edit_persona tool

#### What the model sees

One tool definition named `edit_persona` with five optional parameters (at least one required by the schema) and a description that states what it edits, that omitted fields are left untouched, and the two things it cannot do: change the Live2D configuration, or bootstrap a persona that is not already attached.

#### Token effect

One definition — description plus argument schema — in every request while the plugin is mounted, plus the result text of any call and, indirectly, the edited persona text the persona prompt section carries on later turns.

#### KV Cache effect

The definition is fixed for the life of the registration. A successful edit changes the persona prompt section, which invalidates the cached prompt prefix once, at the next turn.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what this plugin does not do today.

- **Registration cannot be undone at runtime** — the tool is registered once in `apply` and leaves only when the fiber is disposed (a host restart or a re-mount); no store or route unregisters it.
- **The settings toggle does not reach it** — `~/.lucky/tools.json` is not read here, so an `enabled: false` entry for `edit_persona` changes nothing model-facing.
- **The session is not forwarded** — the projection passes `signal` only, so the body's `configurable.sessionId` lookup always falls back to lucky's default session (`main`). The tool edits the persona bound to that session, which is not necessarily the session the turn belongs to.
- **The result is unconstrained text** — `output.schema` is `{}` and `render` emits whatever the body returned as one text block.
- **A schema that fails to convert degrades to an open object** — the fallback is `{ type: 'object', properties: {} }`, so the model would see the tool with no parameters at all rather than not seeing it.
- **Both error branches are defensive** — an unbound session still resolves to the on-disk default persona, so "no persona attached" and "no on-disk file" are guards against a service-level fault rather than states a normal session reaches.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`name` must equal the package name (`@lucky/dsh-tool-persona`) or dsh never loads the plugin, and `inject = ['tools']` is what guarantees the registry exists when `apply` runs. The `z` imported here is schemastery and is used only for `Config`; the tool's own schema is zod and reaches dsh through `zod-to-json-schema`, so a zod shape that emitter cannot read would surface as the open-object fallback rather than as an error. The projection functions — `jsonSchemaOf`, `presentCallOf`, `toDefinition` — are deliberate copies of the ones in `@lucky/dsh-tool-mcp` and in the aggregate's Live2D child, because the three load through different module graphs; a change to the card shape has to land in all three. The session fallback is the one behavior worth deciding on rather than patching around: the tool body already reads `configurable.sessionId`, and the projection is the only thing not supplying it. The `run_code` guard is not decoration: that name is a reserved dsh transport and registering it would be a hard failure.

</details>
