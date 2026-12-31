---
description: "Built-in browser plugin that hot-reloads served client artifacts by following the backend's plugin graph and rebuilt-bundle frames."
kind: "package-reference"
---

# @lucky/client-plugins-hmr

English | [中文](README.zh.md)

## Summary

`@lucky/client-plugins-hmr` keeps every open window in step with the browser artifacts the backend serves. It follows the backend's `plugins.changed` graph events and `plugins.rebuilt` frames (`{ id, rev }`) over the event socket and delegates reconciliation to the client plugin kernel. A rebuilt installed-plugin bundle swaps only that entry, while a rebuilt `@lucky/web` document reloads the page because the built-in plugins are compiled into that document.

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

Nothing to configure: the web build composes it as a built-in plugin for every window (`"lucky": { "client": { "platform": "web", "windows": ["*"] } }`, export `./client` → `src/client.ts`). The dedicated `ask.html` and `approval.html` entries boot only the theme plugin and their window plugin, so this plugin is absent there. The backend's client-artifact watch (`packages/api/server/src/web-build-watch.ts`) stat-polls each installed plugin bundle and the built document every 500 ms (hourly when `LUCKY_PACKAGED=1`) and emits `plugins.rebuilt` on the bus; the event socket forwards it to every window. Each socket (re)connect delivers `gateway.ready`, which triggers a full manifest reconciliation.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.ts` exports `name` and `apply(ctx)`. Inside a `ctx.effect`, it subscribes to the event socket through `connectEvents` with `sessionFilter: false` and maps three events onto kernel calls from `@lucky/client-runtime/plugins/host.js`: `gateway.ready` and `plugins.changed` call `syncInstalledPlugins()`, and `plugins.rebuilt` calls `reloadInstalledPlugin(id, rev)` or, for `id === SHELL_ARTIFACT_ID` (`@lucky/web`), `window.location.reload()`.

The kernel's sync path fetches `/client-plugins/manifest.json` (rows carry `id`, a revisioned `url`, and `rev`) and compares revisions: unchanged entries keep their running fiber, changed ones replace only their own entry, and removed ones dispose. The reload path loads the new revisioned bundle as a Blob module before tearing down the old fiber, so a failed download leaves the running entry active. Failures are recorded per entry in `installedPluginState` (`{ syncing, failures }`), and one failing plugin does not stop the others.

| File | Role |
|---|---|
| [`src/client.ts`](src/client.ts) | Plugin entry: event-socket subscription mapping graph and rebuilt frames onto kernel sync and reload calls |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client-runtime package](../runtime/README.md) — the plugin kernel, manifest reconciliation, and `installedPluginState`.
- [contracts package](../contracts/README.md) — `SHELL_ARTIFACT_ID` and the client-plugin manifest shapes.
- [plugin-manager package](../../plugin/manager/README.md) — profile plugin install, removal, and graph changes that emit `plugins.changed`.
- [api-server package](../../api/server/README.md) — the artifact watch that produces `plugins.rebuilt`.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no model context.

#### KV Cache effect

None; the plugin performs no model calls and alters no prompt content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the plugin needs operational care. They are current constraints, not a task backlog.

- Revisions are derived from filesystem metadata (mtime, ctime, size), so a content change that preserves all three is invisible to the watch.
- A rebuilt web document reloads the whole page; built-in plugins are compiled into that document and are not individual entries in the installed-plugin graph.
- Entry-level failures are recorded in `installedPluginState` rather than surfaced in the UI, so a broken bundle leaves the previous entry running silently.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
