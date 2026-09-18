---
description: "The agent-facing surface of the lucky backend — turn entry, live agent registry, mode preference, chat wire frames and subagent dispatch — for maintainers wiring routes, bootstrap and tools to dsh's native agent driver."
kind: "package-reference"
---

# @lucky/agent

English | [中文](README.zh.md)

## Summary

Use `@lucky/agent` when a module has to talk to agents without owning one. It gives you the turn entry every chat and gateway call goes through, the live registry of running agents that every agent-facing route reads, the persisted mode preference, the wire frames `POST /api/v1/chat` streams, the park-verdict vocabulary an interrupted turn resumes through, and the subagent dispatch primitive (peer, nested, background). It owns no loop and no engine: turns run on dsh's native agent driver, so most of what it exports is either a re-export of that driver or the loop-free core around it. It does not boot the dsh host itself, does not store session data, and does not gate permissions — those are `@lucky/dsh-core`, `@lucky/session` and dsh itself.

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

Import it by name from routes, bootstrap and tools. The backend's chat, agents, health, OpenAI-compatible and capability routes read the registry and call `invoke`; bootstrap registers the `main` agent and hydrates the mode; the subagent tools dispatch through it; the desktop imports `AgentListItem` and `AgentStatus` for its agent list, so the two sides stay field-compatible instead of keeping mirrors.

### When to choose it

Use it when you need the agent *surface*: start a turn, list or address agents, read the mode, emit or consume a chat frame. Reach for `@lucky/dsh-core` instead when you need the driver itself — the host boot and readiness, the restart supervisor, the firehose, the session read models. Reach for `@lucky/session` when you need the session log and its metadata.

### What agent gives you

