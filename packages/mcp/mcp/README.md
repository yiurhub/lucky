---
description: "Lucky's console surface over the connected agent's MCP layer — list, add, edit, probe, restart and authorize through the engine-neutral AgentMcpService seam."
kind: "package-reference"
---

# @lucky/mcp

English | [中文](README.zh.md)

## Summary

`@lucky/mcp` is the console's side of external MCP. It owns no connection, no server store and no token file: the connected agent implements `AgentMcpService` (`ctx.mcp`, declared in `@lucky/agent-contract`) and this package translates between that seam and lucky's HTTP/UI surface. For dsh the implementation is [`@lucky/dsh-mcp`](../../../plugins/lucky-mcp/src/index.ts), which projects dsh's own `dsh-mcp-manager` fleet — the same row that mounts servers and registers their tools on `ctx.tools`. A different agent adapter implements the same service and the console works unchanged.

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

`/api/v1/mcp` calls into this package; the settings console's MCP tab calls that route. Nothing mounts servers here — the agent layer does that on its own boot path.

### When to choose it

Use it whenever the console should show and edit whatever MCP servers the connected agent exposes. Do not add a lucky-side MCP store, connection or token file: the seam exists so the agent stays the single owner of MCP, and a second mechanism would be the parallel invention the dsh-first rule forbids.

### The operations

| Function | Meaning |
|---|---|
| `listAgentMcpServers()` | The engine's live rows: configured entries plus plugin registrations, with status, tool count and auth park |
| `agentMcpServerNames()` | Names only — the tools route attributes `mcp__<server>__<tool>` tools with it |
| `addAgentMcpServer(body)` / `updateAgentMcpServer(id, body)` | Persist one entry through the engine; the manager mounts it and reports the outcome on its status stream (OAuth entries park for the authorization flow) |
| `removeAgentMcpServer(id)` / `setAgentMcpServerEnabled(id, enabled)` | Delete / durable enable switch |
| `probeAgentMcpServer(id)` | One connect + tool listing, without touching the live instance (disabled entries included) |
| `restartAgentMcpServers()` | Rebuild every configured server with a fresh reconnect budget |
| `startAgentMcpAuthorization(id)` | Start or join the engine's OAuth attempt; when the engine publishes its browser URL on the watch stream, the host opens the system browser — no polling, no client popup race |

### Writes

Add and amend only persist the entry through the engine. The engine's manager mounts the server and reports the connection on its own status stream, which the panel follows (`mcp.status-changed`). lucky never opens a verification connection of its own: a probe per save made the MCP server see two clients for one entry. The panel's explicit test button is the only probe, because a human asked for one.

### Legacy import

One boot calls `migrateLegacyMcpServers()`. The retired `~/.lucky/mcp.json` (and `config.json`'s removed `mcpServers` seed) is imported into the engine through the same service; every server that lands renames the file to `mcp.json.imported`. A failed entry leaves the file in place so the next boot retries. The seed field is dropped from `config.json` on its next write.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

- **The engine owns MCP.** Connections, reconnects, entry validation, persistence and OAuth all belong to the agent adapter. This package only maps the seam's rows onto the console's row shape and relays its status events.
- **One seam, many agents.** `AgentMcpService` lives in `@lucky/agent-contract`; the dsh plugin implements it over `ctx.mcpManager` + the settings service. A new agent adapter is a package exporting the same service, never a change here.
- **Structural reads.** The facade resolves `ctx.mcp` off the live tree; a host that is down lists nothing and a write fails loud.
- **Status is engine-reported.** Connected/connecting/reconnecting/disabled/error come from the engine's own status union; lucky never races a probe against the live instance to guess.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The whole console seam: rows, write orchestration, probe mapping, restart, authorization start, engine-event relay, legacy import |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-contract`](../../agent/contract/src/index.ts) — `AgentMcpService`, `AgentMcpServer`, `AgentMcpEntry`.
- [`plugins/lucky-mcp`](../../../plugins/lucky-mcp/src/index.ts) — the dsh adapter over `dsh-mcp-manager`.
- [mcp domain README](../README.md) — the family map.
- [`@lucky/registry`](../../registry/registry/src/index.ts) — MCP catalog and registry search feeding the panel's install flow.

-----

<a id="model-experience"></a>
## Model Experience

Each connected server's tools appear as native tools named `mcp__<serverName>__<rawName>`; tool descriptions and schemas join every request while registered. Reconciles and reconnects replace rather than accumulate them. Authorization is a host/panel flow — this package registers no model-facing tool.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **OAuth is engine-defined.** An entry only parks when the engine's own OAuth option is configured; a 401 from a static-header server is reported as an error, not an authorization prompt.
- **The legacy import is one-way.** Imported clients start without grants; they re-authorize through the panel.
- **No lucky-side MCP server** — this is a client surface only.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The seam is deliberately narrow (list/add/update/remove/enable/probe/restart/authorize). Anything that needs a new engine capability should extend `AgentMcpService` in the contract and be implemented by each adapter, not bolted onto this facade.

</details>
