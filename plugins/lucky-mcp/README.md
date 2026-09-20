---
description: "Lucky's dsh-side external-MCP pool — one @deepseek-ai/dsh-mcp-client row per configured server, reached through the luckyMcp mount service — for maintainers debugging where a server's tools land."
kind: "package-reference"
---

# @lucky/dsh-mcp

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-mcp` is the dsh half of lucky's external-MCP support, and it owns the pool: one `@deepseek-ai/dsh-mcp-client` row per configured server, each mounted through `ctx.plugin` as its own fiber, so a server's connection, reconnect loop, tool registration and teardown live and die with that row. Config belongs to lucky (`~/.lucky/mcp.json` plus `config.json`'s `mcpServers`): lucky translates each entry into a mount spec, pushes the whole set through the `luckyMcp` service this plugin publishes on `ctx`, and reads the per-server state back out. The bridge is one-way — specs in, state out — and the tools land on `ctx.tools` under dsh's own `mcp__<serverName>__<rawName>` names, so nothing here mirrors or renames them. There is no tool, no prompt section and no route in this package.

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

The bundle patch mounts it as the `lucky-mcp` row pointing at `@lucky/dsh-mcp`, and the row takes no options: `inject: ['tools']` is the whole dependency list — the plugin reads `ctx.tools` and never writes to it — and `Config` is an empty object, because the push cadence comes from lucky's side.

### The service contract

Lucky's MCP module resolves the service as `ctx.get('luckyMcp')` and drives it through three members:

| Member | Meaning |
|---|---|
| `mount(specs, force = false)` | Replace the mounted set with `specs`; queued, never awaited by its caller |
| `waitIdle()` | Resolves once every mount queued so far has settled — connected or failed |
| `snapshot()` | One row per mounted server: `id`, `serverName`, `transport`, `status`, `error`, live `toolNames` |

`mount()` is fire-and-forget: the push is appended to an internal promise chain, and a reconcile that throws is logged as a warning and swallowed. `waitIdle()` is the settle face and the only way a caller learns anything.

### The mount spec

Every push carries the full set, and the plugin diffs it per server.

| Field | Meaning |
|---|---|
| `id` | The config-side id — the key every mount, state entry and stop addresses |
| `serverName` | The dsh `mcp-client` namespace (`[A-Za-z0-9_-]{1,32}`), and the `mcp__<serverName>__` prefix `snapshot()` scans `ctx.tools` for |
| `transport` | `stdio` or `streamable-http` |
| `command` / `args` / `env` / `cwd` | The stdio connection |
| `url` / `headers` | The streamable-http connection |

A row restarts only when its identity moves: `specKey` folds a stdio spec to `serverName, command, args, env, cwd` and an http spec to `serverName, url, headers`, so an edit that changes neither leaves a live connection alone. An id that disappears from the set is stopped and forgotten; `force` restarts every row regardless of identity, which is what a refresh or a re-auth is for.

### Observable success and failures

`snapshot()` reports `connected` for a server whose tools are registered, `error` with the message for one whose last attempt failed, and `mounting` while one is still settling. The mounted row is dsh's own client, with every field of its config filled explicitly — a direct `ctx.plugin` bypasses the Schemastery defaults the config loader would otherwise apply — including `toolCallTimeoutMs: 60_000` and `failOnStartupError: false`. A row that fails is disposed before its state is published as `error`, because a rejected row keeps its `serverName` reservation until it unwinds. A failing push never propagates an error to its caller, and an empty push unmounts everything.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the pool reconciles and how a status is folded; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

- **Connections are dsh's, timing is ours.** The plugin never speaks MCP: it hands dsh's client the config, and the connection, retry budget and tool registration belong to that row. What this side owns is the reconcile — which ids exist, which live fibers back them, and what the last attempt left behind.
- **Serialised, because a swap is not atomic.** Reconciles run one at a time on a promise chain: `mcp-client` rejects a duplicate `serverName` at load, and a replacement row must not start before the old fiber has fully unwound.
- **Tools are the truth.** `snapshot()` recomputes `connected` from the live `ctx.tools` names on every read rather than trusting the stored status, so a row that demonstrably registered tools cannot be reported dead by a stale attempt.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The `luckyMcp` service, the mount-spec and server-state types, `specKey`/`mcpClientConfig` translation, and the plugin row's `apply` |

### Reconciliation

`reconcile()` walks the live mounts first and stops every one that is absent from the new set, whose identity moved, or whose id the push forces. It then walks the new set and starts a server unless a row already exists whose identity is unchanged and whose last state is not `error` — a failed row is retried on the next push without an explicit force. `stop()` drops the mount and its state together, then disposes the fiber; `start()` publishes a `mounting` state, mounts dsh's client with `ctx.plugin`, and flips the state to `connected` once the fiber settles, disposing whatever fiber exists and recording `error` on a throw. The tool scan is a prefix filter over `ctx.tools.schemas()`, deliberately never cached, because the registration changes on reconnect and on the server's own tool-list notifications.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the service contract is not enough.

- [`@lucky/mcp`](../../packages/mcp/mcp/README.md) — the config store, probe and OAuth flow on lucky's side, and the read model that folds this plugin's snapshot into a status.
- [bundle patch](../lucky-bundle/cordis.patch.yml) — the row that mounts this plugin, and the rest of lucky's dsh surface.
- [`@lucky/dsh-core`](../../packages/dsh/core/README.md) — the in-process host that boots the tree this row lives in, and the boot hook that pushes the set.
- [Monorepo guide](../../CLAUDE.md) — the client-only MCP stance and where each store lives.

-----

<a id="model-experience"></a>
## Model Experience

### External MCP tools

#### What the model sees

Nothing of this plugin's own making: it adds no prompt section and no tool. What appears is each mounted server's tools, registered by dsh's client row as native tools named `mcp__<serverName>__<rawName>` with the server's own description and input schema. A server with no tools capability contributes nothing, and a stopped row removes its definitions.

#### Token effect

The tool definitions those rows register enter every request while they are registered; reconciling a set that reproduces the same names and schemas reproduces identical definitions.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what this pool cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **The pool is push-only** — nothing here re-reads the config files; a mount set exists only because lucky pushed it, and a config change that never gets pushed never lands.
- **`connected` means the row applied, not that the handshake succeeded** — dsh's client resolves under `failOnStartupError: false`, so the plugin's own status is optimistic by construction and lucky's initialize probe is what trims it.
- **The dsh defaults are restated here** — a direct `ctx.plugin` bypasses the Schemastery config defaults, so a field added or changed upstream does not reach a row mounted by this plugin until it is filled in here.
- **A retry needs a push** — a row in `error` is retried on the next reconcile, and nothing schedules one; there is no timer in this package.
- **There is no per-server switch here** — the set that arrives is the set mounted; leaving a server out is the config side's decision, expressed as an absent spec.
- **`snapshot()` reads `ctx.tools` on every call** — cheap, but it is a scan per row, and the state map is process-local, so a host reboot starts from an empty pool until the boot hook pushes again.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This note is working context and is explicitly non-authoritative — shipped behavior lives in the sections above and in the code. One live tension is the optimistic status: the plugin says `connected` when the row's `apply` resolved, and only `snapshot()`'s live tool scan makes that honest, so any change to the fold has to keep tools-as-truth or lucky's read model loses its only real signal. A second is the identity key: `specKey` decides what forces a reconnect, and widening it restarts live connections on edits that a server never needed restarted — narrow it and a real change silently keeps an old process.

</details>
