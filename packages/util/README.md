---
description: "The util domain map: the shared libraries lucky's backend, its dsh plugins and its desktop client all import by name — the event bus, the home-path root, and one bundle of cross-cutting helpers."
kind: "package-group"
---

# util/ — shared utilities

English | [中文](README.zh.md)

## Summary

The `util/` group gives the rest of lucky shared mechanical primitives instead of duplicate implementations. It covers the process-wide event bus, the single derivation of the `~/.lucky` root, the app art package, and a deliberately unsplit bundle of cross-cutting helpers — the logger, the prompt-injection scan, buffer decoding, abort deadlines, the app-package locator and the token comparison. Every entry here is a library: none registers a ctx service, ships a composition row or owns user-visible state beyond the files it is asked to write, and the domain semantics stay with the package that imports them.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Each package provides primitives, not a capability; open a package page for how to use it. None of the four registers a ctx key or an event of its own.

| Package | Role | ctx key |
|---|---|---|
| [`core/`](core/README.md) | The logger, the injection scan, buffer decoding, abort deadlines and three small primitives, in one import surface | — |
| [`events/`](events/README.md) | The process-wide typed event bus, shared across lucky's build copies | — |
| [`home-paths/`](home-paths/README.md) | The one derivation of the `~/.lucky` user-data root | — |
| [`assets/`](assets/README.md) | The shared favicon/icon files and their resolved paths for the backend, web app, desktop shell and packager | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [Root README](../../README.md) — where `util/` sits among the packages and what lives under `~/.lucky/`.
- [settings domain](../settings/README.md) — the config contract, and the main consumer of the home path.
- [permissions domain](../permissions/README.md) — a domain that reports its failures through the util logger.
- [registry domain](../registry/README.md) — likewise.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The bar for landing something here is "more than one tree needs it and no domain owns it". That is why `core/` is one package with many unrelated modules rather than five one-file packages — splitting them would add five package manifests and five version lines to buy nothing, since no consumer wants a subset it could not get from a subpath import. The opposite rule matters just as much: a helper that knows about skills, personas or sessions belongs in that domain, even if two domains would import it.

</details>
