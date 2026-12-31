---
description: "The console's 插件 page, contributed as a client plugin."
kind: "package-reference"
---

# @lucky/ui-settings-plugins

English | [中文](README.zh.md)

## Summary

The console's 插件 page, contributed as a client plugin.

## Understand the implementation

The page renders dsh’s own `PluginManagerPage` (imported from `@deepseek-ai/dsh-client-ui-plugin-manager` source) with dsh’s `PluginManagerController`, navigation store, CSS and zh/en dictionaries — lucky maintains no plugin UI of its own. `bridge.ts` is the provider-layer seam: it answers dsh’s `remote.pluginManager` / `pluginInventory` / `pluginRegistryProbe` calls from lucky’s RPC (`pluginManager.*`), plugs lucky’s locale and theme into dsh’s standard props, and lists lucky’s built-in plugins (`plugins.list` server rows merged with the web build’s client bundles) as read-only bundles (`official:false`, `availability:'installation'`, `readOnlyReason:'unaddressable'`, one component row each) in a contributed “内置插件” workspace section, so selecting a built-in opens dsh’s native package detail view with hero, description, version, read-only status line, component row and Overview document. Server built-ins come from the backend bundle listing with their live host-inventory rows and localized README documents; client built-ins the backend cannot see are appended by the bridge with an active synthetic client row and a metadata-generated markdown document when no README is available (so the detail never falls into dsh’s empty-detail/empty-components states). dsh’s configuration ledger stays empty (no dsh official bundles, items or presets appear), and dsh’s plugin-manager copy is overlaid through the `dsh.*` keys in `locales.ts` so the install dialog’s title, hints and “fill example” preset describe lucky plugins only (the read-only reason copy is overridden too); the backend independently refuses non-lucky specs. Lucky contributes one slot occupant: `plugins.add.actions` opens an npm `lucky-agent` search (`plugins.search`) whose chosen hit is handed to dsh’s install dialog (`installFrom`). The `dsh/*.js` files are runtime proxies to dsh’s source with local `.d.ts` types (dsh’s client sources are React-19 typed; lucky compiles against React 18). `plugins.changed` and the install/update progress events from the event socket drive dsh’s controller (`appendLog` / `installProgress` / `updateProgress`).
