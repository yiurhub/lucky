---
description: "The registry domain map: the pluggable install sources the settings window searches for skills, MCP servers and provider presets."
kind: "package-group"
---

# registry/ — install-source family

English | [中文](README.zh.md)

## Summary

The registry family is where lucky looks when a user wants something new: a skill, an MCP server, a provider preset. `registry/` holds the built-in source list, the user's overrides in `~/.lucky/registries.json`, the adapter directory the settings window renders its picker from, and the unified search that fans a query out across every enabled source, deduplicates the hits by trust, and hands them back. The adapters themselves live with the capability they serve — the skill adapters in `skill/`, the MCP and provider ones here — and the download lives with the kind being installed: this domain resolves *where* something is, never *how* to write it.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`registry/`](registry/README.md) | Built-in and user install sources behind one search contract, with per-source adapters, trust-ranked dedupe, and MCP detail/install helpers | — (library; the registry, skill, MCP and provider routes call it) |

-----

<a id="related-documentation"></a>
## Related documentation

- [Root README](../../README.md) — the `~/.lucky/` layout this domain's overrides file belongs to.
- [settings domain](../settings/README.md) — the home path and the `mcpServers` map an MCP install writes into.
- [util domain](../util/README.md) — the logger source failures are reported through.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The domain holds one package for the same reason the other single-package domains do: the `packages/<domain>/<name>` shape gives the capability a home even before it needs a second module. The property worth keeping is that `ADAPTER_CATALOG` stays the only announcement of what a source can be — the settings window renders it rather than keeping its own list, because the two drifted apart once already.

</details>
