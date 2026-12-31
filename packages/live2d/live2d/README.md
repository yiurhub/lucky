---
description: "The Live2D tool contract and the on-disk model resolver for lucky's desktop pet, for maintainers tracing how a stage tool reaches the model or where ~/.lucky/live2d models come from."
kind: "package-reference"
---

# @lucky/live2d

English | [中文](README.zh.md)

## Summary

Use this package for the two things about the pet that both the host and the web app need: the Live2D tool contract — the declarations and bodies the dsh tool registry publishes and the web app executes — and the resolver over the model tree under `~/.lucky/live2d/`. A tool body drives the stage when the web app has attached one and returns the host-side stub text when it has not, which is why this module carries no DOM and no PIXI and the host can register the tools without a stage in sight. Models are user-installed under `~/.lucky/live2d/`: this package ships no model and never unpacks or installs one. The stage itself, its controller implementation, the motions, the click reactions and per-model appearance stay in the web app: this package ships no runtime and no service.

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

The tool contract is what the host publishes: `@lucky/dsh-tools` builds every `ctx.tools` row from the exported consts, and the pet window's `client-tool:<name>` dispatcher ([`apps/web/src/app.tsx`](../../../apps/web/src/app.tsx)) looks a forwarded call up in the same `LIVE2D_TOOLS` list and runs the same body against its stage. Both sides import by package name — a relative path into the desktop app tree is no longer part of the contract. The package entry (`@lucky/live2d`) re-exports the tools and the persona → installed-model matching rule; the Node-only model resolver is imported as `@lucky/live2d/models.js`.

### When to choose it

