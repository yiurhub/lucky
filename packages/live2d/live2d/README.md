---
description: "The Live2D tool contract and the default model seed for lucky's desktop pet, for maintainers tracing how a stage tool reaches the model or where ~/.lucky/live2d/lucky comes from."
kind: "package-reference"
---

# @lucky/live2d

English | [中文](README.zh.md)

## Summary

Use this package for the two things about the pet that both the host and the web app need: the Live2D tool contract — the declarations and bodies the dsh tool registry publishes and the web app executes — and a seed that unpacks the bundled Cubism model into `~/.lucky/live2d/lucky` on first boot. A tool body drives the stage when the web app has attached one and returns the host-side stub text when it has not, which is why this module carries no DOM and no PIXI and the host can register the tools without a stage in sight. The stage itself, its controller implementation, the motions, the click reactions and per-model appearance stay in the web app: this package ships no runtime and no service.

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

The tool contract is what the host publishes: `@lucky/dsh-tools` builds every `ctx.tools` row from the exported consts, and the pet window's `client-tool:<name>` dispatcher ([`apps/web/src/app.tsx`](../../../apps/web/src/app.tsx)) looks a forwarded call up in the same `LIVE2D_TOOLS` list and runs the same body against its stage. Both sides import by package name — a relative path into the desktop app tree is no longer part of the contract.

`initDefaultLive2DModel()` is the other half and is registered as the `live2d` boot phase in `setup()`, so it runs fire-and-forget after the HTTP listener binds.

### When to choose it

Choose it when a host must expose the stage tools to a model, when the web app must execute a call it received on the chat stream, when the on-disk model tree must be resolved, or when a first run needs a model seeded from the app's own assets. Do not choose it to render a model (`@lucky/live2d-stage` owns the stage and its implementation) or to store per-model appearance (`live2d-config.json` and `persona.json`'s `live2d_model` are elsewhere). A deployment that ships models another way — or none — simply does not call the seed.

### What @lucky/live2d gives you

- **`LIVE2D_TOOLS`.** Every stage tool in declaration order — `live2d_expression`, `live2d_expression_stack_control`, `live2d_set_param`, `play_motion` — as `ToolDecl` rows built by `defineTool` and wrapped in `ToolMeta` for the card hint (`displayKeys`).
- **The tool consts.** Each tool is also exported on its own, so a consumer can register or resolve one without walking the list. The declaration (name, description, argument schema) and the body live together in the const: there is no second place a tool is described.
- **`attachStage(stage | null)`.** The module-local handle the bodies drive. `@lucky/live2d-stage` calls it with its controller when one mounts and with `null` when it unmounts; while it is null every body skips its stage call and returns the stub text.
- **The stage type surface.** `StageController` — model load/unload, the lip-sync parameter, expressions and the expression stack, motion playback, parameter read/write/blip, part hit-testing, and the listings (motions, expressions, parts) the pickers render — and `RuntimeModel` (`Live2DModel<Cubism4InternalModel>`), the types the tools and the stage implementation are both written against.
- **The model resolver.** `resolveModel`, `listModels`, `readModelFile` and `modelResources` on `models.js` — the one resolver over the on-disk tree under `~/.lucky/live2d/`, which the `live2d.*` RPC methods and the `/media/live2d/files/*` route serve to both hosts.
- **Persona → model matching.** `personaModelId` and `personaHasLive2dModel` on `persona-model.js` — the pure rule both hosts share: a persona resolves against its `live2d_model`, else its own id, and matches an installed model at or under that directory (the same subtree `resolveModel` walks). `watchModelTree` and `invalidateModelList` on `models.js` let the backend announce `live2d:changed` when the model tree changes.
- **`initDefaultLive2DModel()`.** Unpacks the package's own `seed/model.zip` into `~/.lucky/live2d/lucky` when that directory is not already populated.

### Observable success and failures

A tool call with a stage attached drives it and returns `<argument>: executed client-side by the Live2D renderer`; with no stage attached the same body skips its stage call and returns the same text, so a host-only run is a no-op from the model's point of view rather than an error. `live2d_set_param` is the one body that inspects its input (`Number.isFinite` before writing); an unknown expression name, motion group or parameter id is the runtime's to ignore, not this package's to validate.

The seed is skipped when the destination exists and holds at least one entry, so a normal restart is a no-op and an existing model is never overwritten or updated. Otherwise the zip is unpacked with Windows' bundled `tar.exe` (`System32\tar.exe -xf`), with no shell and no Git Bash needed.

Failure is loud and lands on the boot state: a missing zip logs `default model zip not found` and throws `model zip not found`; a failed extraction throws tar's stderr (falling back to the error message); a missing `tar.exe` throws `tar.exe not found`. All of these are caught by the phase wrapper, which logs `boot phase failed — continuing` and marks the `live2d` phase failed — the boot itself is not failed by this phase, so a machine without a model still serves. The details go to the process log rather than the client.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the contract and the seed are shaped the way they are; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

One contract, two runtimes. The tool declaration has to be visible to the host (which publishes it into `ctx.tools` and has no stage) and the tool body has to be executable in the web app (which has the stage). Rather than duplicating the declaration, the two live in one const — and the body reaches the stage through a module-local handle rather than by importing the stage module, which is what keeps this file compilable in a tree with no DOM, no PIXI and no app aliases. In the host the handle stays null, so the body degrades to the stub text instead of failing.

The second decision is that the type surface lives apart from the implementation it describes. `stage-types.ts` declares `StageController` and `RuntimeModel`; its only import from `pixi-live2d-display` is a type import, which is erased at build time, which is why the dependency can be a devDependency of this package rather than a runtime one.

