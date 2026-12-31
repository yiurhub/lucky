---
description: "Lucky's embedded dsh runtime: the in-process boot and supervision of the user's own dsh web profile, the turn driver that runs turns on dsh's agent layer, and the filesystem and credential seams — for backend and plugin authors."
kind: "package-reference"
---

# @lucky/dsh-core

English | [中文](README.zh.md)

## Summary

Use this package to host dsh inside the lucky backend process. `startDshHost()` boots the user's own dsh web profile through the official launcher with `plugins/lucky-bundle/cordis.patch.yml` as a `--patch` overlay — never a lucky profile layer on disk — and hands back a live cordis `Context`; `invoke()` drives a turn on that tree's native agent layer; `read.ts` folds the dsh session log back into the client's message shape; `fs.ts` and `credentials.ts` are the seams the tool and settings layers write through. The same module supervises the tree, because nothing inside it can watch it. It includes no HTTP routes, no tool declarations and no prompt sections: the RPC handlers call it, tools are dsh plugins.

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

The host is booted once, from `@lucky/bootstrap`'s `agent` phase, and every other consumer reads it afterwards.

### When to choose it

Use it when you need the live dsh context, a turn, or a seam over dsh's own services. Do not boot a second host, and do not reach into `$DSH_HOME` yourself: this package owns the one boot path, the one supervision policy and the one place a dsh-side cache is dropped between trees. A consumer that only needs to know whether the tree is up should read `isDshHostReady()` rather than awaiting a context.

### What dsh-core gives you

- **Host lifecycle.** `startDshHost()` (idempotent — repeated calls share one promise), `stopDshHost()`, `restartDshHost()`, `getDshContext()`, `isDshHostReady()`, `getDshHostState()`, and `setDshBootHook(fn)` for the post-boot installs a reboot must re-run.
- **Turns.** `invoke(prompt, opts)` returns the assistant text or an `AsyncGenerator<IResponseMessage>` of wire frames. `opts` carries `sessionId`, `streaming`, `unattended`, `chat`, `awaitParks`, `signal`, `system`, `images` / `files`, `cwd`, and the `resume` / `continue` verdict pair for a parked turn. `ensureDshAgent()`, `disposeDshTwin()` / `disposeDshTwinAwaited()`, `resolvePark()`, `isChatDrivenSession()`, `getDshSession()`, `attachWorkspace()` and `resetDshRuntimeState()` are the rest of the surface.
- **Gateway bridge.** `provideGatewayBridge(ctx)` publishes the `agentBridge` the gateway plugin resolves per platform message: session create/bind through the engine, a turn through `invoke`, activity through `ctx.sessionQuery`, and the settled reply via `dshSurfaceMessages()` / `dshTranscriptMessages()`. It is the dsh implementation of `GatewayHostPort`, called by the `@lucky/dsh-gateway` plugin on apply.
- **Session reads.** `loadDshSurface()`, `loadDshRawLog()`, `dshSessionLog()`, `dshSessionViews()`, `dshSurfaceMessages()`, `dshTranscriptMessages()`, `dshTrajectoryKinds()`, `dshFirstUserPrompt()`, `dshLogVersion()` and `invalidateDshReads()`.
- **The filesystem seam.** `readFile()` / `writeFile()` / `getFileSize()` for the tool layer (read windows, token caps, binary rejection, CRLF-safe line edits, unified diffs), plus the raw seam primitives `seamResolve`, `seamStat`, `seamReadBytesAt`, `seamReadTextAt`, `seamWrite`, `seamEditGuard`, `seamWriteGuarded`, `hasFsSeam()` and the `SeamFsError` / `seamErrorCode()` taxonomy.
- **Credentials.** `setStoredCredential()` and `describeStoredCredential()` over the host's credential store — config carries the reference name only.
- **Agent layer updates.** `updates.ts` implements `AgentUpdateProvider` for dsh: `check` reads the `@deepseek-ai/dsh` npm release line (channel-aware), `prepare` resolves the configured npm registry (env, then `.npmrc`), walks the target release's `@deepseek-ai` dependency graph (including packages new in that release) with bounded concurrency and transient connect/read retries, reports per-package download progress through `onProgress`, and stages them into `~/.lucky/agent-updates/dsh/<version>/node_modules`, and `apply` activates it via `active.json`. The backend's `--import` preload (`apps/cli/src/agent-overlay.ts`) resolves newer staged `@deepseek-ai/*` packages ahead of the bundled closure while other bare imports from overlay packages fall back to the bundled closure so shared modules keep one identity; a stale overlay is ignored.
- **Command head.** `cli-head.ts` runs dsh's own `runCli` (`@deepseek-ai/dsh/lib/bin.js`) under the `lucky` name, injecting the application-owned profile (`loadProfile('lucky', name, appPackageJson())`, reset via dsh's `initializeProfileFromDefault` on `--from-default-profile`) as `resolvedProfile` so rows resolve from lucky's installed closure; `lucky -V/--version` keeps lucky's package version.
- **One ctx service, provided on the booted tree.** `dshSupervisor` (`{ restart(), state() }`), so another plugin row on that tree can ask for a restart without importing this package.

