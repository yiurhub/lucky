---
description: "The dsh family map: the embedded deepseek-harness runtime lucky boots, supervises and drives."
kind: "package-group"
---

# dsh/ — embedded dsh runtime family

English | [中文](README.zh.md)

## Summary

The dsh family is where lucky's agent runtime lives, and it is dsh's runtime, not lucky's: the package boots the user's own dsh web profile in-process through the official launcher, keeps the resulting tree alive, and drives turns on the tree's native agent layer. Use `core/` for everything on that boundary — the boot and supervision, the turn driver, the session-log reads and the filesystem and credential seams. Lucky's own additions ride as composition rows on the booted tree rather than living here, so a plugin belongs in `plugins/`, not in this family.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`core/`](core/README.md) | Boots and supervises the in-process dsh web host, drives turns on its agent layer, folds its session log into lucky's read models, and is lucky's `ctx.fs` / credential seam | provides `dshSupervisor` on the booted tree; `agentBridge` is provided by `@lucky/dsh-gateway` |

-----

<a id="related-documentation"></a>
## Related documentation

- [@lucky/dsh-core](core/README.md) — the package itself: host lifecycle, turns, reads, seams.
- [lucky-bundle patch manifest](../../plugins/lucky-bundle/cordis.patch.yml) — the rows lucky contributes to the booted tree, and therefore the map of lucky's dsh surface.
- [@lucky/bootstrap](../boot/bootstrap/README.md) — the `dsh` phase that boots the host and registers its boot hook.
- [@lucky/api-server](../api/server/README.md) — the provider server that consumes the host.
- dsh source (`~\WebstormProjects\deepseek-harness`) — the implementation standard for every seam this family consumes.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The family is deliberately one package: everything in it shares the same two facts (the booted context and the supervisor counters on a `Symbol.for` global), so splitting it would mean either publishing those globals wider or re-deriving them. A future leaf here would have to be something that does not touch the live tree.

</details>
