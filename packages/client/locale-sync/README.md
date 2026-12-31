---
description: "Built-in browser plugin that synchronizes the shared UI locale preference between Lucky windows and the backend's locale RPC."
kind: "package-reference"
---

# @lucky/locale-sync

English | [中文](README.zh.md)

## Summary

`@lucky/locale-sync` keeps every Lucky window's interface language aligned with the engine's durable locale setting. On boot it reads the backend locale through the `locale` RPC namespace and adopts it into the shared client i18n store; when the user picks a locale, it writes the choice back with `locale.set`. A change made on another surface, such as dsh's own settings UI, arrives as a `locale.changed` event and is adopted without being echoed back. The first host call is deferred by one task so the locally persisted locale (`localStorage` key `dsh:locale`) paints before the lazy remote stack loads.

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

Nothing to configure: the web build composes it as a built-in plugin for every window (`"lucky": { "client": { "platform": "web", "windows": ["*"] } }`, export `./client` → `src/client.ts`). It loads in the main document and the tray entry; the dedicated `ask.html` and `approval.html` entries boot only the theme plugin and their own window plugin. The plugin binds the remote through `bindLocaleRemote` and `adoptRemoteLocale` from `@lucky/client-runtime/i18n.js`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.ts` exports `name` and `apply(ctx)`. The body runs inside a `ctx.effect` with a `setTimeout(..., 0)` that defers binding until after the window's first frame; the effect disposer cancels the timer and releases both the remote binding and the socket subscription.

Once started, `bindLocaleRemote` receives `{ read, write }`: `read()` calls `invokeOrNull('locale.get')` and accepts only a valid locale id (otherwise `null`), while `write(locale)` fires `invokeEnvelope('locale.set', { locale })` without awaiting the result. A `connectEvents` subscription with `sessionFilter: false` listens for `locale.changed` and passes a valid `payload.locale` to `adoptRemoteLocale`, which updates the local store without writing back. Same-origin windows stay in step through the `storage` event on the shared locale key.

| File | Role |
|---|---|
| [`src/client.ts`](src/client.ts) | Plugin entry: deferred remote binding, `locale.changed` adoption, and teardown |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client-runtime package](../runtime/README.md) — the i18n store, `bindLocaleRemote`, `adoptRemoteLocale`, and the remote RPC client.
- [theme-sync package](../theme-sync/README.md) — the parallel sync plugin for the light/dark/system preference.
- [api-server package](../../api/server/README.md) — the `locale.get` / `locale.set` RPC handlers and the `locale.changed` bus event.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no model context.

#### KV Cache effect

None; the plugin performs no model calls and alters no prompt content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the sync needs operational care. They are current constraints, not a task backlog.

- Reads and writes require the connected agent's locale setting service (`ctx.localeSync`); while the engine is not ready or does not expose it, `locale.get` returns `null` and `locale.set` fails, leaving only the locally persisted locale.
- Locale ids are validated against the BCP 47-style pattern `^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$`; invalid values are dropped without user-visible feedback.
- Writes are fire-and-forget envelopes, so a failed backend write is not reported to the window and the local pick stays applied until the next read or event.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
