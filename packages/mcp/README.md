---
description: "The external-MCP family map: the engine-neutral console seam and the dsh adapter that backs it with dsh's own mcp-manager."
kind: "package-group"
---

# mcp/ — external MCP client family

English | [中文](README.zh.md)

## Summary

The MCP family connects lucky's console to external Model Context Protocol servers without owning them. `@lucky/mcp` speaks only the engine-neutral `AgentMcpService` seam (`ctx.mcp`, declared in `@lucky/agent-contract`); the dsh adapter projects dsh's own `dsh-mcp-manager` fleet, which mounts servers, persists entries, registers tools on `ctx.tools` and runs OAuth. The split is deliberate: the agent stays the single owner of MCP, a dead server cannot block a turn, and lucky never grows a second reconnect, store or tool-lifecycle implementation. Lucky is a client only — nothing in this family serves MCP.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`mcp/`](mcp/README.md) | Console seam over `AgentMcpService`: rows, write orchestration with probe/rollback, restart, authorization start, engine-event relay, and the one-time legacy `mcp.json` import | — (plain module, reads `ctx.mcp`) |
| [`@lucky/dsh-mcp`](../../plugins/lucky-mcp/src/index.ts) | dsh adapter: implements `AgentMcpService` over `dsh-mcp-manager` (list/write/probe/restart/authorize), so dsh's MCP layer is the default engine backing | provides `mcp` |

-----

<a id="related-documentation"></a>
## Related documentation

- [`mcp/` README](mcp/README.md) — the console seam, write/verify contract and legacy import.
- [Root README](../../README.md) — the monorepo layout and how the backend, desktop client and dsh host relate.
- [CLAUDE.md](../../CLAUDE.md) — the architecture notes this family is bound by, including the dsh-first rule and the boot-phase contract.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
