---
description: "The boot family map: the two ways the lucky process starts — its own service boot and the dsh profile launcher it stands in for."
kind: "package-group"
---

# boot/ — process bring-up family

English | [中文](README.zh.md)

## Summary

The boot family decides what the process becomes. Use `bootstrap/` for lucky's own service: one init entry, the hot-load phases, and the process-wide boot state, read cache and persisted agent store every other backend package reads. Use `cli/` for the other path — the `lucky` command head, which boots a dsh profile in place of the `dsh` binary and runs no lucky service at all. The two never run together: the entry point dispatches on its arguments, and whichever path it picks owns the process.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`bootstrap/`](bootstrap/README.md) | The service boot: `initCoreServices()`, the phased hot-load driver, the mtime read cache and the persisted agent store | — (process-level state) |
| [`cli/`](cli/README.md) | The `lucky` launcher: profile boot, plugin management and config dumps, mirroring the dsh bin grammar | — (the booted profile owns the process) |

-----

<a id="related-documentation"></a>
## Related documentation

Start with the package the entry point dispatches to, then read the family it drives.

- [@lucky/bootstrap](bootstrap/README.md) — the serve path and the state it publishes.
- [@lucky/boot-cli](cli/README.md) — the launcher path.
- [@lucky/dsh-core](../dsh/core/README.md) — the host the `dsh` phase boots.
- [@lucky/api-server](../api/server/README.md) — the listener the serve path ends in.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The dispatch between the two paths lives in the app entry point, not here: it strips the permission flag pair and treats what remains as a service token (`serve` or `web`) or a launcher invocation. Another startup mode would go in that dispatcher and get its own leaf package in this family.

</details>
