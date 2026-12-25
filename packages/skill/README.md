---
description: "The skill family map: the ~/.lucky/skills store, its hub installers, and the dsh plugin that registers the same catalog on ctx.skills, for users and maintainers navigating the group."
kind: "package-group"
---

# skill/ — skill store family

English | [中文](README.zh.md)

## Summary

The skill family makes reusable task instructions discoverable and loadable on demand. `skill/` owns the store (`~/.lucky/skills/<name>/SKILL.md`), fetches bundles from seven registry adapters, quarantines hostile ones, and prepares a body for injection; the dsh plugin registers lucky's skills root on `ctx.skills` so the dsh loop's own catalog and lucky's panel are one set, and mounts lucky's own tree skills (`.agents/skills`) as a second root of that same provider. Everything the model can invoke ultimately comes through dsh's skill registry — lucky supplies the store and the management surface, not a second catalog.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`skill/`](skill/README.md) | The `~/.lucky/skills` store: scan and parse, hub search/download through seven adapters, install quarantine, integrity checks, body loading and preprocessing | — (plain module) |
| [`@lucky/dsh-skill`](../../plugins/lucky-skill/src/index.ts) | dsh plugin: mounts dsh's own filesystem skill provider over lucky's skills root, so discovery, frontmatter parsing, invocation policy and the catalog watch are dsh's | the row only |

The family holds one package. The skills lucky's own tree ships live in `.agents/skills/` (`lucky-character`, `lucky-knowledge`, `lucky-providers`, `lucky-tts`, `lucky-gateway`), which the same plugin mounts as a second root; the knowledge one's prompt context is `plugins/lucky-knowledge`.

The store has two non-dsh consumers: [`@lucky/api-server`](../api/server/src/rpc/handlers.ts) serves every management operation through the `skillStore.*` RPC namespace, and [`@lucky/bootstrap`](../boot/bootstrap/src/setup.ts) calls `initDefaultSkills()` as its `skills` boot phase.

-----

<a id="related-documentation"></a>
## Related documentation

- [`skill/` README](skill/README.md) — the store, the adapters, the quarantine, and the prompt path.
- [`@lucky/registry`](../registry/registry/src/index.ts) — source resolution and cross-source search, shared with the MCP family.
- [Root README](../../README.md) — the monorepo layout and the backend/desktop/dsh split.
- [CLAUDE.md](../../CLAUDE.md) — the architecture notes this family is bound by, including the dsh-first rule and the stale-artifact warning.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
