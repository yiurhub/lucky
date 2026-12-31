---
description: "Built-in browser plugin that synchronizes the shared light/dark/system theme preference between Lucky windows and the backend's theme RPC."
kind: "package-reference"
---

# @lucky/theme-sync

English | [中文](README.zh.md)

## Summary

`@lucky/theme-sync` keeps every Lucky window's light/dark/system preference aligned with the engine's durable theme setting. On boot it reads the backend mode through the `theme` RPC namespace and adopts it into the theme runtime; when the user switches the theme, it writes the choice back with `theme.set`. A change made in dsh's agents window arrives as a `theme.changed` event and is adopted without being echoed back. The first host call is deferred by one task so the locally persisted mode (`localStorage` key `dsh:theme-mode`) paints before the lazy remote stack loads.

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

Nothing to configure: the web build composes it as a built-in plugin for every window (`"lucky": { "client": { "platform": "web", "windows": ["*"] } }`, export `./client` → `src/client.ts`). It loads in the main document and the tray entry; the dedicated `ask.html` and `approval.html` entries boot only the theme plugin and their own window plugin. The plugin binds the remote through `setThemeRemote` and `adoptRemoteMode` from `@lucky/ui-theme/theme.js`; the mode state, document attributes, and `ctx.theme` service live in `@lucky/ui-theme`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.ts` exports `name` and `apply(ctx)`. The body runs inside a `ctx.effect` with a `setTimeout(..., 0)` that defers binding until after the window's first frame; the effect disposer cancels the timer and releases both the remote binding and the socket subscription.

Once started, `setThemeRemote` receives `{ read, write }`: `read()` calls `invokeOrNull('theme.get')` and accepts only `light`, `dark`, or `system` (otherwise `null`), while `write(mode)` fires `invokeEnvelope('theme.set', { mode })` without awaiting the result. A `connectEvents` subscription with `sessionFilter: false` listens for `theme.changed` and passes a valid `payload.mode` to `adoptRemoteMode`, which updates the shared runtime without writing back. Clearing the remote with `setThemeRemote(null)` on teardown stops later local changes from writing to the backend.

| File | Role |
|---|---|
| [`src/client.ts`](src/client.ts) | Plugin entry: deferred remote binding, `theme.changed` adoption, and teardown |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-theme package](../ui-theme/README.md) — the theme runtime, `setThemeRemote` / `adoptRemoteMode`, and `ctx.theme`.
- [locale-sync package](../locale-sync/README.md) — the parallel sync plugin for the interface language preference.
- [api-server package](../../api/server/README.md) — the `theme.get` / `theme.set` RPC handlers and the `theme.changed` bus event.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no model context.

#### KV Cache effect

None; the plugin performs no model calls and alters no prompt content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the sync needs operational care. They are current constraints, not a task backlog.

- Reads and writes require the connected agent's theme setting service (`ctx.themeSync`); while the engine is not ready or does not expose it, `theme.get` returns `null` and `theme.set` fails, leaving only the locally persisted mode.
- Modes are limited to `light`, `dark`, and `system`; any other value from the backend or an event is ignored.
- Writes are fire-and-forget envelopes, so a failed backend write is not reported to the window and the local pick stays applied until the next read or event.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