Choose it when a host must expose the stage tools to a model, when the web app must execute a call it received on the chat stream, when the backend must resolve the model tree on disk, or when a persona must be matched to an installed model. Do not choose it to render a model (`@lucky/live2d-stage` owns the stage and its implementation) or to store per-model appearance (`live2d-config.json` and `persona.json`'s `live2d_model` are elsewhere). A deployment without a model tree stays valid: an absent `~/.lucky/live2d/` simply lists no models.

### What @lucky/live2d gives you

- **`LIVE2D_TOOLS`.** Every stage tool in declaration order — `live2d_expression`, `live2d_expression_stack_control`, `live2d_set_param`, `play_motion` — as `ToolDecl` rows built by `defineTool` and wrapped in `ToolMeta` for the card hint (`displayKeys`).
- **The tool consts.** Each tool is also exported on its own, so a consumer can register or resolve one without walking the list. The declaration (name, description, argument schema) and the body live together in the const: there is no second place a tool is described.
- **`attachStage(stage | null)`.** The module-local handle the bodies drive. `@lucky/live2d-stage` calls it with its controller when one mounts and with `null` when it unmounts; while it is null every body skips its stage call and returns the stub text.
- **The stage type surface.** `StageController` — model load/unload, the lip-sync parameter, expressions and the expression stack, motion playback, parameter read/write/blip, part hit-testing, and the listings (motions, expressions, parts) the pickers render — and `RuntimeModel` (`Live2DModel<Cubism4InternalModel>`), the types the tools and the stage implementation are both written against.
- **The model resolver.** `resolveModel`, `listModels`, `readModelFile` and `modelResources` on `models.js` — the one resolver over the on-disk tree under `~/.lucky/live2d/`, which the `live2d.*` RPC methods and the `/media/live2d/files/*` route serve to both hosts.
- **Persona → model matching.** `personaModelId` and `personaHasLive2dModel` on `persona-model.js` — the pure rule both hosts share: a persona resolves against its `live2d_model`, else its own id, and matches an installed model at or under that directory (the same subtree `resolveModel` walks). `watchModelTree` and `invalidateModelList` on `models.js` let the backend announce `live2d:changed` when the model tree changes.

### Observable success and failures

A tool call with a stage attached drives it and returns `<argument>: executed client-side by the Live2D renderer`; with no stage attached the same body skips its stage call and returns the same text, so a host-only run is a no-op from the model's point of view rather than an error. `live2d_set_param` is the one body that inspects its input (`Number.isFinite` before writing); an unknown expression name, motion group or parameter id is the runtime's to ignore, not this package's to validate.

The on-disk model tree is the only catalog. `listModels` returns an empty list when `~/.lucky/live2d/` is absent, `resolveModel` returns null for an unknown id or any path that escapes the root, and `readModelFile` refuses entries outside the model directory. A model becomes visible as soon as a directory holding a `*.model3.json` manifest lands under the root, and disappears once it is removed and the cached listing is invalidated.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the contract and the model resolver are shaped the way they are; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

One contract, two runtimes. The tool declaration has to be visible to the host (which publishes it into `ctx.tools` and has no stage) and the tool body has to be executable in the web app (which has the stage). Rather than duplicating the declaration, the two live in one const — and the body reaches the stage through a module-local handle rather than by importing the stage module, which is what keeps this file compilable in a tree with no DOM, no PIXI and no app aliases. In the host the handle stays null, so the body degrades to the stub text instead of failing.

The second decision is that the type surface lives apart from the implementation it describes. `stage-types.ts` declares `StageController` and `RuntimeModel`; its only import from `pixi-live2d-display` is a type import, which is erased at build time, which is why the dependency can be a devDependency of this package rather than a runtime one.

Model resolution is filesystem-first: `models.ts` walks `~/.lucky/live2d/` on demand and keys its caches on directory mtimes, so the filesystem stays the catalog and this package never grows a second, divergent view of what a model is. No model ships with the package.

### Source map

| File | Role |
|---|---|
| [`src/tools.ts`](src/tools.ts) | The tool consts, `LIVE2D_TOOLS`, the stage handle and `attachStage`, the stub text |
| [`src/stage-types.ts`](src/stage-types.ts) | `StageController` and `RuntimeModel` — the type surface the tools and the stage share |
| [`src/models.ts`](src/models.ts) | The model resolver over the on-disk tree under `~/.lucky/live2d/` |
| [`src/persona-model.ts`](src/persona-model.ts) | Browser-safe persona → installed model matching helpers (re-exported from `models.js` for Node callers) |
| [`src/index.ts`](src/index.ts) | Browser-safe barrel: the tool contract and the persona → model matching rule |

### The tool contract

Each tool is `ToolMeta({ displayKeys })(defineTool(body, declaration))`: `defineTool` carries the body plus the identity (name, description, argument Zod schema), `ToolMeta` carries what the settings cards render. Every body calls the stage through the module-local handle with optional chaining and returns a one-line result, so a host-side or stage-less execution is a successful no-op rather than a thrown error. `LIVE2D_TOOLS` is the declaration-order list both sides iterate — the host to register, the web app to dispatch.

### The stage type surface

The interface is written as the stage's contract, not as its implementation: it names what a caller may do (load a model, draw synchronously for a canvas snapshot, drive the lip-sync parameter, register expression names or exact name/file definitions, play a motion group, read/write/blip a parameter, hit-test a part, list what the model exposes) and deliberately excludes what the `pixi-live2d-display` runtime owns — eye blink, breath, mouse tracking and physics are not configurable surface here. `RuntimeModel` fixes the Cubism 4 variant so `internalModel.coreModel` and the motion manager are typed without cast chains.

### The model resolver

A model is a directory under `~/.lucky/live2d/` holding a `*.model3.json` manifest; `resolveModel` walks depth-first from the directory a persona names, rejects ids that resolve outside the root, and memoizes the manifest per directory mtime. `listModels` walks the root into relative forward-slash ids and caches the list by the root's mtime, while `modelResources` reads the manifest's `FileReferences` (falling back to loose `.exp3.json` / `.motion3.json` files) and `watchModelTree` watches the tree for changes, creating an empty root when absent so a model landing later is observed.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Live2D domain](../README.md) — how this package sits beside the providers, TTS and usage domains.
- [`plugins/lucky-tools/src/live2d.ts`](../../../plugins/lucky-tools/src/live2d.ts) — the dsh plugin that projects `LIVE2D_TOOLS` into `ctx.tools`.
- [`packages/client/live2d-stage/src/stage.ts`](../../client/live2d-stage/src/stage.ts) — the `StageController` implementation and the `attachStage` call site.
- [`apps/web/src/app.tsx`](../../../apps/web/src/app.tsx) — the `client-tool:<name>` dispatcher that runs a forwarded call.
- [`api/rpc/media.ts`](../../api/server/src/rpc/media.ts) — the `live2d.*` RPC methods (`listModels`, `model`, `getPrompt`, `setPrompt`, `dispatch`), and [`api/routes/capability/live2d.ts`](../../api/server/src/routes/capability/live2d.ts) — `/media/live2d/files/*` model bytes (the on-disk model tree the console's dropdown binds to, through `models.js` above).
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) — the `live2d-config` schema the desktop drives.
- [`packages/client/live2d-stage/`](../../client/live2d-stage/README.md) — the client package that owns the stage, the runtime and the playback.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the four tools this package declares: `@lucky/dsh-tools` registers them into `ctx.tools` — a tool disabled in the console (stored on the tools row's own dsh profile settings) is simply not registered — so their names, descriptions and argument schemas reach the model in the tool catalog every turn, and a call runs its body in the web app with the returned stub line as the tool result.

#### KV Cache effect

Tool definitions are part of the request prefix: changing a tool's name, description or schema invalidates the cached prefix for every session, the same as any other catalog change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the contract and the model resolver do and do not do. They are current package constraints, not a task backlog.

- **A tool body is inert without an attached stage** — the module-local handle is per module instance, so a host that registers the tools but attaches no stage returns the stub text for every call; nothing here detects the difference.
- **The tool result says nothing about what happened** — the stub line is fixed text plus the argument, so a model cannot tell a stage-driven success from a stage-less no-op, and a runtime that silently ignored an unknown id looks identical to one that acted.
- **The stage type surface is type-only and dev-installed** — `pixi-live2d-display` is a devDependency whose type import is erased from the built lib, so the types resolve through the workspace's hoisted install rather than a consumer's own dependency.
- **No bundled model** — models are user-installed under `~/.lucky/live2d/`; an absent tree lists no models and the stage surfaces its model-not-found error until one is installed.
- **The tree is the catalog** — any directory holding a `*.model3.json` manifest is reported as a model; malformed manifests surface when the stage loads them rather than being validated here.
- **Cache invalidation is external on nested edits** — adding or removing a manifest inside an existing model directory leaves the root mtime untouched, so `listModels` relies on `invalidateModelList` (called by the model watcher) to see the change.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The contract is shared by a host with no stage and a web app with one: keep new work on the declaration/handle split, and never import the stage module from `tools.ts`, or the host build stops compiling.
- The package entry stays browser-safe (it re-exports `tools.ts` and `persona-model.ts`); Node-only modules such as `models.ts` stay behind their own subpath so client bundles never pull in `node:fs`.
- Models are user-installed only: do not add a bundled seed or default model installation path back into this package.

</details>
