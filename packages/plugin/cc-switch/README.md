---
description: "Lucky's builtin cc-switch plugin — reads the locally installed cc-switch app's provider presets, model catalog, icons, add-form vocabulary and usage-query tables in memory and registers them as a provider source and adapter on lucky's provider layer."
kind: "package-reference"
---

# @lucky/cc-switch

English | [中文](README.zh.md)

## Summary

This is the builtin lucky plugin (in `packages/plugin/cc-switch`) implementing the built-in provider source. Lucky's provider layer is only the seam: `@lucky/registry` holds the plugin-registered sources and adapters, and `@lucky/providers` exposes the routes over them. The plugin reads the locally installed cc-switch app's presets, model lists, icon catalog, icon assets and usage-query tables in memory — nothing is copied or maintained in this repo. It registers a provider source plus adapter carrying `search`, `presets`, `icon`, `icons`, `catalog`, `detail`, `usageQuery`, `usageScriptDefaults` and `usageConfig` hooks, warms the extraction in the background when the plugin row applies so the first provider/usage call reads memory, and implements the native coding-plan / balance queries itself against the extracted detector tables.

Removing this plugin leaves the provider UI without its built-in source data and native usage queries, failing with a clear adapter error; the core carries no source code, assets or provider-usage tables.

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

The lucky bundle mounts this plugin as the `lucky-cc-switch` row on the host tree, and `@lucky/plugin-host`'s `builtinLuckyPlugins()` lists it with the other built-in packages for the plugin inventory; there is no configuration. Its registrations are effect-owned, so dsh HMR unregisters and re-registers them cleanly. The plugin registers:

- a provider source (`kind: provider`, id `cc-switch`, builtin, adapter `cc-switch`) through `ctx.adapters.registerSource`
- an adapter through `ctx.adapters.register`: `search` (unified provider search), `presets` (the add-provider quick-fill list), `form` (the add-provider wire-format, category and auth-slot options with their extracted labels for `providers.providerFormConfig`), `icon` (icon bytes, served at `/media/providers/:source/:slug`), `icons` (the icon metadata catalog for the `providers.providerIcons` RPC), `catalog` (`providers.providerCatalog` model rows), `detail` (`providers.catalogDetail`), `usageQuery` (native `token_plan` and `balance` queries), `usageScriptDefaults` (the config seeded when a provider is added) and `usageConfig` (the templates, detector tables, defaults and display strings for `providers.providerUsageConfig`)

### When to choose it

It is the only provider source lucky ships and is always mounted by the lucky bundle; it needs the cc-switch desktop app installed on the same machine. Removing the plugin leaves the provider UI without its built-in presets, catalog rows, icons and native usage queries.

### Observable success and failures

When the cc-switch app can be read, provider searches, presets, icons, catalog rows and usage hooks answer from the in-memory extraction; the first call after a cold start may pay the extraction cost, which the row's background warm moves off the apply path. Until the app can be found or read, searches, presets, icons and catalog rows come back empty and the usage hooks answer `undefined` rather than throwing, and the extraction retries after a short back-off.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains where the data comes from and how it is cached; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **Read the installed app, keep no copy.** Tauri embeds cc-switch's frontend as plaintext `/assets/...` keys followed by Brotli data; `cc-switch.ts` locates the installed executable, reads it once per mtime, decompresses the JS chunks in memory and parses them with Acorn's standard JS parser to find the preset arrays, icon maps, metadata and the zh locale JSON literal. Local app updates flow through on the next read.
- **Extraction is cached and failures back off.** The extracted data is cached under the OS temp directory keyed by the executable's mtime, and a failed read is remembered for 30 seconds before it is retried.
- **Usage queries come from extracted tables.** `coding-plan.ts` and `balance.ts` detect the provider from the extracted detector tables and query or parse each vendor's native response (including Volcengine SigV4 signing); `usage-query.ts` answers the template requests and seeds usage scripts.
- **Add-provider form vocabulary comes from the extracted locale.** `extractFormConfig` reads the wire-format, category and Anthropic auth-slot labels from the zh bundle's JSON literal, extends the category list with categories declared by the extracted presets, and serves them through `providers.providerFormConfig`.
- **Warm, not lazy.** `apply` schedules `warmCcSwitch()` with `setImmediate` (unref'd, cleared on disposal) so the first provider or usage call reads memory.
- **Effect-owned registrations.** Source, adapter and warm-up are registered inside `ctx.effect`, so disposing the row unregisters the source and adapter.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin: source and adapter registration, search, presets, form, catalog, detail, icon and usage hooks |
| [`src/cc-switch.ts`](src/cc-switch.ts) | Source locator, asset extraction, preset mapper, icon metadata, form vocabulary and usage-config extraction (tests in `tests/cc-switch.spec.ts`) |
| [`src/coding-plan.ts`](src/coding-plan.ts) | Coding-plan detection through the extracted detector table, per-vendor query/parsing and the Volcengine SigV4 signing (tests in `tests/coding-plan.spec.ts`) |
| [`src/balance.ts`](src/balance.ts) | Balance detection through the extracted detector table and per-vendor response parsing (tests in `tests/balance.spec.ts`) |
| [`src/usage-query.ts`](src/usage-query.ts) | The native usage-query template answers and usage-script seeding |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-sdk`](../agent-sdk/README.md) — the lucky host plugin contract (`HostContext`) and `ctx.adapters` registration.
- [`@lucky/plugin-host`](../host/README.md) — the host row that provides `ctx.adapters` and lists the built-in lucky packages.
- [`@lucky/registry`](../../registry/registry/README.md) — the provider source and adapter seam.
- [`@lucky/providers`](../../providers/providers/README.md) — the provider routes that read the adapter hooks.
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) — the `lucky-cc-switch` row that mounts this plugin.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the package never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The cc-switch app must be installed locally** — with no readable app, searches, presets, icons and catalog rows come back empty, the form and usage hooks answer `undefined`, and a failed read is retried after 30 seconds.
- **It is a read-only mirror** — nothing is persisted in the repo; the extraction cache lives under the OS temp directory keyed by the executable's mtime and is refreshed on the next read after an app update.
- **Search and catalog cover presets only** — `search` returns all presets for queries shorter than two characters and otherwise matches preset id, name, base URL and model ids; `detail` caps sibling models at 50.
- **A preset's wire protocol is cc-switch's own declaration** — its `apiFormat`, else the pi-ai protocol id in `settingsConfig.api`, kept verbatim. Rows of cc-switch's own app families declare neither and take that family's default, told by the env they configure; the extractor does not record the source family, so those rows are inferred rather than declared.
- **Native usage queries only cover detected providers** — `usageQuery` answers only when the extracted detector tables recognize the provider; otherwise it returns `undefined`.
- **Removing the plugin empties the built-in source** — the provider console falls back to a clear adapter error.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The source id and adapter id are both `cc-switch`, and the hooks are the contract `@lucky/registry` and `@lucky/providers` read; a rename breaks the routes silently. Extraction is keyed by the executable's mtime and cached under the OS temp directory, so a change that reads the executable without checking the key would re-extract on every call. Keep every registration inside `ctx.effect` so HMR disposes the source and adapter before re-registering them.

</details>
