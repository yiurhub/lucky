---
description: "Lucky's builtin cc-switch plugin — sources presets, model catalog rows and icons from the locally installed cc-switch app on lucky's provider source layer."
kind: "package-reference"
---

# @lucky/cc-switch

English | [中文](README.zh.md)

## Summary

`@lucky/cc-switch` is the builtin lucky plugin (in `packages/plugin/cc-switch`) implementing the cc-switch provider source. Lucky's provider layer is only the seam: `@lucky/registry` holds the plugin-registered sources and adapters, and `@lucky/providers` exposes the routes over them. This plugin extracts the locally installed cc-switch application's embedded presets, model lists, icon catalog and icon assets in memory — nothing is copied or maintained in this repo, so a local app update flows through on the next read. It registers a provider source plus adapter carrying `search`, `presets`, `icon`, `icons`, `catalog` and `detail` hooks.

Removing this plugin leaves the provider UI with no cc-switch data and no error; the core carries no cc-switch code or assets.

## Use this package

`@lucky/plugin-host` mounts this built-in plugin on the lucky host; there is no configuration. The plugin registers:

- source `cc-switch` (`kind: provider`, adapter `cc-switch`) through `ctx.lucky.adapters.registerSource`
- adapter `cc-switch` through `ctx.lucky.adapters.register`: `search` (unified provider search), `presets` (the add-provider quick-fill list), `icon` (icon bytes, served at `/api/v1/providers/presets/icon/cc-switch/:slug`), `icons` (the local app's icon metadata catalog for `/api/v1/providers/icons`), `catalog` (`/api/v1/providers/catalog` model rows) and `detail` (`/api/v1/providers/catalog/detail`)

## Further Exploration

- `cc-switch.ts` — exe locator, Brotli asset extraction, Acorn JS parsing, preset mapper and icon metadata extraction (selfcheck in `cc-switch.selfcheck.mts`)
- `@lucky/agent-sdk` — the lucky host plugin contract (`ctx.lucky`)
- `@lucky/registry` — the provider source and adapter seam
- `@lucky/providers` — the provider routes