The seed is deliberately a boot step rather than a service. Its result is neither read back nor cached: `models.ts` re-derives the tree from disk on every call — so the filesystem stays the catalog and this package never grows a second, divergent view of what a model is.

### Source map

| File | Role |
|---|---|
| [`src/tools.ts`](src/tools.ts) | The tool consts, `LIVE2D_TOOLS`, the stage handle and `attachStage`, the stub text |
| [`src/stage-types.ts`](src/stage-types.ts) | `StageController` and `RuntimeModel` — the type surface the tools and the stage share |
| [`src/models.ts`](src/models.ts) | The model resolver over the on-disk tree under `~/.lucky/live2d/` |
| [`src/persona-model.ts`](src/persona-model.ts) | Browser-safe persona → installed model matching helpers (re-exported from `models.js` for Node callers) |
| [`src/index.ts`](src/index.ts) | The seed: destination check, zip location, `tar.exe` extraction |

### The tool contract

Each tool is `ToolMeta({ displayKeys })(defineTool(body, declaration))`: `defineTool` carries the body plus the identity (name, description, argument Zod schema), `ToolMeta` carries what the settings cards render. Every body calls the stage through the module-local handle with optional chaining and returns a one-line result, so a host-side or stage-less execution is a successful no-op rather than a thrown error. `LIVE2D_TOOLS` is the declaration-order list both sides iterate — the host to register, the web app to dispatch.

### The stage type surface

The interface is written as the stage's contract, not as its implementation: it names what a caller may do (load a model, drive the lip-sync parameter, register expression names, play a motion group, read/write/blip a parameter, hit-test a part, list what the model exposes) and deliberately excludes what the `pixi-live2d-display` runtime owns — eye blink, breath, mouse tracking and physics are not configurable surface here. `RuntimeModel` fixes the Cubism 4 variant so `internalModel.coreModel` and the motion manager are typed without cast chains.

### The seed

The zip path is `fileURLToPath(new URL('../seed/model.zip', import.meta.url))`, so the same expression resolves from `src/` and from the built `lib/`; the seed sits inside the package (`seed/model.zip`) rather than in an app static directory, and no module-relative walk or app-package lookup is involved. The archive is extracted with `execFileSync` against Windows' built-in `tar.exe` under `System32`, which reads zip without a shell or an external binary — no argument interpolation and no Git Bash dependency. The package publishes `seed/**` in its `files` list, so a deployed/installed backend carries the same seed and unpacks it on first boot.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Live2D domain](../README.md) — how this package sits beside the providers, TTS and usage domains.
- [`plugins/lucky-tools/src/live2d.ts`](../../../plugins/lucky-tools/src/live2d.ts) — the dsh plugin that projects `LIVE2D_TOOLS` into `ctx.tools`.
- [`packages/client/live2d-stage/src/stage.ts`](../../client/live2d-stage/src/stage.ts) — the `StageController` implementation and the `attachStage` call site.
- [`apps/web/src/app.tsx`](../../../apps/web/src/app.tsx) — the `client-tool:<name>` dispatcher that runs a forwarded call.
- [`api/rpc/media.ts`](../../api/server/src/rpc/media.ts) — the `live2d.*` RPC methods (`listModels`, `model`, `getPrompt`, `setPrompt`, `dispatch`), and [`api/routes/capability/live2d.ts`](../../api/server/src/routes/capability/live2d.ts) — `/media/live2d/files/*` model bytes (the on-disk model tree the console's dropdown binds to, through `models.js` above).
- [`boot/bootstrap/setup.ts`](../../boot/bootstrap/src/setup.ts) — the phase registration and the soft-failure wrapper every non-dsh phase runs under.
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) — the `live2d-config` schema the desktop drives.
- [`apps/desktop/scripts/prepare-package.ts`](../../../apps/desktop/scripts/prepare-package.ts) — the packager that stages `{package.json, dist}` for the server package, so nothing of this package's seed ships.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the four tools this package declares: `@lucky/dsh-tools` registers them into `ctx.tools` — a tool disabled in the console (stored on the tools row's own dsh profile settings) is simply not registered — so their names, descriptions and argument schemas reach the model in the tool catalog every turn, and a call runs its body in the web app with the returned stub line as the tool result.

#### KV Cache effect

Tool definitions are part of the request prefix: changing a tool's name, description or schema invalidates the cached prefix for every session, the same as any other catalog change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the contract and the seed do and do not do. They are current package constraints, not a task backlog.

- **A tool body is inert without an attached stage** — the module-local handle is per module instance, so a host that registers the tools but attaches no stage returns the stub text for every call; nothing here detects the difference.
- **The tool result says nothing about what happened** — the stub line is fixed text plus the argument, so a model cannot tell a stage-driven success from a stage-less no-op, and a runtime that silently ignored an unknown id looks identical to one that acted.
- **The stage type surface is type-only and dev-installed** — `pixi-live2d-display` is a devDependency whose type import is erased from the built lib, so the types resolve through the workspace's hoisted install rather than a consumer's own dependency.
- **Windows-only in practice** — the seed's extraction runs Windows' `tar.exe`; the whole backend makes the same Windows-first assumption.
- **"Non-empty directory" is the only presence check** — a partial or interrupted extraction counts as seeded and is never repaired, overwritten or updated.
- **The archive layout is trusted** — there is no validation that what was unpacked is a Cubism model; a wrong zip produces a directory the stage simply cannot load.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The contract is shared by a host with no stage and a web app with one: keep new work on the declaration/handle split, and never import the stage module from `tools.ts`, or the host build stops compiling.
- The seed ships in the package (`files` includes `seed/**`) and stays optional and soft-failing — a machine with an unusable archive still boots without a model.

</details>
