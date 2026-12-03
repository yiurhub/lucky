---
description: "dsh adapter for lucky's engine-neutral MCP seam: projects dsh-mcp-manager's server fleet as AgentMcpService (ctx.mcp) for the console; owns no connection or store."
kind: "package-reference"
---

# @lucky/dsh-mcp

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-mcp` is the dsh implementation of `AgentMcpService`. dsh already owns MCP end to end — the web profile mounts `@deepseek-ai/dsh-mcp-manager`, which mounts one `dsh-mcp-client` per configured server, persists entries through the settings service (the profile patch), registers their tools on `ctx.tools` as `mcp__<serverName>__<tool>`, and runs OAuth through authorization/credentials. This plugin publishes that fleet as `ctx.mcp` so lucky's console (and any future agent adapter's consumers) reads and writes one engine-neutral shape. It owns no connection, no server store, no token file, no probe implementation and no OAuth flow.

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

The bundle patch mounts it as the `lucky-mcp` row; nothing else is required. It waits for the manager and the config services (`inject: ['mcpManager', 'configEditor', 'settings']`) and provides `ctx.mcp`.

| Method | dsh operation |
|---|---|
| `list()` | `ctx.mcpManager.list()` + the manager's live `config.servers`; dsh's status union mapped to stable words |
| `add(name, entry)` / `update(name, entry, previousName?)` | writes `servers.<name>` through `ctx.settings.mutate` on the manager row's namespace; a rename unsets the old key |
| `remove(name)` / `setEnabled(name, enabled)` | settings `unset` / `set` at `servers.<name>` |
| `probe(name)` | `ctx.mcpManager.probe(name)` — one connect + tool listing, live instance untouched |
| `restart(name?)` | `ctx.mcpManager.restart` for one or all configured servers |
| `authorize(name)` | `ctx.mcpManager.startAuthorization(name)` |

OAuth entries get the stable `oauth.credentialKey` dsh requires (`mcp-client/<serverName>`), preserved across a rename so the saved grant survives.

### When to choose it

Use it whenever dsh is the connected agent — the default. A different agent adapter implements the same `AgentMcpService` and no console code changes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

- **dsh owns the mechanism.** No `dsh-mcp-client` is mounted here; the manager row already does that. The plugin only translates between the contract and dsh's services.
- **Writes go through Settings.** The manager row's profile entry id is the namespace (`configEditor.configuration()` finds `@deepseek-ai/dsh-mcp-manager`), so entries persist in the profile patch and survive restarts without a lucky-side file.
- **Plugin-registered servers are listed, not owned.** `configured: false` rows surface read-only; the console never edits them.
- **Structural service faces.** The plugin reads `ctx.get('mcpManager' | 'configEditor' | 'settings')` through small local interfaces, so it stays independent of the dsh package versions it runs under.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) — the `AgentMcpService` contract this implements.
- [`@lucky/mcp`](../../packages/mcp/mcp/src/index.ts) — the console-side facade and the one-time legacy import.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly: the manager mounts the servers and their tools reach the model as `mcp__<serverName>__<tool>`. This plugin adds no tool and no prompt text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The profile row must exist.** Without the web profile's `mcp-manager` row the plugin stays unloaded (`inject` waits) and `ctx.mcp` is absent.
- **Registered servers are read-only here.** Their owning plugin decides their lifecycle.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The contract surface is intentionally the console's operation set. A new capability goes into `AgentMcpService` and is implemented here (and by every other adapter), never as a lucky-side shortcut around the manager.

</details>
