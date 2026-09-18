---
description: "The external-MCP family map: lucky's config surface plus the dsh plugin that owns each server connection, for users and maintainers navigating the group."
kind: "package-group"
---

# mcp/ — external MCP client family

English | [中文](README.zh.md)

## Summary

The MCP family connects lucky's agents to external Model Context Protocol servers. `mcp/` holds the config store, the mount-spec translation, the reachability probe and the OAuth flow; the dsh plugin owns each server's connection and registers its tools on `ctx.tools`. Splitting it that way is deliberate: a dead server cannot block a turn, and lucky never grows a second reconnect or tool-lifecycle implementation. Lucky is a client only — nothing in this family serves MCP.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`mcp/`](mcp/README.md) | Config store (`mcp.json` + `config.json` `mcpServers`), mount-spec translation, HTTP reachability probe, OAuth 2.1 flow, and the read model the settings panel paints from | — (plain module) |
| [`@lucky/dsh-mcp`](../../plugins/lucky-mcp/src/index.ts) | dsh plugin: mounts one `@deepseek-ai/dsh-mcp-client` row per server, serializes the reconcile chain, and serves snapshots | provides `luckyMcp` |
| [`@lucky/dsh-tool-mcp`](../../plugins/lucky-tool-mcp/src/index.ts) | dsh plugin: registers the `mcp_auth` tool (a dsh-shipped definition keeps the slot) | registers on `ctx.tools` |

-----

<a id="related-documentation"></a>
## Related documentation

- [`mcp/` README](mcp/README.md) — the config surface, probe, OAuth, and read-model contract.
- [Root README](../../README.md) — the monorepo layout and how the backend, desktop client and dsh host relate.
- [CLAUDE.md](../../CLAUDE.md) — the architecture notes this family is bound by, including the dsh-first rule and the boot-phase contract.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
