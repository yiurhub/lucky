---
description: "The windows' application layer: the backend API clients, the stores, the event bus, the TTS/voice engines and the cross-cutting helpers every Lucky window shares."
kind: "package-reference"
---

# @lucky/client-runtime

English | [中文](README.zh.md)

## Summary

`@lucky/client-runtime` is everything a Lucky window needs that is not a component. The API clients wrap the backend's provider-layer RPC surface — the Remote client (`remote/index.js`) lazily mounts dsh's Client Remote stack (`@deepseek-ai/dsh-client-connection`, `@deepseek-ai/dsh-typert-registry`, `@deepseek-ai/dsh-api-gateway`) on the window kernel's first host call and speaks the Typert method RPC (`POST /api/<namespace>/<method>`) directly to the provider server, while `apis/events.ts` keeps the `/ws` WebSocket for pushed frames — so the same call runs in a browser tab and in a desktop window; the stores hold the chat transcript, personas, UI preferences and health; the event bus carries the backend's pushed frames to whichever window cares; and the TTS queue, voice engine, hotkey parsing and error-text helpers sit alongside them. `plugins/host.ts` is the browser kernel every document boots: built-in window plugins and installed `lucky-agent` bundles activate on one cordis Context, and `plugins:changed` retracts and re-applies the installed fibers. A window imports the subpath it needs — `@lucky/client-runtime/stores/index.js` for state, `@lucky/client-runtime/apis/index.js` for the common routes — and never reaches into another window's files.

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
import { useStores, useChatActions } from '@lucky/client-runtime/stores/index.js';
import { streamChat } from '@lucky/client-runtime/apis/chat.js';
import { bus } from '@lucky/client-runtime/events/event-bus.js';
import { ttsQueue } from '@lucky/client-runtime/tts/queue.js';
import { parseHotkey } from '@lucky/client-runtime/core/hotkey.js';
```

Every specifier carries `.js`, and a directory import names its barrel file (`stores/index.js`, `apis/index.js`) — the package exposes files through an `exports` map, which has no implicit directory-index resolution.

### When to choose it

Reach for it whenever a window needs to talk to the backend, read shared state or react to a pushed event. What does not belong here is anything a single window owns: the Live2D stage controller, the bubble renderer and the chat transcript view live in `@lucky/live2d-stage` and `@lucky/chat`, because they exist in exactly one window and moving them in would make the package's surface a mirror of the app rather than a layer of it. The dividing line is reuse — if two windows need it, it lives here.

### What `@lucky/client-runtime` gives you

- **`apis/`** — one module per backend resource (`base`, `chat`, `config`, `dsh`, `events`, `gateway`, `input-trigger`, `live2d`, `local-live2d`, `mcp`, `permissions`, `personas`, `providers`, `registries`, `sessions`, `skills`, `tools`, `tts`, `usage`) over the Remote client (`remote/index.js`) for the provider-layer method RPC — `skills` carries the installed catalog, hub search/install, update check and update calls — with `events.ts` opening the `/ws` WebSocket and `base.ts` re-exporting the base URL and the session id from `stores/client-settings.ts`.
- **`remote/`** — the lazy dsh Client Remote mount: `setRemoteContext` hands the window kernel's cordis Context over, and `invoke` / `invokeOrNull` / `invokeEnvelope` address `namespace.method` endpoints through dsh's Typert gateway client.
- **`stores/`** — the React context (`StoresProvider`, `useStores`) plus the chat, personas, UI and health stores, their reducers and action hooks, and `init.ts` for the boot fetch.
- **`events/`** — `bus` (the in-process pub/sub), `dispatchServerEvent` (the backend frame → store/router fan-out) and `bubble-api` (the bubble facade the stream feeds).
- **`core/`** — `config` (the client's constants), `hotkey`, `types`, the health probe hook, the inspector-seal state vocabulary, and `api-client`, a deprecated re-export barrel kept for older call sites — new code imports `apis/*`.
- **`tts/`** — `queue` (synthesizes streamed sentences concurrently, schedules Web Audio buffers back-to-back, and drives bubble reveal plus lip sync from the audio clock) and `segment` (`@textlint/markdown-to-ast` markdown prose extraction and `sentence-splitter` sentence streaming).
- **`voice/`** — `audio-engine` (the AudioWorklet capture path and level meter) and `use-voice-dictation`.
- **`utils/`** — `animations` (the shared enter/exit helpers, reduced-motion aware), `tool-anime`, `markdown`, `error-text`, `error-codes`, `error-titles`.
- **`hooks/`** — `use-save-action` (the modal save-phase machine).
- **`i18n.js`** — flat per-namespace message dictionaries registered with `registerMessages(ns, { zh, en })` and translated through `bindMessages(ns)` (non-React) or `useT(ns)` (React): `{name}` interpolation, English fallback, dsh common dictionary fallback, reactive locale switching, and cross-window sync through the `dsh:locale` storage event and the locale-sync plugin's `locale` RPC bridge.
- **`logging.js`** — `log(scope)`, the one logger a window uses. It writes the line `@lucky/contracts/log.js` defines, so a scope reads the same in the browser console as in the backend's `~/.lucky/logs/process.log`.

### Lucky plugins

A **Lucky plugin** is a package installed in the active dsh profile
(`$DSH_HOME/profiles/web` or `$DSH_HOME/profiles/desktop`) that declares
`"lucky": { "client": { "platform": "web" } }` and an `exports["./client"]`
browser bundle. It is not a dsh plugin row: dsh plugin packages in the
workspace `plugins/` directory compose the dsh tree (`dsh.client` is their dsh
browser half). `plugins/host.ts` loads every Lucky plugin bundle into the
console, the pet window and every plugin-declared window before render:

```js
window.__ModuleLoader__.load({
  id: 'my-plugin',
  factory: (require) => ({
    apply(ctx) {
      ctx.effect(() => ctx.pages.register('hello', {
        label: 'Hello',
        icon: 'nav-about',
        render: () => React.createElement('div', null, 'Hello'),
      }, { order: 90 }))
    },
    inject: ['pages'],
  }),
})
```

The factory's `require` resolves only `react`, `react/jsx-runtime`,
`react-dom/client`, `@lucky/ui-primitives`, `@lucky/ui-components`,
`@lucky/client-runtime` and `@lucky/contracts/types.js`; bundle everything else. Registration services are
`pages`, `petActions`, `petSurfaces`, `windows` and `petTools`, all
effect-scoped. An OS window is declared in `lucky.windows` and opened from any
Lucky document with `window.lucky?.window.open(id)`.

### Observable success and failures

A backend failure surfaces as the route's own envelope: the API modules resolve `null` or a `BackendEnvelope` with `ok: false` rather than throwing, and `error-text.ts` turns either into display copy — the panels are written against that contract, so a missing error message means a call site read past the envelope. The store context throws if a component uses a hook outside `StoresProvider`, which is deliberate: it is a wiring bug, not a runtime state.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The layer is split by *lifetime*, not by feature. The API modules are stateless wrappers over the lazy Remote client (which installs dsh's Connection, Typert registry and API gateway once per window context and mounts `@lucky/agent-contract/remote.js`'s `createRemoteInfo()`). The stores are module-level singletons behind one React context, so two windows' components read the same chat state within a window's document. The event bus is a plain in-process emitter, deliberately not the backend's WebSocket — the socket lands in `apis/events.ts` and its frames are fanned out through `dispatchServerEvent`. Keeping those three apart is what lets a panel subscribe to a store, a route and a pushed frame without any of them knowing about the others.

### Source map

| Directory | Role |
|---|---|
| [`src/apis/`](src/apis) | The backend resource clients over the Remote client (`remote/index.js`) and `base.ts`, plus `index.ts` for the common set |
| [`src/remote/`](src/remote) | The lazy dsh Client Remote mount, context binding and `invoke` helpers |
| [`src/stores/`](src/stores) | The React context, the four stores with their reducers/actions, and `init.ts` |
| [`src/events/`](src/events) | `bus`, `dispatchServerEvent`, `bubble-api` |
| [`src/core/`](src/core) | `config`, `hotkey`, `types`, the health probe, the seal vocabulary, and the deprecated `api-client` barrel |
| [`src/tts/`](src/tts) | The streaming speech queue and speech text helpers |
| [`src/voice/`](src/voice) | The AudioWorklet capture engine and the dictation hook |
| [`src/utils/`](src/utils) | Animation helpers, tool-status animation, markdown, error copy |
| [`src/hooks/`](src/hooks) | The save-phase machine |
| [`src/i18n.ts`](src/i18n.ts) | Flat-dictionary locale runtime (`registerMessages`, `bindMessages`, `useT`, `setLocale`) |
| [`src/env.d.ts`](src/env.d.ts) | Pulls the `window.lucky` ambient declaration in, so the package typechecks standalone |

### The host bridge

Nothing here needs the shell to reach the backend: `apis/*` speaks the provider-layer method RPC through the Remote client's fetch against the page's own origin (with the `/ws` WebSocket for pushed frames), which is why the same window runs in a browser tab where no bridge exists. `host.ts` is the one module that knows a shell may be wrapping the document — it resolves `shell` (`globalThis.lucky ?? null`) once, and the UI reads it to decide what to offer. The type comes from `@lucky/contracts/env`, and a window-driving component (`WindowControls`, `useDragWindow`) calls across the context-isolation boundary through it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain this package belongs to.
- [contracts package](../contracts/README.md) — the `window.lucky` surface the bridge reads, and the envelope and domain types these clients speak.
- [ui-primitives package](../ui-primitives/README.md) — the render half; the two are the client's state and its view.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly. `apis/chat.ts` starts a turn via the `chat.send` RPC and folds its event-socket frames, and `stores/chat-store.ts` holds the transcript the pet window renders — but neither composes prompt text or registers a tool. The model sees this package only as the transport its frames arrive through.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **The stores are module-level singletons** — one instance per window document, not per component tree. Two `StoresProvider`s in one document share state, which is fine today and would surprise a future multi-tree window.
- **The API modules resolve failures instead of throwing** — a caller that forgets to check for `null` renders a skeleton forever rather than erroring. The contract is deliberate; the discipline is on the call site.
- **It is consumed by path, not built** — `exports` point at `src/`, so vite compiles these sources directly and there is no `lib/`. A consumer outside the web app's bundler cannot use it.
- **The barrel pulls a lot** — `src/index.ts` re-exports the API clients, the stores and the voice engine together; the subpaths exist so a caller that needs one does not pay for the rest.
- **No tests** — the layer is covered by the typecheck gate and by running the app; there is no unit suite for the reducers or the queue.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This was six directories under `apps/desktop/renderer` (`apis/`, `stores/`, `core/`, `utils/`, `runtime/`, `hooks/`, plus `tts/` and `voice/`) wired together with `@renderer/*` aliases and a set of "Legacy re-export shim" files that forwarded one path onto another — three of them chained two hops before reaching a real module. The extraction collapsed the shims, renamed `runtime/` to `events/` (the name said nothing; the contents are the bus and the frame fan-out), and moved `bubble-api` and `tool-anime` in from `chat/` because the runtime depended on both and the dependency pointed the wrong way. The boundary is now checkable: a module here that reaches for a component fails to resolve.

</details>
