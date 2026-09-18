---
description: "The provider family map: the merged provider and model view, the curated preset table, and the usage and coding-plan queries that back lucky's model settings."
kind: "package-group"
---

# providers/ — model provider family

English | [中文](README.zh.md)

## Summary

The provider family is where lucky decides what models exist, where they are reached, and what a call against them costs. The single package here keeps the lucky-shaped provider store in memory, projects it into dsh's own settings section and credential store, serves the merged view every other consumer reads (the dsh loop, the chat route, the TTS registry, the usage ledger), and answers the usage questions the provider cards show — a coding-plan quota per vendor, or the provider's own JavaScript. It holds no key of its own and makes no model call.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`providers/`](providers/README.md) | The provider store and its dsh settings/credential bridge, the merged view, CRUD, the `/models` probe, the models.dev catalog, the curated presets, and the coding-plan and scripted usage queries | — (plain module: `getEffectiveProviders()`, `getEffectiveModelConfig()`, `addProvider()` / `updateProvider()` / `deleteProvider()`, `queryProviderUsage()`) |

No package in this family registers a Cordis service: they are workspace modules imported by name from a subpath (`@lucky/providers/providers.js`, `/presets.js`, `/coding-plan.js`, `/usage-query.js`, `/usage-script.js`). The dsh-side surface is the settings section and credential store the store bridges into, not a `ctx` key of lucky's.

-----

<a id="related-documentation"></a>
## Related documentation

- [Provider package reference](providers/README.md) — the store, the bridge, the catalog and the usage queries in full.
- [`settings/`](../settings/settings/src/schemas.ts) — the `Provider` / `Model` / `UsageScript` schemas and the `config.json` defaults a seed row comes from.
- [`registry/`](../registry/registry/src/index.ts) — the registry sources (`presets`, `modelsdev`, `openai`, `anthropic`) the catalog routes resolve against.
- [`usage/`](../usage/usage/README.md) — the ledger that prices a resolved model row per call.
- [`api/routes/core/provider.ts`](../api/server/src/routes/core/provider.ts) — the HTTP surface over this package, including `/usage` and `/usage/test`.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The family holds one package on purpose: the store, the presets and the usage queries share one vocabulary (a provider key, a model id, a protocol, an `apiKeyField`) and one source of truth, so splitting them would mean mirroring the schema. New provider-facing behavior is expected to land in `providers/providers`, not in a sibling package, unless it stops depending on that vocabulary.

</details>
