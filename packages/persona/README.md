---
description: "The persona family map: the character store and binding map, plus the dsh plugins that render the card and register the edit tool, for users and maintainers navigating the group."
kind: "package-group"
---

# persona/ — character family

English | [中文](README.zh.md)

## Summary

The persona family defines who the agent is playing. `persona/` owns the character files under `~/.lucky/characters/` and the session→persona binding in `config.json`; the dsh plugins own the prompt surface — the card, the user's own persona prompt, and the variables that prompt can interpolate — and the `edit_persona` tool. One facade, two consumers, and a single binding store: the persona a session renders is the one its turn's assembly asks for, every step, not a value cached at session creation.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`persona/`](persona/README.md) | Character files, the lazy default seed, the mtime-keyed list cache, the session binding map, and the `edit_persona` implementation | — (plain module) |
| [`@lucky/dsh-persona`](../../plugins/lucky-persona/src/index.ts) | dsh plugin: the `lucky:persona` card section, the `lucky:persona-prompt` user prompt from its own settings namespace, the persona variables, and the watchers that keep the cache current | registers on `ctx.systemPrompt` |
| [`@lucky/dsh-tools`](../../plugins/lucky-tools/src/persona.ts) | dsh plugin: registers `edit_persona` (a dsh-shipped definition keeps the slot) and draws its pending-call card from lucky's render hints in `@lucky/tools` | registers on `ctx.tools` |

-----

<a id="related-documentation"></a>
## Related documentation

- [`persona/` README](persona/README.md) — the store, the binding resolution order, and the tool contract.
- [`@lucky/api-server`](../api/server/src/rpc/org.ts) — the `personas.*` RPC methods (list, create, update, setAvatar, remove), with the avatar bytes served by `routes/org/persona.ts`.
- [`@lucky/settings`](../settings/settings/src/schemas.ts) — `Persona` and its `Live2DConfig`, the shape both the store and the renderer read.
- [Root README](../../README.md) — the monorepo layout and the on-disk `~/.lucky/` tree.
- [CLAUDE.md](../../CLAUDE.md) — the architecture notes this family is bound by, including the single-binding-store rule.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
