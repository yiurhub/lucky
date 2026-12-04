---
description: "The lucky backend's process bring-up: one init entry both the serve path and the HTTP server call, the phased hot-load driver, the mtime read cache and the persisted agent store."
kind: "package-reference"
---

# @lucky/bootstrap

English | [中文](README.zh.md)

## Summary

Use this package to start the lucky backend process and to share the process-wide state every other backend package reads: the boot state machine, the read cache and the persisted agent store. `initCoreServices()` is the single entry both `apps/server/src/index.ts` and the HTTP server call; it installs the process log sink and runs one synchronous init pass, then registers the hot-load phases (`live2d`, `knowledge`, `skills`, `agent`, `plugins`) and fires them so the HTTP listener can bind before any of them settles. The `agent` phase is load-bearing — its failure exits the process. It also owns the mtime-keyed read cache the read-heavy routes wrap their loaders in. It includes no agent loop, no routes and no model calls: those live in the capability packages it drives.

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

Call `initCoreServices()` once from the process entry. Everything after that is either a read of the state machine or a subscription to the bus; the phases below run on their own.

### When to choose it

Use it when you are the process entry point, or when you need one of the pieces of process-wide state (boot state, read cache, persisted agent defs). Do not add entry-point-specific init beside it: both entries call the same `initCoreServices()`, and a second init path is how the phase list ends up running twice in one process. A package that only needs a cached read or an event name should import the subpath it wants rather than reaching for a boot entry.

### What @lucky/bootstrap gives you

