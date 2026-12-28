---
description: "The engine-neutral session surface — shared data shapes and schemas, the token counter, working-directory resolution, session-keyed binding cleanup helpers and the active-session pointer."
kind: "package-reference"
---

# @lucky/session

English | [中文](README.zh.md)

## Summary

Use `@lucky/session` whenever a module needs the shared session vocabulary or one of its pure helpers. It carries the contract every tree imports instead of keeping a mirror — the zod `SessionConfig` schema, the renderer-facing `SessionMessage` / `SessionListItem` / `MessagePage` / `SessionStats` / `SessionViews` shapes, and dsh's trajectory-kind vocabulary — plus the BPE token counter, the working-directory resolver, the session-keyed `config.json` binding cleanup helpers and the process-level active-session pointer. It owns no store and exposes no HTTP surface: the session log and its lifecycle facade (create, read, list, patch, delete, reset, transcripts, stats) live in the connected agent adapter — `@lucky/dsh-core` for dsh — and reach lucky only through the `AgentSessionConsoleService` contract.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Import it by name from the session and chat routes, bootstrap, the persona service, the dsh driver and the client runtime. The barrel exports the whole surface; subpath imports (`@lucky/session/cwd.js`, `@lucky/session/bindings.js`) reach one module directly.

### When to choose it

Use it for shared shapes, token counting, cwd validation, binding-map pruning or the active-session pointer. Do not use it to touch the session log: session persistence, the live session store, transcripts and stats are the agent adapter's — read and write them through the `AgentSessionConsoleService` contract (`@lucky/dsh-core` implements it for dsh).

### What session gives you

- **The contract.** `SessionConfigSchema` / `SessionConfig`, `SessionMessage`, `SessionAttachment`, `SessionStats`, `SessionViews`, `ContextPressureProjection`, `TrajectoryKind`, `MessagePage`, `SessionListItem`, and `estimateTokens`.
- **Token counting.** `countTokens` and gpt-tokenizer's own `gptCountTokens` from `token.js`.
- **Working directory.** `resolveSessionCwd(input)` resolves a directory path for a session pin and answers `undefined` when it does not exist.
- **Binding cleanup.** `pruneSessionKeys(map, keep)` and `forgetMissingSessions(live)` drop session-keyed entries from `config.json`'s maps for sessions that no longer exist; an empty keep-set is refused so a failed read cannot wipe the map.
- **The active-session pointer.** `setActiveSession(id)` and `getActiveSessionId()` — a module singleton the session routes flip so an optional session id defaults to the one the user was last on.

The durable session fields belong to the agent adapter and `config.json`, not this package: `id`/`createdAt`/`cwd` in the dsh session log header, `title` in `session/title` log events, `model`/`effort` in the log's selection records, and the bound persona in `config.json`'s `personas` map.

### Observable success and failures

`resolveSessionCwd` answers `undefined` for a missing or non-directory path; `forgetMissingSessions` never throws (a failure logs and returns `0`) and refuses an empty live id list. The active-session pointer starts `null` until a session route binds one.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section covers how the helpers are laid out; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

This package is pure data and small helpers. Nothing here imports the dsh host or touches the session log, so importing it costs nothing while the host is down. The cleanup helper reads and writes `config.json` through `@lucky/settings/store.js` only when it finds a stale binding.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The barrel: contract, token, cwd, binding-cleanup and active-pointer exports |
| [`src/types.ts`](src/types.ts) | The shared data contract: `SessionConfigSchema`, the renderer-facing message/list/stats shapes and `estimateTokens` |
| [`src/token.ts`](src/token.ts) | BPE token counting plus gpt-tokenizer's message-aware counter |
| [`src/cwd.ts`](src/cwd.ts) | `resolveSessionCwd` — the working-directory resolver a session pin uses |
| [`src/bindings.ts`](src/bindings.ts) | `pruneSessionKeys` and `forgetMissingSessions` — the session-keyed `config.json` sweep |
| [`src/active.ts`](src/active.ts) | The process-wide active-session pointer |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the helpers are not enough:

- [session domain map](../README.md) — the family this package belongs to.
- [dsh-core package](../../dsh/core/README.md) — the engine adapter that owns the session log facade, read models and stats for dsh.
- [agent contract package](../../agent/contract/README.md) — the `AgentSessionConsoleService` seam the console routes read.
- [Monorepo guide](../../../CLAUDE.md) — the on-disk layout, including which stores live under the dsh home and which under `~/.lucky/`.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The shapes here describe what the console and the session panel render; the prompt a turn receives is assembled by the dsh-side plugins.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the package needs special care. They are current package constraints, not a task backlog.

- **No lifecycle facade** — create/read/list/patch/delete, transcripts and stats live behind `AgentSessionConsoleService` in the agent adapter (`@lucky/dsh-core` for dsh); this package carries only the shared shapes and helpers.
- **Binding cleanup needs a real keep-set** — `forgetMissingSessions` and `pruneSessionKeys` are explicit sweeps; an empty keep-set is refused on purpose.
- **The active pointer is process state** — it resets to `null` on every backend start until a session route binds one.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Keep this package dependency-light: it is imported by both the backend and browser-side code, so nothing here may reach into the dsh host, `node:fs` or a Node-only dependency. The dsh-specific reads and writes belong in `@lucky/dsh-core`.

</details>
