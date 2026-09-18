---
description: "The settings domain map: the config contract every lucky surface validates against and the store that owns ~/.lucky/config.json."
kind: "package-group"
---

# settings/ — configuration family

English | [中文](README.zh.md)

## Summary

The settings family owns what lucky remembers about the user's choices: which providers and models exist, which one a session uses, where a conversation starts, how context is compacted, and which persona a session is bound to. `settings/` is both the contract and the store — the Zod schemas, the default document, the `~/.lucky` paths, and the loader that watches, migrates, caches and self-heals `config.json`. The surfaces that read or write it (the config, provider, model, persona and usage routes, the desktop settings window, the plugin rows that inject persona and memory) stay in their own domains and import this package by name. There is one config store and one schema; a second one would be the bug this domain exists to prevent.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`settings/`](settings/README.md) | The config contract — Zod schemas, the default document, and the hot-reloading `~/.lucky/config.json` store | — (library; imported by the backend, the desktop and the plugin rows) |

-----

<a id="related-documentation"></a>
## Related documentation

- [Root README](../../README.md) — the `~/.lucky/` layout and what `config.json` holds.
- [permissions domain](../permissions/README.md) — approval rules, which deliberately live in their own file.
- [registry domain](../registry/README.md) — the install sources the settings window searches.
- [util domain](../util/README.md) — the home path this domain derives from and the logger it reports through.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The domain holds one package, and the landing page exists anyway: the `packages/<domain>/<name>` shape gives every capability a directory, so the day a second settings-owned package appears (a schema-only split, a settings-sync helper) its link and its row are already in place. If a package starts owning user-visible state that is not config — a cache, a queue, a session-scoped store — that is a new domain, not a new row here.

</details>