- **One init entry.** `initCoreServices()` installs the process log sink and awaits `setup()`. `setup()` awaits `initOnce()` and the persisted-agent reattach, then registers every phase and fires them, returning without awaiting them.
- **The boot state machine.** `getBootState()` / `onBootState(fn)` expose `{ status, startedAt, finishedAt, phases, message }`; `registerPhase` / `markPhaseRunning` / `markPhaseReady` / `markPhaseFailed` drive it; `awaitAllPhases(timeoutMs = 60_000)` blocks until no phase is `pending`. `tryClaimCore()` is the idempotency latch and `isCoreInitialised()` its read side.
- **The one-time init.** `initOnce()` (latch-guarded, returns `false` when another caller already ran it) loads `~/.lucky/.env` before config so `${VAR}` references expand, loads and validates `config.json`, initialises the permission store, hydrates the persisted mode and flips the loaded gate. `initAndWait()` runs it and then `awaitAllPhases()`, returning `0` or `1` for a CLI to pass to `process.exit()`.
- **The read cache.** `cachedJson(key, file, loader)`, `cachedByMtimes(key, files, loader)`, `cachedJsonString(key, files, loader)` (pre-serialised, so a route can `c.body(str, …)` and skip Hono's per-response `JSON.stringify`), `cachedByKey(key, loader)` for a key that carries its own change signal, plus `invalidate(key)` and `clearCache()`.
- **The persisted agent store.** `AgentDef`, `listAgentDefs()` (directory-mtime memoised), `hydrateAgentFromDef()`, `writeAgent()`, `deleteAgentFile()`, `invalidateAgentStore()`, `markLoaded()` / `isLoaded()`.

### Observable success and failures

The HTTP listener binds and the ready line prints while phases are still settling; the boot flips to `ready` when the last phase leaves `pending`. The `agent` phase is the exception to every soft rule: a boot failure marks the boot failed, logs, and exits the process after 100 ms (no degraded mode — no host means no tools, no providers, no turns). A failure in `live2d`, `knowledge`, `skills` or `plugins` logs a warning and marks that phase failed while the process keeps serving.

`initOnce()` is idempotent: the first caller wins and later ones get `false`. `cachedByMtimes` treats an all-zero mtime row (no files exist yet) as an unconditional miss so the first write lands, and a `2_000` ms TTL bounds every mtime-keyed entry (`cachedByKey` opts out — its key is its own change signal), so a change the mtime signal misses (in-place rewrite, an SQLite WAL checkpoint that leaves the main `.db` mtime untouched) re-reads within about two seconds.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Two things are deliberately process-global and are the reason this package exists at all: the boot state (one machine, one latch, observable) and the bus (one emitter, every producer through `dispatch`). Everything else is a phase — a named unit of async warm-up whose failure policy is chosen at registration, not inside the phase.

The phases are registered up-front, before any of them is fired, so a consumer that awaits the whole set sees the complete list even on the first frame. Each phase runs fire-and-forget through a wrapper that marks it running, then ready or failed; nothing awaits them, which is what lets the socket bind first. A third, independent watcher subscribes to the state machine and flips the boot to ready when every phase has settled.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `initCoreServices()` — the process log sink plus `setup()`, with the state-machine re-exports |
| [`src/setup.ts`](src/setup.ts) | The phase list, the fire-and-forget driver, the ready watcher, the persisted-agent reattach, and the dsh boot hook (`bootDshRuntime`) |
| [`src/init.ts`](src/init.ts) | `initOnce()` (dotenv → config → permissions → mode → loaded gate) and `initAndWait()` |
| [`src/state.ts`](src/state.ts) | The boot state machine: `BootState`, the phase records, the marks, the core latch, `awaitAllPhases()` |
| [`src/cache.ts`](src/cache.ts) | The mtime-keyed LRU (256 entries, 2 s TTL floor) and the four loader wrappers |
| [`src/agent-store.ts`](src/agent-store.ts) | `~/.lucky/agents/<name>.json` — read, write, delete, legacy-field hydration into the session facade |

### The dsh boot hook

`setup()` does not inline the post-boot wiring. `startAgentRuntime({ bootHook: bootAgentRuntime })` boots the configured engine (dsh by default), so the supervisor re-runs the same wiring after a restart: the default `main` session, the provider-store bridge, the retired effort-domain migration, the `luckyAgentBridge` the gateway plugin resolves per platform message (published by `@lucky/dsh-core/gateway-bridge.js`), and the external MCP tool load. The hook ends with the MCP load because it populates `ctx.tools`, which the first turn binds.

### The cache's invalidation signal

`cachedByMtimes` stats every keyed file and compares the mtime row against the cached one; equal rows hit, and everything else — a differing row, an all-zero row, an expired TTL — re-runs the loader. The TTL is the floor, not the primary signal: mtime gives sub-100 ms invalidation when it works, and the TTL keeps a missed mtime from freezing an entry forever.

### The bus across build identities

The bus lives in `@lucky/events`, not here: the same module is loaded from more than one build (the backend from source under tsx, the plugins from their built libs), so its instance lives on `Symbol.for('lucky.eventBus')` rather than in module scope — a plugin-fired `skill:suggest` reaches the source-side WebSocket subscriber in dev as well as in a packaged install.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [boot/ domain README](../README.md) — the command head that boots a dsh profile instead of lucky's own service.
- [@lucky/boot-cli](../cli/README.md) — the `lucky` launcher: no lucky service boots on that path, so nothing here runs.
- [@lucky/dsh-core](../../dsh/core/README.md) — the default engine adapter the `agent` phase boots and supervises.
- [@lucky/api-server](../../api/server/README.md) — the HTTP server that calls `initCoreServices()` and wraps its read handlers in the cache.
- [@lucky/events](../../util/events/src/index.ts) — the same bus module the WebSocket bridge subscribes to.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The dsh boot hook installs the session/provider/gateway wiring a turn needs, but contributes no prompt section, tool, or message of its own.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The phases are fire-and-forget** — no consumer can await "the process is warm" except through `awaitAllPhases()` on the state machine, and a phase that fails soft leaves a runtime that is serving but partially warm.
- **Failure policy is fixed per phase** — the `agent` phase exits and every other phase warns; there is no third policy and no per-phase retry.
- **The cache is process-local and keyed by path mtimes** — two processes over one `~/.lucky` do not invalidate each other, and the 2 s TTL is the only bound on how long a missed mtime can serve stale data.
- **The state machine holds no history** — `getBootState()` returns the live object, so a subscriber that arrives after a phase settled sees only its final status, never the transition.
- **The barrel is the only entry that is not a subpath** — `src/index.ts` exports `initCoreServices()` plus the state-machine marks; the cache, the agent store and the phase driver are reached as subpaths (`@lucky/bootstrap/cache.js`, `@lucky/bootstrap/agent-store.js`).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The phase list is the one thing here that changes as capability packages land: a new warm-up belongs in the `phases` array in `setup.ts`, registered synchronously, with its failure policy chosen deliberately.

</details>