### Observable success and failures

Boot is loud. A profile that fails to load, a `webServer` that never allocates a port, or a throwing boot hook rejects `startDshHost()`, which clears `cachedHost` and leaves `isDshHostReady()` false; `@lucky/bootstrap` turns that into a process exit. Before booting, a stale `$DSH_HOME/profiles/node_modules.lock` whose recorded pid no longer exists is removed — dsh treats orphan recovery as an operator action, and a killed holder would otherwise time out every later boot.

After boot, liveness is a TCP connect to the host's own port every 5 s. Three consecutive misses ask for a restart; a restart disposes the tree, drops lucky's dsh-side caches (`resetDshRuntimeState()`) and boots again, then re-runs the boot hook. A successful boot clears the miss and attempt counters and bumps `generation`. After three failed restarts the watchdog stands down: it sets `armed` false and logs, leaving the host down and lucky serving — `dsh.info` (RPC) reports it, and an explicit restart resets the budget.

A down host is a normal, reported state for callers: `getDshContext()` throws `dsh host not started — call startDshHost() first`, `ensureDshAgent()` returns `null`, and `invoke()` throws `dsh host not started`.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Three decisions shape the package. First, the host is reached through dsh's own launcher (`runProfile`, the module the `dsh` binary itself boots) rather than a lucky-side boot, with lucky's rows arriving as an official `--patch` overlay — so dsh's profile model, module healing and patch semantics all stay upstream's. Second, the booted context and the supervision counters live on a `Symbol.for` global: the backend loads this module twice (from source under tsx, and from its built lib for the plugin side), and both instances must agree on which tree is up. Third, the module supervises its own tree, because a cordis effect is unregistered before the root emits the status change that would report its own disposal — a listener inside the tree can never observe the tree's death.

Turns are native: lucky has no loop. `invoke()` resolves a session through `ctx.agents`, admits images and files through the attachment store, gates a `/`-prefixed line through the dsh command registry (an off-model execution that never opens a turn), then steers or follows up. The wire frames the chat RPC publishes are derived rather than emitted — `installFirehose` taps `session/event` for the settled frames and `agent/assistant-stream` for live deltas.

### Source map

| File | Role |
|---|---|
| [`src/host.ts`](src/host.ts) | Boot, supervision and the `Symbol.for` runtime global: `startDshHost`, `stopDshHost`, `restartDshHost`, the orphan heal-lock recovery, the boot hook, and the `dshSupervisor` provide |
| [`src/cli-head.ts`](src/cli-head.ts) | The dsh command head: `launcherProfile` scans the launcher flag region for the profile anchor, `runHead` hands the invocation to dsh's `runCli` with the lazy `resolvedProfile` |
| [`tests/cli-head.spec.ts`](tests/cli-head.spec.ts) | The vitest spec for the launcher profile scan |
| [`src/watchdog.ts`](src/watchdog.ts) | The liveness policy alone — probe cadence, miss threshold, restart budget, and the pure `probeStep()` transition |
| [`tests/watchdog.spec.ts`](tests/watchdog.spec.ts) | The vitest spec for the give-up rule (`pnpm test`) |
| [`src/loop.ts`](src/loop.ts) | The turn driver: agent establishment, the firehose taps, the answerer waterfalls, `invoke`, parks, and the per-session runtime maps |
| [`src/read.ts`](src/read.ts) | The dsh log → read-model folds (surface, transcript, trajectory kinds) and the change signal callers key caches off |
| [`src/fs.ts`](src/fs.ts) | The `ctx.fs` seam plus the model-facing read/write presentation, with the direct `node:fs` path as the no-host fallback |
| [`src/credentials.ts`](src/credentials.ts) | Credential-seam reads and writes, with the Windows rename-race retry |

### Boot, identity, and the auth URL

The boot heals lucky's own package closure into the shared profile fallback before calling `runProfile`, so overlay rows that resolve `@lucky/*` find them; `runProfile` heals the dsh side itself. The patch path is found by walking up to four levels from the app package for `plugins/lucky-bundle/cordis.patch.yml` — the workspace root in dev, the app directory in the packaged backend. No `--port` is passed, so dsh web's own default applies and the host keeps a stable port across restarts.

