---
description: "The memory family map: the curated notes store and the flat-file knowledge base, plus the dsh plugins that inject them as prompt sections, for users and maintainers navigating the group."
kind: "package-group"
---

# memory/ — memory and knowledge family

English | [中文](README.zh.md)

## Summary

The memory family holds what the agent should carry into a turn without being told again: the cross-session user profile, a session's own working notes, and the character's knowledge base. `memory/` owns both stores as plain files under `~/.lucky/` and owns every reader's view of them; the dsh plugins own the prompt sections and the model-facing tool. Because there is exactly one parser, one budget table and one set of paths, a hand-edit and a tool write reach the model identically.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`memory/`](memory/README.md) | Both stores: the notes files and their entry API, the knowledge catalog and facts renderer, the seed defaults | — (plain module) |
| [`@lucky/dsh-memory`](../../plugins/lucky-memory/src/index.ts) | dsh plugin: the `<notes>` prompt context plus the `memory` tool with add/replace/remove/batch semantics and an injection quarantine | registers on `ctx.tools` |
| [`@lucky/dsh-knowledge`](../../plugins/lucky-knowledge/src/index.ts) | dsh plugin: the `<knowledge>` prompt context, refreshed on a timer | registers on `ctx.systemPrompt` |

-----

<a id="related-documentation"></a>
## Related documentation

- [`memory/` README](memory/README.md) — the on-disk shapes, budgets, seeding rules and exports.
- [`@lucky/api-server`](../api/server/src/routes/org/memory.ts) — `GET /api/v1/memory/graph`, which joins notes, knowledge and persona cards for the console panel.
- [Root README](../../README.md) — the monorepo layout and the `~/.lucky/` tree this family owns most of.
- [CLAUDE.md](../../CLAUDE.md) — the architecture notes this family is bound by, including the no-mirror rule for prompt-owned state.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
