---
description: "The session surface of the lucky backend — lifecycle over dsh's session log, the transcript readers routes serve, aggregate stats, and the session data contract and token counter the API and the desktop share."
kind: "package-reference"
---

# @lucky/session

English | [中文](README.zh.md)

## Summary

Use `@lucky/session` whenever a module reads or mutates a conversation. It gives you the lifecycle facade over dsh's session log (create, read, list, patch, delete, reset, title, model, effort, working directory), the transcript readers the session routes and the console serve, aggregate stats and the bound model's effort vocabulary, and the pure-data contract every tree imports instead of keeping a mirror: the zod `SessionConfig` schema, the renderer-facing `SessionMessage` / `SessionListItem` / `MessagePage` shapes, dsh's trajectory-kind vocabulary, and the BPE token counter. It owns no store of its own — the log is dsh's and lives under the dsh home; the fields the log cannot carry ride `config.json` maps — and it exposes no HTTP surface.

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

Import it by name from the session and chat routes, bootstrap, the persona service, the dsh driver and the client runtime. Subpath imports (`@lucky/session/config.js`) reach a module directly; the barrel reaches the route-facing set.

### When to choose it

Use it when a module needs a session's metadata, its transcript, its stats or its shapes. It is not the place to touch the underlying log: session persistence, the live session store and the model-selection mechanism are dsh's, and this package only drives them through their own APIs. A consumer that needs the log's raw events should read `@lucky/dsh-core`'s read models instead.

### What session gives you

- **Lifecycle.** `createSession` (idempotent — a re-create returns the existing config without clobbering `createdAt`), `getSession`, `getOrCreateSession`, `listSessions`, `patchSession`, `deleteSession(id, caller)`, `resetSession`, `setSessionTitle`, `setSessionModel`, `setSessionEffort`, `setSessionCwd` / `getSessionCwd` / `clearSessionCwd`, `isDeleted`, and `invalidateCacheFor`. `splitModelId` and `resolveSessionCwd` on `config.js` are the two helpers consumers import directly — the dsh driver splits a model id, the config route resolves a working directory.
- **Transcripts.** `loadFullMessages` (the current surface — the post-replacement view), `loadAllHistoricalMessages` (the append-origin transcript, whose usage rides the assistant rows and is therefore immutable across compaction), `loadArchivedMessages` and `loadArchivedMessagePage` (cursor- or anchor-paged windows), `sliceMessagePage` (the shared paging rule), `getFirstUserPrompt` (one transcript read), and `cachedFirstPrompt` — the list/boot-warm title fallback that keeps a non-empty first prompt for the process lifetime and is dropped by `invalidateCacheFor` (`forgetFirstPrompt`).
- **Stats.** `computeSessionStats` (dsh's own projections — cumulative provider-reported token usage, context pressure and the trajectory-kind counts — plus a cost derived from the model's cost table), `sessionReasoning` (the bound model's dsh effort ids and its resolved default), and `aggregateUsage` on `stats.js` (sums every assistant row's usage fields).
- **The contract.** `SessionConfigSchema` / `SessionConfig`, `SessionMessage`, `SessionAttachment`, `SessionStats`, `TrajectoryKind`, `MessagePage`, `SessionListItem`, and `estimateTokens`; `countTokens`, `countTokensAll` and gpt-tokenizer's own `gptCountTokens` from `token.js`.
- **The active-session pointer.** `setActiveSession`, `getActiveSession`, `getActiveSessionId` — a module singleton the routes flip so an optional session id can default to the one the user was last on.
- **Subpath-only modules.** `ids.js` (canonical message id and role derivation), `read-state.js` (the post-compact fast-resume tracker), `selection.js` (the `modelSelection` fold), `effort-migration.js` (the retired effort domain's one-shot migration), and `sessions.js` (a compatibility shim re-exporting the barrel).

The log is the only metadata store, but it cannot carry every field a conversation row shows. What is durable lives in three places:

| Field | Durable home |
|---|---|
| `id`, `createdAt`, `cwd` | the dsh session log header |
| `title` | a `session/title` event in the log; a `null` title clears it through dsh's own refresh |
| `model`, `effort` | the log's `model/selection` / `request/header` records, folded by `selection.js`; written through dsh's `sessionController.selectModel` |
| `pinned`, `pinOrder`, `sortOrder`, `group`, `type`, `cli` | `config.json`'s `sessionMeta` map |
| the bound persona | `config.json`'s `personas` map |

### Observable success and failures

Reads never throw: an unreadable log or a down host yields `null` from `getSession` (and from `setSessionCwd`-style lookups), `[]` from `listSessions`, and empty transcripts from the message readers. Writes that the authority refuses return `false` — an unknown session id, an empty model id, a route or an effort level dsh declines, or a host-down write. `setSessionCwd` and `clearSessionCwd` are the two exceptions worth reading twice: the log header is immutable, so their booleans report whether the pin already matches (`clearSessionCwd` returns true when the session has no pin at all) rather than that anything was written. `createSession` binds a persona only when the persona directory exists, leaves an unknown id unbound, and pins a model only when the caller passed one — an empty model follows the global default through the providers registry. `deleteSession` returns `true` after archiving the session in dsh's workspace registry (the one-way step; its outcome is logged with the caller tag), disposing the live twin, dropping the `config.json` bindings, clearing gateway bindings pointed at it and invalidating the caches — every step after the archive is best-effort, so a `true` means "archived", not "every teardown succeeded".

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the facade reads and invalidates the log; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

One rule shapes the package: the dsh session log is the single metadata store, and anything the log cannot represent is a second-class field parked in a `config.json` map, addressed by the same session id. That is why there is no lucky-side session table to keep in sync and why the only writes that reach the log at all go through dsh's own APIs (`selectModel`, the title service, the session store's append/flush) rather than a hand-rolled event type — dsh's persistence refuses unknown record types on a cold read.

