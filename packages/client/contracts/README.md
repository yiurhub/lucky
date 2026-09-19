---
description: "The desktop client's one contract surface: the window metrics, IPC envelope shapes, config schemas and dsh host-state channels the Electron main process, its sandboxed preload and the browser renderer all agree on."
kind: "package-reference"
---

# @lucky/contracts

English | [中文](README.zh.md)

## Summary

`@lucky/contracts` holds the values `apps/desktop`'s three runtime contexts must share. The main process is bundled for node, the renderer for the browser, and the preload runs sandboxed in between — three module graphs that cannot see each other's sources, so any constant, schema or type they must agree on is declared once here and imported by name. The package is pure data and derivation: window metric bounds, the `BackendEnvelope` the renderer unwraps, the Zod schemas both ends of the ask/approval IPC validate against, and the two IPC channel names the dsh-host bridge uses. It registers nothing, holds no state, and performs no I/O.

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

```ts
import { WINDOW_LIMITS, WINDOW_DEFAULTS } from '@lucky/contracts/app-config.js';
import { AskRequestSchema, ASK_DEFAULTS, askConfigToCssVars } from '@lucky/contracts/ask-config.js';
import { DSH_HOST_STATE_CHANNEL } from '@lucky/contracts/dsh-host.js';
import type { BackendEnvelope, MessageCursorPage } from '@lucky/contracts/types.js';

const ask = AskRequestSchema.parse(payload);          // both IPC ends validate with the same schema
document.body.style.cssText = askConfigToCssVars(ask.config);   // renderer derives its own styles
ipcRenderer.on(DSH_HOST_STATE_CHANNEL, (_e, state: DshHostState) => { /* … */ });
```

Every specifier carries the `.js` extension and resolves through the package `exports` map — subpath in, source for types, built `lib/` for runtime.

### When to choose it

Reach for it when a shape must cross the main/preload/renderer boundary. Do not put a shape here that only one context uses, and do not put behaviour here: this package derives values (a scaled window geometry, a CSS-variable map) but never touches a window, an IPC channel or the filesystem. Domain shapes that already have an owner — `Live2DConfig`, `McpServerSpec` and `Persona` from `@lucky/settings`, `SessionMessage` and `MessagePage` from `@lucky/session`, the registry shapes from `@lucky/registry` — are re-exported rather than restated, so the owner stays the single definition.

### What `@lucky/contracts` gives you

- **`app-config.ts`** — `WINDOW_LIMITS`, `WINDOW_DEFAULTS`, the model-file globs the main process scans for, `TTS_DEFAULTS`, `VOICE_INPUT_DEFAULTS` and `CHAT_INPUT_DEFAULTS`.
- **`voices.ts`** — the speech input model catalogue: `VOICE_MODELS`, `resolveVoiceModel(id)` with its default fallback, and `hfMirrorUrl(url, host)` for routing a Hugging Face URL through the configured mirror.
- **`ask-config.ts`** — the ask window's whole contract: the Zod request/reply schemas, geometry and anchor policy, the copy and style-token shapes, `ASK_DEFAULTS`, `mergeAskConfig(base, override)` and `askConfigToCssVars(c)` so the window's colours come from data rather than a stylesheet.
- **`approval-config.ts`** — the approval window's Zod request/reply schemas, its option and destination unions, and `APPROVAL_DEFAULTS`.
- **`dsh-host.ts`** — the two IPC channel names the dsh bridge uses (`DSH_HOST_STATE_CHANNEL`, `AGENTS_TITLEBAR_CHANNEL`) and the `DshHostState` the main process pushes.
- **`types.ts`** — the structural vocabulary: expression and click-action registries, `BackendEnvelope<T>`, `MessageCursorPage`, the persona/session/registry re-exports, and `ManageableSource`.

### Observable success and failures

The Zod schemas are the enforcement point: a malformed ask or approval payload is rejected at the IPC boundary by whichever side parses it, so a shape change that only one end applies fails loudly instead of rendering an empty window. `resolveVoiceModel` never returns undefined — an unknown or missing id falls back to the catalogue default. The package has no runtime side effects, so importing a subpath loads only that module.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The package owns no state and does no I/O, so every module is either a constant table, a Zod schema, or a pure derivation over one. The decision it does encode is *ownership*: shapes that already have a domain package are re-exported by import, not copied, so `Live2DConfig` has exactly one definition and this package cannot drift from it. What it declares itself is only what has no other owner — the IPC envelopes, the window metrics and the ask/approval window vocabulary.

### Source map

| File | Role |
|---|---|
| [`src/types.ts`](src/types.ts) | The structural vocabulary plus the settings/session/registry re-exports |
| [`src/app-config.ts`](src/app-config.ts) | Window metric limits and defaults, model globs, the TTS/voice/chat input defaults |
| [`src/voices.ts`](src/voices.ts) | The voice-model catalogue, `resolveVoiceModel`, `hfMirrorUrl` |
| [`src/ask-config.ts`](src/ask-config.ts) | Ask schemas, geometry/anchor/copy/style types, `ASK_DEFAULTS`, `mergeAskConfig`, `askConfigToCssVars` |
| [`src/approval-config.ts`](src/approval-config.ts) | Approval schemas, option/destination unions, `APPROVAL_DEFAULTS` |
| [`src/dsh-host.ts`](src/dsh-host.ts) | The dsh-host IPC channel names and `DshHostState` |

### Build shape

The package follows the monorepo's one convention: `exports` maps every subpath to `src/*.ts` for types and `lib/*.js` for runtime, and `pnpm build:plugins` emits the `lib/` side. Consumers are three different bundlers — vite for the renderer, tsdown for the main process, and the preload's own CJS pass — and none of them resolves the package's source, so the emitted `lib/` is what actually runs.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain this package is the whole of, and the `tsdown.client.ts` preset beside it.
- [settings/ family](../../settings/README.md) — owner of `Live2DConfig`, `McpServerSpec` and the persona schema these re-export.
- [session/ package](../../session/session/README.md) — owner of `SessionMessage` and the paging shape `MessageCursorPage` specialises.

-----

<a id="model-experience"></a>
## Model Experience

None directly — this package composes no prompt text and registers no tool. It reaches the model only through the persona and session types it re-exports, which other packages assemble into prompts.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **It is a bundle, not one seam** — the modules have unrelated consumers and no shared contract; importing the barrel pulls the Zod schemas and the voice catalogue together. A consumer that needs one constant should use the subpath.
- **Three of its modules are window vocabulary, not app vocabulary** — `ask-config`, `approval-config` and the ask/approval halves of `app-config` describe two MPA windows. A future window that needs neither still ships them.
- **The re-export surface can hide drift** — `types.ts` re-exports from three packages, so a breaking change there surfaces here as a type error in the desktop rather than at the source.
- **Nothing here is validated at build time** — a constant that a consumer stops using leaves no trace; only the typecheck gate notices a shape that no longer exists.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

These 1,042 lines were `apps/desktop/src/shared/*` until the desktop was cut into dsh's shape. The renderer used to reach them through the `@shared` alias, which meant the browser bundle compiled the main process's source files — and once the shell moved to an ESM package with a CJS preload, that alias produced `ERR_REQUIRE_ESM` at runtime while every typecheck stayed green. The move to a package with an explicit `exports` map is what makes the preload's module format a build-time property instead of a coincidence.

</details>
