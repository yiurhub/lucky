---
description: "The agent-facing surface of the lucky backend — turn entry, live agent registry and chat wire frames — for maintainers wiring RPC handlers and bootstrap to dsh's native agent driver."
kind: "package-reference"
---

# @lucky/agent

English | [中文](README.zh.md)

## Summary

Use `@lucky/agent` when a module has to talk to agents without owning one. It gives you the turn entry every chat and gateway call goes through, the live registry of conversations that every agent-facing read uses, and the wire frames the `chat.send` RPC publishes over the `/api/events` WebSocket. It owns no loop and no engine: turns run on dsh's native agent driver, so most of what it exports is either a re-export of that driver or the loop-free core around it. It does not boot the dsh host itself, does not store session data, and does not gate permissions — those are `@lucky/dsh-core`, `@lucky/session` and dsh itself.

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

Import it by name from handlers, bootstrap and tools. The backend's `chat.send` RPC calls `invoke`, its `agents.list` RPC reads the registry, the health route reads the readiness pair and the capability RPC handlers reach `ensureAgent`; bootstrap registers the `main` agent; the client runtime imports `AgentListItem` and `AgentStatus` for the agent list, so the two sides stay field-compatible instead of keeping mirrors.

### When to choose it

Use it when you need the agent *surface*: start a turn, list or address agents, emit or consume a chat frame. Reach for `@lucky/dsh-core` instead when you need the driver itself — the host boot and readiness, the restart supervisor, the firehose, the session read models. Reach for `@lucky/session` when you need the session log and its metadata.

### What agent gives you

- **The turn entry.** `invoke(prompt, opts)` returns the assistant text as a `string`, or an `AsyncGenerator<IResponseMessage>` when the caller asked to stream. `InvokeOptions` carries `sessionId`, the `streaming` bit, `unattended` (the session's approval policy becomes `never`, so a gateway/skill/subagent turn never parks on a prompt nobody can answer), `chat` (whether this turn's parks belong to lucky's interactive surface; defaults to `!unattended`), `signal`, `cwd`, a headless `system` prefix, `images` admitted through dsh's attachment store, and the `resume`/`continue` pair that releases a parked turn. `ensureAgent(sid, opts)` establishes (restores, else creates) the session's native agent; `resolvePark(sid, verdict)` resolves a parked turn and returns whether one was waiting; `isChatDrivenSession(sid)` tells the two park destinations apart.
- **Readiness.** `isAgentInitialized()` and `agentReady()` are the same readiness flag as `@lucky/dsh-core`'s `isDshHostReady()`, and `startDshHost` is re-exported unchanged. `initAgent()` is an awaitable no-op: callers keep an init step before their first turn, but the native driver only needs the dsh host, which the `dsh` boot phase brings up.
- **The registry.** A module-level map of running agents keyed by name, with `registerAgent`, `unregisterAgent`, `getAgent` and `listAgents`. `listAgents()` is the wire order the `agents.list` RPC serves: `main` pinned to row 0, the rest by most recent activity. `AgentListItem` is that method's row, and `AgentRecord` is the runtime record behind it.
- **The wire contract.** `IResponseMessage` plus the payload types its `data` carries: `ContentData`, `ThinkingData`, `ThoughtData`, `IAskQuestion`, `IConfirmation`, `ToolGroupItem`/`ToolGroupItemStatus`, `PlanEntry`, `AcpTerminalOutputContent`, `FinishUsage`, `TipsData`, `AgentStatusData` — and `frameText(data)`, the prose drain for a `content` frame: a bare string, `{content}`, or a dsh part list whose only prose is its text blocks (reasoning and tool blocks belong to their own surfaces).

The registry holds the live conversation records; `customTitle` mirrors a dsh `session/title` log event, while `description`, `status`, `parentName` and the timestamps are runtime-only.

### Observable success and failures

An unregistered name never throws: `getAgent` returns `undefined` and `listAgents` simply omits it. `resolvePark` returns `false` when the session has nothing parked.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the surface is wired; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

The package is the compatibility layer left when lucky's own agent loop was removed with the dsh integration. Two shapes of module live here and nothing else: contract-delegating turn helpers (`invoke`, `ensureAgent`, `resolvePark`, `isChatDrivenSession`, all through `@lucky/agent-runtime`) and loop-free state that never needed a loop (the registry, the wire contract). The registry is a module-level map rather than a service because its readers — the RPC handlers and bootstrap — all live in the same process and none of them can be reached by a plugin.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The barrel: driver re-exports, readiness aliases, the `initAgent` no-op, `agentReady`, `evaluateToolApproval`, and `export *` of the three core modules below |
| [`src/registry.ts`](src/registry.ts) | The live agent registry: `AgentRecord`, `AgentListItem`, the mutators and the wire ordering |
| [`src/state.ts`](src/state.ts) | `DEFAULT_SESSION` |
| [`src/wire.ts`](src/wire.ts) | The `IResponseMessage` envelope, every payload type its `data` carries, and `frameText` (the prose drain for a content frame) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the surface is not enough:

- [dsh-core package](../../dsh/core/README.md) — the driver this surface wraps: the host boot, the firehose and the session read models.
- [Core group map](../README.md) — what the core domain holds and what it leaves to dsh.
- [session package](../../session/session/README.md) — the session log behind every `sessionId` this package addresses.
- [Monorepo guide](../../../CLAUDE.md) — the boot phases, the dsh host, and the pipeline this surface wraps.

-----

<a id="model-experience"></a>
## Model Experience

The registry and the wire frames are client and process state the model never sees.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when this surface is a poor fit. They are current package constraints, not a task backlog.

- **The registry is process-local memory** — nothing here persists a record; a restart loses every runtime field, and only `customTitle`, whose durable home is a `session/title` event, can be reconstructed by its reader.
- **`initAgent()` does nothing** — it is kept as an awaitable step for callers written against the removed loop; the native driver needs only the dsh host, which the `dsh` boot phase brings up.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This module exists so that removing the loop did not have to rewrite every caller: it keeps the old names (`invoke`, `initAgent`, `isAgentInitialized`) while the driver underneath is dsh's.

</details>