Reads are folds with a change signal. A per-session config is memoized on the log's version (the live twin's observation, else the persistence revision) and re-folded only when that moves; stats are cached on the same version plus the effective model id, because switching the global default changes the reasoning metadata without moving the log. Everything host-dependent sits behind a dynamic import of the host module, so importing this package costs nothing when the dsh host is down — it just answers `null`, `[]` and `false`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The barrel: the route-facing lifecycle, transcript, stats and pointer exports |
| [`src/types.ts`](src/types.ts) | The shared data contract: `SessionConfigSchema`, the renderer-facing message/list shapes and `estimateTokens` |
| [`src/token.ts`](src/token.ts) | BPE token counting over one string or a list, plus gpt-tokenizer's message-aware counter |
| [`src/config.ts`](src/config.ts) | The lifecycle facade: the log fold, the `config.json` maps, model/effort/title writes through dsh, listing, delete, reset, cache invalidation |
| [`src/messages.ts`](src/messages.ts) | Transcript readers, the paging rule, and the first-prompt derivation |
| [`src/stats.ts`](src/stats.ts) | Aggregate stats, the cost calculation, the effort vocabulary, and `aggregateUsage` |
| [`src/active.ts`](src/active.ts) | The process-wide active-session pointer |
| [`src/selection.ts`](src/selection.ts) | The standalone `modelSelection` fold — `pending` outranks `lastUsed` until a matching request consumes it |
| [`src/ids.ts`](src/ids.ts) | Canonical message id and role derivation (explicit id, else `tool:<id>`, else a content hash) |
| [`src/read-state.ts`](src/read-state.ts) | The post-compact fast-resume tracker: recorded paths, exclusions, and the pick rule |
| [`src/effort-migration.ts`](src/effort-migration.ts) | One-shot migration of the removed effort storage domain onto native request bindings |
| [`src/sessions.ts`](src/sessions.ts) | Compatibility shim re-exporting the barrel for callers of the older path |
| [`src/selection.selfcheck.mts`](src/selection.selfcheck.mts) | The `node:test` self-check for the selection fold (run with the server's `selfcheck` script) |

### The folds

`configFromLog` folds one log observation into a `SessionConfig`: the header supplies `id`, `createdAt` and `cwd`; the last `session/title` event supplies the title; the selection fold supplies model and effort; `config.json`'s `sessionMeta` supplies the list UI state; `updatedAt` is the last event's time. A live twin's in-memory `modelSelection` projection is overlaid when the tree still holds the session, so a pick made a moment ago is visible before the next flush.

`deleteSession` archives first because dsh's delete is a one-way workspace archive no surface reports: the log line naming the caller (`api:sessions`, `api:agent`, `gateway:reset`) is the only way a stranded archive can be attributed afterwards. `resetSession` deliberately keeps the log — the transcript is an audit log, not state — and drops only the caches.

### Caching and invalidation

Every fold is cached and no cache has a TTL. The config fold lives in a module-level memo keyed by session id and the log's change signal, and `listSessions` prunes that memo down to the sessions it just listed. Stats ride `@lucky/bootstrap/cache`'s LRU under a key that also carries the log version and the effective model id, so a moved log — or a switched default model, which changes nothing else — re-reads on its own. Invalidation is by exact key: `invalidateCacheFor(id)` drops the module memo, the session's historic LRU keys and the dsh-side read caches, and calling it after a write that bypasses this package is the caller's job.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the facade is not enough:

- [session domain map](../README.md) — the family this package belongs to.
- [dsh-core package](../../dsh/core/README.md) — the read models (`dshSessionLog`, `dshSessionViews`, the transcript folds) this facade is built on.
- [agent package](../../core/agent/README.md) — the turn entry that writes the turns these transcripts read back.
- [tools package](../../core/tools/README.md) — the contract behind the tool rows a transcript renders.
- [Monorepo guide](../../../CLAUDE.md) — the on-disk layout, including which stores live under the dsh home and which under `~/.lucky/`.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The shapes here describe what the console and the session panel render; the prompt a turn receives is assembled by the dsh-side plugins.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the facade needs special care. They are current package constraints, not a task backlog.

- **The log is append-only, so per-message mutation is not implemented** — `deleteSessionMessage`, `truncateSessionFromMessage` and `replaceSessionMessage` exist for their callers and always return `false`; dropping or rewriting a message is a surface replace, which is dsh's compaction transaction.
- **A session's working directory is fixed at creation** — it lives in the immutable log header (and drives dsh's workspace grouping), so `setSessionCwd` can only restate the creation binding; re-homing a session means creating a new one.
- **`resetSession` keeps the transcript** — it drops caches only; the conversation stays in the log by design.
- **Caching is invalidation-driven, not watched** — a writer that bypasses this package must call `invalidateCacheFor`, and a field change that moves neither the log version nor the effective model id (for stats) is not re-read.
- **Several modules are subpath-only** — `aggregateUsage`, `splitModelId`, `resolveSessionCwd`, `ids.js`, `read-state.js`, `selection.js` and `effort-migration.js` are not in the barrel, so a consumer must name the subpath.
- **`listSessions` hides rows** — archived sessions and subagent children are filtered out (dsh's own sidebar rule); a caller that needs them reads the persistence list directly.
- **Stats depend on reported usage** — `contextWindow`, `maxTokens` and `cost` come from the model's config and `cost` stays undefined until a provider reports usage, so a session with no completed call shows zeros rather than an error.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The package is mid-migration by construction: the transcript readers and the config fold are dsh-native, while the per-message mutation trio and parts of the read-state tracker are leftovers of the removed checkpoint store, kept so their callers compile. `src/sessions.ts` is a compatibility shim whose header comment still names a module layout that no longer exists.

</details>
