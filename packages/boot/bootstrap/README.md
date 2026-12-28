---
description: "The lucky backend's process bring-up: the single init entry both the serve path and the HTTP server call, the phased hot-load driver, the boot state machine and the persisted agent store."
kind: "package-reference"
---

# @lucky/bootstrap

English | [中文](README.zh.md)

## Summary

Use this package to start the lucky backend process and to share the process-wide boot state every other backend package reads: the boot state machine, the health facts and the persisted agent store. `initCoreServices()` is the single entry both `apps/cli/src/bin.ts` and the HTTP server call: it installs the process log sink and awaits `setup()`, which runs the one-time init (dotenv, config, permission store, default agent registration, persisted-agent re-attach), registers the hot-load phases (`live2d`, `knowledge`, `agent`) and fires them so the HTTP listener can bind before any of them settles. The `agent` phase is load-bearing — it boots the configured agent runtime with lucky's boot hook and exits the process on failure. It includes no agent loop, no RPC handler and no model calls: those live in the capability packages it drives.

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

Use it when you are the process entry point, or when you need one of the pieces of process-wide state (boot state, health facts, persisted agent defs). Do not add entry-point-specific init beside it: both entries call the same `initCoreServices()`, and a second init path is how the phase list ends up running twice in one process.

### What @lucky/bootstrap gives you

- **One init entry.** `initCoreServices()` installs the process log sink and awaits `setup()`. `setup()` awaits `initOnce()` and the persisted-agent re-attach, registers every phase, spawns them without awaiting, and returns.
- **The boot state machine.** `getBootState()` / `onBootState(fn)` expose `{ status, startedAt, finishedAt, phases, message }`; `registerPhase` / `markPhaseRunning` / `markPhaseReady` / `markPhaseFailed` drive it; `awaitAllPhases(timeoutMs = 60_000)` blocks until no phase is `pending`. `tryClaimCore()` is the idempotency latch and `isCoreInitialised()` its read side. `healthFacts()` projects the boot state and agent host phase for `/health` and the `gateway.ready` frame.
- **The one-time init.** `initOnce()` (latch-guarded, returns `false` when another caller already ran it) loads `~/.lucky/.env` before config so `${VAR}` references expand, loads and validates `config.json`, and initialises the permission store. `initAndWait()` runs it and then `awaitAllPhases()`, returning `0` or `1` for a CLI to pass to `process.exit()`.
- **The agent runtime hook.** `setup()` hands `bootAgentRuntime` to the configured adapter (`startAgentRuntime({ bootHook })`); after every boot — and every supervised host restart — the hook ensures the default `main` session unless it was deleted, sweeps session-keyed config bindings and notes against the authoritative session id list, bootstraps the provider bridge (`initProvidersBridge`), prewarms the session list/views/stats and persona list, seeds the default skills and warms the skill catalog, and applies a launch `DSH_PERMISSION_MODE` to existing and newly created sessions.
- **The persisted agent store.** `AgentDef`, `listAgentDefs()` (directory-mtime memoised), `writeAgent()`, `deleteAgentFile()` and `isSafeAgentName()` — one file per agent at `~/.lucky/agents/<name>.json`. Names are single path segments: `writeAgent` and `deleteAgentFile` refuse anything else.

### Observable success and failures

The HTTP listener binds and the ready line prints while phases are still settling; the boot flips to `ready` when the last phase leaves `pending`. The `agent` phase is the exception to every soft rule: a boot failure marks the boot failed, logs, and exits the process after 100 ms (no degraded mode — no host means no tools, no providers, no turns). A failure in `live2d` or `knowledge` logs a warning and marks that phase failed while the process keeps serving.

`initOnce()` is idempotent: the first caller wins and later ones get `false`. `initAndWait()` returns `1` when the boot state is `failed` and `0` otherwise.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Two things are deliberately process-global and are the reason this package exists at all: the boot state (one machine, one latch, observable) and the persisted agent store. Everything else is a phase — a named unit of async warm-up whose failure policy is chosen at registration, not inside the phase.

