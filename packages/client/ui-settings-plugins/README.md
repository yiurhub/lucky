---
description: "The console's 插件 page, contributed as a client plugin."
kind: "package-reference"
---

# @lucky/ui-settings-plugins

English | [中文](README.zh.md)

## Summary

The console's 插件 page, contributed as a client plugin.

## Understand the implementation

The page renders dsh’s own `PluginManagerPage` (imported from `@deepseek-ai/dsh-client-ui-plugin-manager` source) with dsh’s `PluginManagerController`, navigation store, CSS and zh/en dictionaries — lucky maintains no plugin UI of its own. `bridge.ts` is the provider-layer seam: it answers dsh’s `remote.pluginManager` / `pluginInventory` / `pluginRegistryProbe` calls from lucky’s RPC (`pluginManager.*`), plugs lucky’s locale and theme into dsh’s standard props, and lists lucky’s built-in plugins (`plugins.list` builtins merged with the web build’s client bundles) in dsh’s built-in sidebar group. Lucky contributes two slot occupants: `plugins.add.actions` opens an npm `lucky-agent` search (`plugins.search`) whose chosen hit is handed to dsh’s install dialog (`installFrom`), and `plugins.item` renders a built-in’s description. The `dsh/*.js` files are runtime proxies to dsh’s source with local `.d.ts` types (dsh’s client sources are React-19 typed; lucky compiles against React 18). `plugins.changed` and the install/update progress events from the event socket drive dsh’s controller (`appendLog` / `installProgress` / `updateProgress`).
