---
description: "The permissions domain map: the approval rule engine and the bash security filters a tool call is decided with."
kind: "package-group"
---

# permissions/ — approval family

English | [中文](README.zh.md)

## Summary

The permissions family decides whether a tool call may run without asking a human. `permissions/` stores the user's layered allow/deny rules, matches a call against them, and returns an `allow` / `deny` / `prompt` verdict; the same package carries the bash analysis that verdict depends on — the read-only classifier, the injection and zsh blocklists, and the safe-wrapper stripping. The plugin that puts the engine in front of dsh's native approval waterfall lives in `plugins/` and holds no rules of its own, and the modes that actually gate a turn are dsh's presets, not this domain's. One store, one decision function, and no granting authority: rules here can only tighten.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`permissions/`](permissions/README.md) | Five-layer allow/deny rules in `~/.lucky/permissions.json`, the tool-approval verdict, and the bash filter set behind the auto-allow fast path | registers on `approval/request` (through `@lucky/dsh-permissions`) |

-----

<a id="related-documentation"></a>
## Related documentation

- [Root README](../../README.md) — `permissions.json` in the `~/.lucky/` layout.
- [settings domain](../settings/README.md) — the config contract this domain takes its home path from.
- [util domain](../util/README.md) — the shared helpers it reports through.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The bash pieces are verbatim ports from Claude Code and are kept that way on purpose — when CC's behavior is the reference, port it and cite the source lines rather than re-deriving a lucky-specific rule. The engine's asymmetry is the design: it can deny and it can hand the question on, and an allow rule answers a request only as the grant the human already gave — the preset that lets an ungranted call run is still dsh's.

</details>
