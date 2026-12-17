---
description: "Lucky's builtin provider-source plugin — registers the provider preset, model catalog and icon source on lucky's provider source layer."
kind: "package-reference"
---

# @lucky/cc-switch

English | [中文](README.zh.md)

## Summary

This is the builtin lucky plugin (in `packages/plugin/cc-switch`) implementing the built-in provider source. Lucky's provider layer is only the seam: `@lucky/registry` holds the plugin-registered sources and adapters, and `@lucky/providers` exposes the routes over them. The plugin reads the locally installed data source's presets, model lists, icon catalog and icon assets in memory — nothing is copied or maintained in this repo. It registers a provider source plus adapter carrying `search`, `presets`, `icon`, `icons`, `catalog` and `detail` hooks.

Removing this plugin leaves the provider UI without its built-in source data and no error; the core carries no source code or assets.

## Use this package

`@lucky/plugin-host` mounts this built-in plugin on the lucky host; there is no configuration. The plugin registers:

- a provider source (`kind: provider`) through `ctx.lucky.adapters.registerSource`
- an adapter through `ctx.lucky.adapters.register`: `search` (unified provider search), `presets` (the add-provider quick-fill list), `icon` (icon bytes, served at `/api/v1/providers/presets/icon/:source/:slug`), `icons` (the icon metadata catalog for `/api/v1/providers/icons`), `catalog` (`/api/v1/providers/catalog` model rows) and `detail` (`/api/v1/providers/catalog/detail`)

## Further Exploration

- `cc-switch.ts` — source locator, asset extraction, preset mapper and icon metadata extraction (selfcheck in `cc-switch.selfcheck.mts`)
- `@lucky/agent-sdk` — the lucky host plugin contract (`ctx.lucky`)
- `@lucky/registry` — the provider source and adapter seam
- `@lucky/providers` — the provider routes