`up` is set as soon as the tree's context is usable and the runtime published; `state.ready` is the narrower fact and is set only after the boot hook finishes. The distinction matters: the boot installs resolve the host through `getDshContext()`, so awaiting the ready flag from inside them would deadlock the boot against itself. The tokened `authUrl` is minted per boot through the host's `connection` service — a rebooting tree answers a new URL, and the surface that follows `generation` reloads onto it.

### The turn's park claim

A park is claimed per turn, not per session. `installAnswerers` prepends an approval answerer and an ask answerer to the dsh waterfalls; both first check whether the session's *current* turn is one lucky's interactive chat surface is driving. If it is, the request parks on the frontend's verdict and the frames carry the dsh facts straight through; if not, the answerer calls `next()` and the turn keeps dsh's own chain (the inline card, the composed rule answerers). The claim is dropped on `turn/end`, so the same session can be driven from either surface turn by turn. Unattended drivers never park at all — they set the session's approval policy to `never` at establishment.

Lucky's allow/deny rules sit below that guard and above the park: a deny rule rejects without showing a window, an allow rule (written by an earlier "allow always" verdict) grants without showing one, and a session-scoped acceptance persists the rule the next matching call is claimed by.

### The filesystem seam

Every write goes through dsh's intent waterfall and observation policy, with the session's dsh twin as the observation owner — so a lucky-driven turn and a dsh-native turn of the same session share one observed-state map, and the read-before-write and stale-version guards mean the same thing on both. Reads stay lucky-side: raw bytes come back from the provider and decoding, binary rejection and the read window are applied here. When the host is not up the module falls back to a direct `node:fs` path and logs that once per process, which is what keeps hostless command mode functional.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [dsh/ domain README](../README.md) — the family this package is the whole of.
- [@lucky/bootstrap](../../boot/bootstrap/README.md) — the `dsh` phase that calls `setDshBootHook` and `startDshHost`.
- [@lucky/api-server](../../api/server/README.md) — the provider server that consumes the host, the turns and the session reads.
- [@lucky/agent](../../core/agent/src/index.ts) — the compatibility barrel that re-exports `invoke` and the registry for the agent-facing RPC handlers.
- [lucky-bundle patch manifest](../../../plugins/lucky-bundle/cordis.patch.yml) — the composition rows this host boots with.
- dsh source (`@deepseek-ai/dsh-*` under `node_modules`) — the ground truth for every seam this package consumes.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly: this package drives every model call and derives the frames a client renders, but it contributes no prompt section, no tool and no catalog row of its own. The prompt a turn sees is assembled by the host's composed tree (the persona, knowledge, memory and skill rows) plus dsh's own tool catalog.

#### KV Cache effect

No direct effect. The turn is one user message into the session's existing log, so the prefix a provider caches is the one the previous turn left.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Restart is all-or-nothing** — a reboot disposes the whole tree and re-runs the boot hook; there is no way to reload one row, and every dsh-side lucky cache is dropped with it.
- **Liveness is a port probe** — the watchdog trusts a TCP connect to the web server's port, so a tree whose fibers are wedged but whose socket still accepts reads as alive; nothing richer is observable without reading dsh's internals.
- **Giving up is terminal until asked again** — after the third failed restart the watchdog stands down and nothing retries; only `restartDshHost()` (the `dsh.restart` RPC, the service, or the console) puts the budget back.
- **`generation` is process-local** — it counts boots within one backend process, so a client that caches frames across a backend restart cannot tell the new process's first tree from the old one's.
- **The patch overlay must be findable** — the walk is bounded at four levels above the app package; a layout deeper than that throws at boot rather than assembling rows lazily.
- **Two boot entries, one host** — `startDshHost()` is idempotent per process, but a second lucky process against the same `$DSH_HOME` boots its own tree; the profile lock and heal are shared, the host is not.
- **Parks only reach the window for chat-driven turns** — a turn driven from dsh's own UI or by an unattended driver deliberately keeps dsh's answerer chain, so a frontend that expects every approval in its own window will miss those.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The double-load (`Symbol.for`) arrangement is the thing most likely to surprise a new maintainer: module-level state added to `host.ts` or `loop.ts` that is *not* on the global will silently differ between the source-loaded copy and the built-lib copy, which shows up as a check that no-ops when driven through a plugin. A supervisor-driven restart disposes the tree rather than re-running only the boot hook: a half-disposed tree is not a state anything inside dsh can report cleanly.

</details>
