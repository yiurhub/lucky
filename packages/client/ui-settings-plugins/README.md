---
description: "The console page for installing, updating, enabling, removing and inspecting lucky plugins through dsh's own plugin-manager UI."
kind: "package-reference"
---

# @lucky/ui-settings-plugins

English | [中文](README.zh.md)

## Summary

Manage lucky plugins from dsh's own plugin-manager interface, rendered from its source and wired to lucky's provider layer. Installed lucky plugins can be enabled, disabled, updated, removed, inspected, and installed from npm, Git or a local directory, and the page searches npm for packages tagged `lucky-agent`. Lucky's built-in plugins appear as read-only entries in the built-in section, and each opens dsh's native package detail view with the package's real README document. Only lucky plugins are listed or installable; dsh's own bundles and configuration items never appear.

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

The page is registered as the console's `plugins` page (`order: 70`, icon `nav-plugins`, bottom placement) and mounts only in the console window. On open it reads `plugins.list` for installed lucky plugins and built-ins, merges in the client bundles the web build composed, and feeds both into dsh's `PluginManagerController` through the bridge. Live updates arrive over the event socket: `plugins.changed` and `plugin-manager.changed` reload the controller and reset cached details, `plugin-manager.install-chunk` appends install log output, and the install and update progress events drive dsh's progress states. Reconnecting or reactivating the page refreshes the list.

Lucky contributes one slot occupant, `plugins.add.actions`: a "Search plugins" entry opens an npm search for packages tagged `lucky-agent` (`plugins.search`). Choosing a hit hands it to dsh's install dialog (`installFrom`), and the rest of the flow — inspect, install, build-script approval, progress and logs — stays dsh's. The backend independently refuses non-lucky specs, so a package without a lucky manifest field or the `lucky-agent` keyword is never installed.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`client.tsx` registers the page and lazily imports `plugins-panel.tsx`. The panel creates one bridge (`createPluginsBridge`) for the page lifetime and disposes it on unmount; `bridge.ts` answers dsh's `remote.pluginManager`, `pluginInventory` and `pluginRegistryProbe` calls from lucky's RPC (`pluginManager.*`, `pluginInventory.list`, `pluginRegistryProbe.fastest`). Its `listBundles` and `listPlugins` answers append client-only built-ins as read-only bundles (`official: false`, `availability: 'installation'`, `readOnlyReason: 'unaddressable'`, one component row each) and active plugin rows (`lucky-client:<id>`) when the backend does not include them. The built-in list becomes dsh's contributed workspace section (`builtinSectionSnapshot`, section id `builtin`, order 0) so selecting an entry opens dsh's package detail view.

The bridge keeps dsh's configuration ledger empty, so dsh's official bundles, items and presets never appear, and layers lucky's `dsh.*` override keys onto dsh's zh/en dictionaries so install-dialog copy, safety warnings and read-only reasons describe lucky plugins only; lucky's locale and theme are exposed through dsh's standard observables. Built-in detail documents are each package's real README: server built-ins are read by the backend's `readBuiltinReadme` (BOM and YAML front matter stripped, 64 KB cap), while browser-only client built-ins are loaded by the bridge from build-emitted `client-plugin-details/<slug>.json` assets (`@lucky/ui-tools` → `lucky-ui-tools`) that the web build generates from each package's `README.md` and `README.zh.md`. A built-in with no readable README returns `{ status: 'none' }`; no fallback document is synthesized. The `src/dsh/*.js` files are runtime proxies to dsh's client plugin-manager source with local `.d.ts` types, because dsh's client sources are typed against React 19 while lucky compiles against React 18.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Console page registration (`plugins`, order 70) |
| [`src/plugins-panel.tsx`](src/plugins-panel.tsx) | Panel wiring: built-in merge, event socket, refresh, search slot |
| [`src/bridge.ts`](src/bridge.ts) | dsh remote bridge, built-in bundles and rows, README detail assets, locale and theme observables |
| [`src/lucky-search.tsx`](src/lucky-search.tsx) | npm `lucky-agent` search dialog and add-plugin menu entry |
| [`src/locales.ts`](src/locales.ts) | `plugins` namespace messages plus `dsh.*` overrides of dsh copy |
| [`src/dsh/`](src/dsh) | Runtime proxies to dsh's plugin-manager client source and local types |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page mounts through.
- [@lucky/plugin-manager](../../plugin/manager/README.md) — profile plugin listing, npm search and `readBuiltinReadme` on the backend.
- [@lucky/plugin-host](../../plugin/host/README.md) — provides the lucky host service and the built-in server plugin rows.
- [@lucky/client-runtime](../runtime/README.md) — the client plugin kernel that composes the web build's client bundles.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly: installing, enabling or removing a plugin changes which tools, skills and prompt sections the agent runtime loads; the page itself contributes no model context.

#### KV Cache effect

None — the page only manages plugins; installed plugins' own prompt and tool changes govern any prefix invalidation.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Built-in plugins are read-only: they cannot be disabled or uninstalled, and their version follows the Lucky release that ships them.
- Browser-only built-in detail documents depend on the build-emitted `client-plugin-details/<slug>.json` asset; if the asset is missing the detail view shows no document rather than a synthesized one.
- The add-plugin dialog only accepts lucky plugins; packages without a lucky manifest field or the `lucky-agent` keyword are refused by the backend before installation.
- Installation, version listing and updates require the package registry configured for the backend; registry failures surface through dsh's own error state.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
