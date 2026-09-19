---
description: "The desktop renderer's application layer: the backend API clients, the stores, the event bus, the TTS/voice engines and the cross-cutting helpers every Lucky window shares."
kind: "package-reference"
---

# @lucky/client-runtime

English | [中文](README.zh.md)

## Summary

`@lucky/client-runtime` is everything a Lucky window needs that is not a component. The API clients wrap the backend's HTTP surface (through the preload bridge, so every call goes main → backend rather than renderer → backend); the stores hold the chat transcript, personas, UI preferences and health; the event bus carries the backend's pushed frames to whichever window cares; and the TTS queue, voice engine, hotkey parsing and error-text helpers sit alongside them. A window imports the subpath it needs — `@lucky/client-runtime/stores.js` for state, `@lucky/client-runtime/apis.js` for a route — and never reaches into another window's files.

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
import { useStores, useChatActions } from '@lucky/client-runtime/stores.js';
import { streamChat, cancelActive } from '@lucky/client-runtime/apis/chat.js';
import { bus } from '@lucky/client-runtime/events/event-bus.js';
import { ttsQueue } from '@lucky/client-runtime/tts/queue.js';
import { parseHotkey } from '@lucky/client-runtime/core/hotkey.js';
```

Every specifier carries `.js`, and a directory import names its barrel (`stores.js`, `apis.js`) — the package exposes files through an `exports` map, which has no implicit directory-index resolution.

### When to choose it

Reach for it whenever a window needs to talk to the backend, read shared state or react to a pushed event. What does not belong here is anything a single window owns: the Live2D stage controller, the bubble renderer and the chat transcript view stay in `apps/desktop/renderer`, because they exist in exactly one window and moving them would make the package's surface a mirror of the app rather than a layer of it. The dividing line is reuse — if two windows need it, it lives here.

### What `@lucky/client-runtime` gives you

- **`apis/`** — one module per backend resource (`chat`, `sessions`, `agents`, `config`, `gateway`, `health`, `live2d`, `permissions`, `tts`, `dsh`, `events`, `input-trigger`) over `base.ts`, which resolves the API base URL and the session id.
- **`stores/`** — the React context (`StoresProvider`, `useStores`) plus the chat, personas, UI and health stores, their reducers and action hooks, and `init.ts` for the boot fetch.
- **`events/`** — `bus` (the in-process pub/sub), `dispatchServerEvent` (the backend frame → store/router fan-out) and `bubble-api` (the bubble-IPC writer the stream feeds).
- **`core/`** — `api-client` (the shared fetch wrapper, TTS streaming and the settings cache), `config` (the renderer's constants), `hotkey`, `types`, `code-highlighter`, the health probe hook, and the inspector-seal state vocabulary.
- **`tts/`** — `preset` and `queue`: the speech queue that plays a streamed reply segment by segment.
- **`voice/`** — `audio-engine` (the AudioWorklet capture path and level meter) and `use-voice-dictation`.
- **`utils/`** — `animations` (the shared enter/exit helpers, reduced-motion aware), `tool-anime`, `markdown`, `common`, `error-text`, `error-codes`, `error-titles`.
- **`hooks/`** — `use-save-action` (the modal save-phase machine) and the upload-state hook.

### Observable success and failures

A backend failure surfaces as the route's own envelope: the API modules resolve `null` or a `BackendEnvelope` with `ok: false` rather than throwing, and `error-text.ts` turns either into display copy — the panels are written against that contract, so a missing error message means a call site read past the envelope. The store context throws if a component uses a hook outside `StoresProvider`, which is deliberate: it is a wiring bug, not a runtime state.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The layer is split by *lifetime*, not by feature. The API modules are stateless wrappers. The stores are module-level singletons behind one React context, so two windows' components read the same chat state within a window's document. The event bus is a plain in-process emitter, deliberately not the backend's WebSocket — the socket lands in `apis/events.ts` and its frames are fanned out through `dispatchServerEvent`. Keeping those three apart is what lets a panel subscribe to a store, a route and a pushed frame without any of them knowing about the others.

### Source map

| Directory | Role |
|---|---|
| [`src/apis/`](src/apis) | The backend resource clients over `base.ts`, plus `index.ts` for the common set |
| [`src/stores/`](src/stores) | The React context, the four stores with their reducers/actions, and `init.ts` |
| [`src/events/`](src/events) | `bus`, `dispatchServerEvent`, `bubble-api` |
| [`src/core/`](src/core) | `api-client`, `config`, `hotkey`, `types`, `code-highlighter`, the health probe, the seal vocabulary |
| [`src/tts/`](src/tts) | The speech preset resolver and the playback queue |
| [`src/voice/`](src/voice) | The AudioWorklet capture engine and the dictation hook |
| [`src/utils/`](src/utils) | Animation helpers, tool-status animation, markdown, error copy |
| [`src/hooks/`](src/hooks) | The save-phase machine and the upload-state hook |
| [`src/env.d.ts`](src/env.d.ts) | Pulls the `window.lucky` ambient declaration in, so the package typechecks standalone |

### The preload boundary

Nothing here calls `fetch` against the backend directly for privileged work: the API modules go through `window.lucky.*`, which the preload exposes and the main process executes. That is why the ambient declaration matters — a component that reaches for `window.lucky.settings.get()` is calling across the context-isolation boundary, and the type comes from `@lucky/contracts/env`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain this package belongs to.
- [contracts package](../contracts/README.md) — the `window.lucky` surface every API module calls.
- [ui-primitives package](../ui-primitives/README.md) — the render half; the two are the client's state and its view.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly. `apis/chat.ts` is what sends a prompt and reads the reply stream, and `stores/chat-store.ts` holds the transcript the pet window renders — but neither composes prompt text or registers a tool. The model sees this package only as the transport its frames arrive through.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **The stores are module-level singletons** — one instance per window document, not per component tree. Two `StoresProvider`s in one document share state, which is fine today and would surprise a future multi-tree window.
- **The API modules resolve failures instead of throwing** — a caller that forgets to check for `null` renders a skeleton forever rather than erroring. The contract is deliberate; the discipline is on the call site.
- **It is consumed by path, not built** — `exports` point at `src/`, so vite compiles these sources directly and there is no `lib/`. A consumer outside the renderer's bundler cannot use it.
- **The barrel pulls a lot** — `src/index.ts` re-exports the API clients, the stores, the TTS preset and the voice engine together; the subpaths exist so a caller that needs one does not pay for the rest.
- **No tests** — the layer is covered by the typecheck gate and by running the app; there is no unit suite for the reducers or the queue.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This was six directories under `apps/desktop/renderer` (`apis/`, `stores/`, `core/`, `utils/`, `runtime/`, `hooks/`, plus `tts/` and `voice/`) wired together with `@renderer/*` aliases and a set of "Legacy re-export shim" files that forwarded one path onto another — three of them chained two hops before reaching a real module. The extraction collapsed the shims, renamed `runtime/` to `events/` (the name said nothing; the contents are the bus and the frame fan-out), and moved `bubble-api` and `tool-anime` in from `chat/` because the runtime depended on both and the dependency pointed the wrong way. The boundary is now checkable: a module here that reaches for a component fails to resolve.

</details>
