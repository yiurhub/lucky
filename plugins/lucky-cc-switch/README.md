---
description: "Lucky's builtin cc-switch plugin — sources presets, model catalog rows and icons from the locally installed cc-switch app on lucky's provider source layer."
kind: "package-reference"
---

# @lucky/cc-switch

English | [中文](README.zh.md)

## Summary

`@lucky/cc-switch` is a builtin lucky plugin implementing the cc-switch provider source. Lucky's provider layer is only the seam: `@lucky/registry` holds the plugin-registered sources and adapters, and `@lucky/providers` exposes the routes over them. This plugin supplies the implementation through `ctx.lucky.adapters` — it reads the locally installed cc-switch application (its embedded preset arrays, model lists and icon assets, decompressed in memory) and registers a provider source plus adapter carrying `search`, `presets`, `icon`, `catalog` and `detail` hooks.

Removing this plugin leaves the provider UI with no cc-switch data and no error; the core carries no cc-switch code or assets.

## Use this package

The bundle patch declares one row: `lucky-cc-switch` → `@lucky/cc-switch`. There is no configuration. The plugin registers:

- source `cc-switch` (`kind: provider`, adapter `cc-switch`) through `ctx.lucky.adapters.registerSource`
- adapter `cc-switch` through `ctx.lucky.adapters.register`: `search` (unified provider search), `presets` (the add-provider quick-fill list), `icon` (preset icon bytes, served at `/api/v1/providers/presets/icon/cc-switch/:slug`), `catalog` (`/api/v1/providers/catalog` model rows) and `detail` (`/api/v1/providers/catalog/detail`)

## Further Exploration

- `cc-switch.ts` — exe locator, Brotli asset extraction, safe JS-literal parser and preset mapper (selfcheck in `cc-switch.selfcheck.mts`)
- `@lucky/agent-sdk` — the lucky host plugin contract (`ctx.lucky`)
- `@lucky/registry` — the provider source and adapter seam
- `@lucky/providers` — the provider routes
