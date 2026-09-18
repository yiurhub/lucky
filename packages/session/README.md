---
description: "The session family map: the session-log facade and the conversation data contract the backend and the desktop share, for users and maintainers navigating the group."
kind: "package-group"
---

# session/ — conversation data family

English | [中文](README.zh.md)

## Summary

The session family owns the conversation data surface: the facade over dsh's session log (lifecycle, transcripts, stats) and the shapes, zod schemas and token counting the API routes and the desktop both import. Use `session/` when a module reads or mutates a conversation or needs one of those shapes. The log itself is dsh's and lives under the dsh home; the fields the log cannot carry ride `~/.lucky/config.json` maps, so nothing in this family is a store of its own.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`session/`](session/README.md) | Lifecycle over the dsh session log, the transcript readers the routes serve, aggregate stats, and the `SessionConfig` / `SessionMessage` / `SessionStats` contract with the BPE token counter | — |

The package registers no service: it drives dsh's session persistence, session store and model-selection APIs, and answers `null` / `[]` / `false` when the host is down.

-----

<a id="related-documentation"></a>
## Related documentation

Start with the package README, then the monorepo guide for which stores live where.

- [session package](session/README.md) — the lifecycle, transcript and stats surface, and the storage split.
- [core family](../core/README.md) — the agent surface that writes the turns a transcript reads back.
- [Monorepo guide](../../CLAUDE.md) — the on-disk layout, including what lives under `~/.lucky/` and what under the dsh home.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The family has one package because a capability owns its contract: the shapes the routes serve and the desktop renders must not be declared twice. It is mid-migration by construction — the readers and the config fold are dsh-native, while the per-message mutation trio and parts of the post-compact tracker are leftovers of the removed checkpoint store, kept so their callers compile. Whether those become a real surface-replace path through dsh's compaction transaction is the open question.

</details>
