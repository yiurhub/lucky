---
description: "The tool contract shared by the backend, the desktop renderer and the dsh tool plugins, for tool authors declaring a tool once and for maintainers keeping the declaration and its rendering in step."
kind: "package-reference"
---

# @lucky/tools

English | [中文](README.zh.md)

## Summary

Use `@lucky/tools` to declare a tool once and have every tree read the same declaration. It gives you `defineTool` — a body plus identity over a zod schema, with the argument type inferred from that schema — and the `ToolMeta` render-hint side-table the clients' tool cards read. It contains no tool bodies, no registration, no execution and no dsh dependency: a dsh tool plugin projects a `LuckyTool` onto a dsh `ToolDefinition` and registers it into `ctx.tools`, the backend keeps its tool bodies in `*.tool.ts` modules, and the desktop declares the Live2D stage tools here because their bodies run in the pet renderer.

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

Import it by name wherever a tool is declared. Three trees do: the backend's `*.tool.ts` modules (`@lucky/mcp`, `@lucky/persona`), the Live2D stage tool declarations in `@lucky/live2d` — whose bodies run in the desktop renderer — and the `@lucky/dsh-tool-*` plugins that own the registration.

### When to choose it

Use it for anything a model calls as a tool, because the identity, the schema and the render hints belong in one declaration. Avoid it for helpers that are not model-facing: the package carries no runtime and adds nothing a plain object would not — a consumer that never registers a tool has no reason to depend on it.

### What tools gives you

- **One factory.** `defineTool(fn, opts)` takes the body and the identity (`name`, `description`, a zod `schema`) and returns a `LuckyTool<S>` whose `invoke(args, config?)` is that body; `args` is `z.infer<S>`, so the body reads typed fields without annotating them.
- **One call config.** `ToolRunConfig` is what a body receives for cancellation and binding: `signal` (dsh-side registration always passes `exec.signal`) and `configurable.sessionId` (present only when the caller has a session bound).
- **One render-hint table.** `ToolMeta` is both the interface and the decorator: `defineTool(fn, opts, ToolMeta({ … }))` or `ToolMeta({ … })(defineTool(…))` writes the entry into `toolMeta` under the tool's own name and returns the same tool object.

| `ToolMeta` field | Meaning |
|---|---|
| `displayKeys` | Keys from the tool arguments to extract as the card label, e.g. `["command"]` |
| `customLabel` | Extractor that wins over `displayKeys`, for labels that compose several fields; returning `""` falls back to `displayKeys` |
| `mutates` | The card renders the call as an `edit` |
| `readOnly` | The card renders the call as a `read` |

The consumers agree on how those hints become a card: `bash` is `execute`; otherwise `mutates` is `edit`, `readOnly` is `read`, and neither set is `other`. The label is `customLabel(args)` when it returns a non-empty string, else the non-empty `displayKeys` values joined with a space.

### Observable success and failures

A tool declared with `defineTool` carries its schema verbatim; the registering plugin converts it with `zod-to-json-schema` and falls back to an open `{ type: 'object', properties: {} }` when the conversion throws, so a declaration always registers even when its schema cannot be projected. `ToolMeta` applied to a tool returns that same object, so the decorator composes with `export const` and with the object being handed straight to a registration. Reading `toolMeta[name]` for a name nobody declared is `undefined`, which the plugins render as the bare tool name with no kind rather than as a failure.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how one declaration reaches three consumers; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

The split is by owner. The contract owns identity, the zod schema and the render hints; a host owns schema projection, registration and execution; a client owns the card. That is why the package has a single runtime dependency (`zod`) and no dsh dependency at all — the desktop renderer, which has no dsh and no host, imports the same module the plugins do. A tool's *body* therefore sits where it can run: the backend's module graph for server-side tools, the pet renderer for stage tools whose host-side body returns a stub.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The whole contract: `defineTool`, `LuckyTool`, `ToolRunConfig`, the `ToolMeta` interface and decorator, and the `toolMeta` side-table |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the contract is not enough:

- [agent package](../agent/README.md) — the agent-facing surface (dispatch, registry, wire) these tools are called from.
- [Core group map](../README.md) — what the core domain holds and what it deliberately leaves to dsh.
- [session package](../../session/session/README.md) — the session id a `ToolRunConfig` may carry and the transcript a call lands in.
- [Monorepo guide](../../../CLAUDE.md) — where the three consumer trees live and how a tool is projected onto `ctx.tools`.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through whatever a consumer registers. The model sees each declared tool's name, description and the JSON Schema a plugin derives from the zod `schema`; the `ToolMeta` fields are client-only and never reach the model. This package adds nothing to the prompt on its own.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the contract is a poor fit. They are current package constraints, not a task backlog.

- **The hint table is keyed by tool name and is process-global** — two tools declared with the same name share one entry, later writes win, and there is no unregister or scoped variant.
- **The decorator mutates nothing but the table** — it returns the tool it was handed, so a declaration is not annotated in place; a caller that ignores the return value still gets the entry, which makes a missed assignment silent.
- **The zod schema is projected, not parsed** — argument validation belongs to the consumer (dsh checks the generated parameter schema); a body that wants parsed input must parse it itself.
- **No registration and no execution** — the package cannot mount anything into a host, and it does not know what a session, a signal or a card is beyond the types it declares.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The contract is deliberately data-only so the renderer can import it without a host; that is why the side-table is a plain mutable record rather than a registry with a disposal protocol. The open question is whether the hint table should move onto the registration (making it per-scope and disposable) once a second consumer needs to override a hint at mount time.

</details>