- **The turn entry.** `invoke(prompt, opts)` returns the assistant text as a `string`, or an `AsyncGenerator<IResponseMessage>` when the caller asked to stream. `InvokeOptions` carries `sessionId`, the `streaming` bit, `unattended` (the session's approval policy becomes `never`, so a gateway/skill/subagent turn never parks on a prompt nobody can answer), `chat` (whether this turn's parks belong to lucky's interactive surface; defaults to `!unattended`), `signal`, `cwd`, a headless `system` prefix, `images` admitted through dsh's attachment store, and the `resume`/`continue` pair that releases a parked turn. `ensureDshAgent(sid, opts)` establishes (restores, else creates) the session's native agent; `resolvePark(sid, verdict)` resolves a parked turn and returns whether one was waiting; `isChatDrivenSession(sid)` tells the two park destinations apart.
- **Readiness.** `isAgentInitialized()` and `agentReady()` are the same readiness flag as `@lucky/dsh-core`'s `isDshHostReady()`, and `startDshHost` is re-exported unchanged. `initAgent()` is an awaitable no-op: callers keep an init step before their first turn, but the native driver only needs the dsh host, which the `dsh` boot phase brings up.
- **The registry.** A module-level map of running agents keyed by name, with `registerAgent`, `unregisterAgent`, `getAgent`, `listAgents`, `setAgentStatus`, `setAgentSummary`, `setPendingApproval`, `queueCommand`, `consumeCommand`, `touchAgent` and `findAgentBySession`. `listAgents()` is the wire order `GET /api/v1/agents` serves: `main` pinned to row 0, the rest by most recent activity. `AgentListItem` is that route's row, and `AgentRecord` is the runtime record behind it.
- **The mode preference.** `getModeSnapshot`, `setMode`, `cycleMode`, `subscribeMode`, `hydrateMode` and the `AgentMode` union (`default`, `plan`, `accept-edits`, `bypass-permissions`). The shift+tab cycle walks `default → accept-edits → bypass-permissions`; `plan` is set by its own command, not by the cycle. `DEFAULT_SESSION` (`"main"`) also lives here.
- **The wire contract.** `IResponseMessage` plus the payload types its `data` carries: `ContentData`, `ThinkingData`, `ThoughtData`, `IAskQuestion`, `IConfirmation`, `ToolGroupItem`/`ToolGroupItemStatus`, `PlanEntry`, `AcpTerminalOutputContent`, `FinishUsage`, `TipsData`, `AgentStatusData`.
- **Approval evaluation.** `evaluateToolApproval` is re-exported from `@lucky/permissions`; the permissions package remains the surface that owns and uses it.
- **Dispatch**, on the explicit subpath `@lucky/agent/dispatch.js` (not in the barrel): `runPeerDispatch`, `runNestedTask`, `runAgentBackground`, `seedForkSession`, the `dispatch` object and the worktree helpers `resolveGitRoot` / `createAgentWorktree` / `removeAgentWorktree`.

Several `AgentRecord` fields are a runtime projection of a durable one. The registry holds the value; the store owns it:

| Field | Durable home |
|---|---|
| `type`, `cli`, `group`, `pinned`, `pinOrder`, `sortOrder` | `config.json`'s `sessionMeta` map |
| `customTitle` | a dsh `session/title` log event |
| `description`, `status`, `summary`, `pendingApproval`, `pendingCommand`, `parentName`, `isFork`, timestamps | runtime only — the registry map |

### Observable success and failures

An unregistered name never throws: `setAgentStatus`, `setAgentSummary`, `setPendingApproval` and `touchAgent` are no-ops, `queueCommand` returns `false`, and `consumeCommand` returns `undefined` when nothing is queued. `consumeCommand` clears the slot as it reads it, so a command is delivered once. A dispatch never rejects into its caller: peer failures come back in the joined answer as `[@name error] …`, a nested task returns a kind discriminant (`done`, `needsInput` when the answer contains `[needs input: …]`, `stopped` when the caller's signal aborted, `error` otherwise), and a background run returns its task id immediately and injects the outcome into the parent session when it settles. `resolvePark` returns `false` when the session has nothing parked.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the surface is wired; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

The package is the compatibility layer left when lucky's own agent loop was removed with the dsh integration. Two shapes of module live here and nothing else: thin re-exports of the dsh driver (`invoke`, `ensureDshAgent`, `resolvePark`, `isChatDrivenSession`, `startDshHost`) and loop-free state that never needed a loop (the registry, the mode preference, the wire contract, the park vocabulary). The registry is a module-level map rather than a service because its readers — routes, bootstrap, dispatch — all live in the same process and none of them can be reached by a plugin.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The barrel: driver re-exports, readiness aliases, the `initAgent` no-op, `agentReady`, `evaluateToolApproval`, and `export *` of the four core modules below |
| [`src/registry.ts`](src/registry.ts) | The live agent registry: `AgentRecord`, `AgentListItem`, `PendingApprovalWire`, the mutators and the wire ordering |
| [`src/state.ts`](src/state.ts) | `DEFAULT_SESSION` and the `AgentMode` union |
| [`src/mode-store.ts`](src/mode-store.ts) | The process-wide mode value, its subscription, the shift+tab cycle and the permissions-store persistence |
| [`src/wire.ts`](src/wire.ts) | The `IResponseMessage` envelope and every payload type its `data` carries |
| [`src/query/types.ts`](src/query/types.ts) | `ResumeValue` — the park-verdict vocabulary the interaction layer maps dsh outcomes onto |
| [`src/dispatch.ts`](src/dispatch.ts) | The subagent dispatcher: peer, nested and background runs, fork seeding, and the git worktree helpers |

### Dispatch

Every dispatch is the same primitive: a child session's native agent takes the prompt as one unattended followup turn, and the drained assistant text comes back. What differs is the session and the return shape — peer dispatch runs each named agent in **its own** session and joins the `[@name replied]` blocks in registration order; a nested task runs in a **fresh child** session and blocks for its answer; a background run is fire-and-forget and writes its outcome into the parent session as an injected user message. Fork seeding creates a fresh session at the parent's `cwd` (default persona, no copied history), and the worktree helpers are plain `git worktree` calls into the OS temporary directory.

### Mode

`mode-store` holds one process-wide value, notifies its subscribers on change and writes every change through `@lucky/permissions`' store so a flip survives a restart; `hydrateMode()` restores it at boot after the permission store is initialized. The value is a preference: dsh owns the permission presets that actually gate a turn, which is why `bypass-permissions` still parks on `ask` and `exit_plan_mode` — those are tool-internal interrupts, not the approval gate.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the surface is not enough:

- [dsh-core package](../../dsh/core/README.md) — the driver this surface wraps: the host boot, the firehose and the session read models.
- [tools package](../tools/README.md) — the tool contract the dispatched tools are declared with.
- [Core group map](../README.md) — what the core domain holds and what it leaves to dsh.
- [session package](../../session/session/README.md) — the session log behind every `sessionId` this package addresses.
- [Monorepo guide](../../../CLAUDE.md) — the boot phases, the dsh host, and the pipeline this surface wraps.

-----

<a id="model-experience"></a>
## Model Experience

Two indirect effects, both owned by dispatch rather than by the driver. A queued command is prepended to the sub-agent's next prompt at its next turn boundary, and a settled background run is injected into the parent session as a user-role message naming the agent and task. Everything else here — the registry, the mode, the wire frames — is client and process state the model never sees.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when this surface is a poor fit. They are current package constraints, not a task backlog.

- **The registry is process-local memory** — nothing here persists a record; a restart loses every runtime field, and only the fields whose durable home is `config.json`'s `sessionMeta` or a `session/title` event can be reconstructed by their readers.
- **`initAgent()` does nothing** — it is kept as an awaitable step for callers written against the removed loop; the native driver needs only the dsh host, which the `dsh` boot phase brings up.
- **Peer dispatch joins rather than streams** — targets run concurrently and the caller waits for all of them, so one slow peer delays the whole answer, and one failing peer shortens the join only by its own error line.
- **Nested and fork children share no history** — a nested task starts in a fresh child session, and fork seeding copies no transcript: the child is created at the parent's `cwd` under the default persona, and the argument naming the source session is deliberately unused. The `[needs input: …]` convention is parsed out of the answer text by pattern.
- **Background runs are best-effort** — the task map is in memory, a failure inside the run is captured into the injected text rather than surfaced, and the cleanup callback's errors are swallowed.
- **Mode is a preference, not a gate** — `setMode` writes what the UI and the next mode read see; the permission presets dsh applies to a turn are the authority, and the shift+tab cycle never reaches `plan`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This module exists so that removing the loop did not have to rewrite every caller: it keeps the old names (`invoke`, `initAgent`, `isAgentInitialized`) while the driver underneath is dsh's. The open question is how long those aliases should survive — once no caller imports `initAgent` or the readiness alias, both are dead weight, but the compatibility surface is also what makes the driver swappable. Dispatch is the second open question: it is the coordinator's successor with two documented degradations (no shared parent history for nested runs, no transcript copying for forks), and nothing yet decides whether either should be restored.

</details>
