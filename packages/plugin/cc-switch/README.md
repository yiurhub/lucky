---
description: "Lucky's builtin provider-source plugin — registers the provider preset, model catalog and icon source on lucky's provider source layer."
kind: "package-reference"
---

# @lucky/cc-switch

English | [中文](README.zh.md)

## Summary

This is the builtin lucky plugin (in `packages/plugin/cc-switch`) implementing the built-in provider source. Lucky's provider layer is only the seam: `@lucky/registry` holds the plugin-registered sources and adapters, and `@lucky/providers` exposes the routes over them. The plugin reads the locally installed data source's presets, model lists, icon catalog, icon assets and usage-query tables in memory — nothing is copied or maintained in this repo. It registers a provider source plus adapter carrying `search`, `presets`, `icon`, `icons`, `catalog`, `detail`, `usageQuery`, `usageScriptDefaults` and `usageConfig` hooks, warms the extraction in the background when the plugin row applies so the first provider/usage call reads memory, and implements the native coding-plan / balance queries itself against the extracted detector tables.

Removing this plugin leaves the provider UI without its built-in source data and native usage queries, failing with a clear adapter error; the core carries no source code, assets or provider-usage tables.

## Use this package

`@lucky/plugin-host` mounts this built-in plugin on the lucky host; there is no configuration. The plugin registers:

- a provider source (`kind: provider`) through `ctx.lucky.adapters.registerSource`
- an adapter through `ctx.lucky.adapters.register`: `search` (unified provider search), `presets` (the add-provider quick-fill list), `icon` (icon bytes, served at `/media/providers/:source/:slug`), `icons` (the icon metadata catalog for the `providers.providerIcons` RPC), `catalog` (`providers.providerCatalog` model rows), `detail` (`providers.catalogDetail`), `usageQuery` (native `token_plan` and `balance` queries), `usageScriptDefaults` (the config seeded when a provider is added) and `usageConfig` (the templates, detector tables, defaults and display strings for `providers.providerUsageConfig`)

## Further Exploration

- `cc-switch.ts` — source locator, asset extraction, preset mapper, icon metadata and usage-config extraction (tests in `tests/cc-switch.spec.ts`)
- `coding-plan.ts` — coding-plan detection through the extracted detector table, per-vendor query/parsing and the Volcengine SigV4 signing (tests in `tests/coding-plan.spec.ts`)
- `balance.ts` — balance detection through the extracted detector table and per-vendor response parsing (tests in `tests/balance.spec.ts`)
- `usage-query.ts` — the native usage-query template answers and usage-script seeding
- `@lucky/agent-sdk` — the lucky host plugin contract (`ctx.lucky`)
- `@lucky/registry` — the provider source and adapter seam
- `@lucky/providers` — the provider routes