The phases are registered up-front, before any of them is fired, so a consumer that awaits the whole set sees the complete list even on the first frame. Each phase runs fire-and-forget through a wrapper that marks it running, then ready or failed; nothing awaits them, which is what lets the socket bind first. A state-machine observer flips the boot to ready when every phase has settled.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `initCoreServices()` — the process log sink plus `setup()`, with the state-machine and health-facts re-exports |
| [`src/setup.ts`](src/setup.ts) | The phase list, the fire-and-forget driver, the ready watcher, the persisted-agent reattach and the dsh boot hook (`bootAgentRuntime`) |
| [`src/init.ts`](src/init.ts) | `initOnce()` (dotenv → config → permissions) and `initAndWait()` |
| [`src/state.ts`](src/state.ts) | The boot state machine: `BootState`, the phase records, the marks, the core latch, `awaitAllPhases()` |
| [`src/health.ts`](src/health.ts) | `healthFacts()` — the boot/host facts `/health` and the event socket report |
| [`src/agent-store.ts`](src/agent-store.ts) | `~/.lucky/agents/<name>.json` — read, write, delete and the safe-name guard |

### The dsh boot hook

`setup()` does not inline the post-boot wiring. `startAgentRuntime({ bootHook: bootAgentRuntime })` boots the configured engine (dsh by default), so the supervisor re-runs the same wiring after a restart. The hook creates the default `main` session when it is neither archived nor already deleted, reads the authoritative session id list while the host is up (before the runtime reports its `ready` latch), prunes config bindings (`forgetMissingSessions`) and session notes (`pruneSessionNotes`) of sessions that no longer exist, bridges the provider store (`initProvidersBridge`), warms the session console and persona list, seeds and prewarms the skill catalog through `ctx.skillStore`, and applies the launch permission mode to current and newly created sessions. The inbound gateway bridge and the MCP status relay belong to their own plugins.

### The bus across build identities

The bus lives in `@lucky/events`, not here: the same module is loaded from more than one build (the backend from source under tsx, the plugins from their built libs), so its instance lives on `Symbol.for('lucky.eventBus')` rather than in module scope — a plugin-fired `skill:suggest` reaches the source-side WebSocket subscriber in dev as well as in a packaged install.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [boot/ domain README](../README.md) — the command head that boots a dsh profile instead of lucky's own service.
- [@lucky/boot-cli](../cli/README.md) — the `lucky` launcher: no lucky service boots on that path, so nothing here runs.
- [@lucky/dsh-core](../../dsh/core/README.md) — the default engine adapter the `agent` phase boots and supervises.
- [@lucky/api-server](../../api/server/README.md) — the provider server that calls `initCoreServices()`.
- [@lucky/events](../../util/events/src/index.ts) — the same bus module the WebSocket bridge subscribes to.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The dsh boot hook installs the session/provider/skill wiring a turn needs, but contributes no prompt section, tool, or message of its own.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The phases are fire-and-forget** — no consumer can await "the process is warm" except through `awaitAllPhases()` on the state machine, and a phase that fails soft leaves a runtime that is serving but partially warm.
- **Failure policy is fixed per phase** — the `agent` phase exits and every other phase warns; there is no third policy and no per-phase retry.
- **The state machine holds no history** — `getBootState()` returns the live object, so a subscriber that arrives after a phase settled sees only its final status, never the transition.
- **Agent names are one path segment** — persisted defs live at `~/.lucky/agents/<name>.json`, so `writeAgent` and `deleteAgentFile` reject separators, dots-only names, trailing dots and reserved filename characters.
- **The barrel is the only entry that is not a subpath** — `src/index.ts` exports `initCoreServices()` plus the state-machine marks; the agent store and the phase driver are reached as subpaths (`@lucky/bootstrap/agent-store.js`).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The phase list is the one thing here that changes as capability packages land: a new warm-up belongs in the `phases` array in `setup.ts`, registered synchronously, with its failure policy chosen deliberately.

</details>
