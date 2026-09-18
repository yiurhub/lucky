---
description: "The core family map: the agent-facing surface and the shared tool contract every other lucky tree imports by name, for users and maintainers navigating the group."
kind: "package-group"
---

# core/ — agent and tool contract family

English | [中文](README.zh.md)

## Summary

The core family holds the two modules the rest of lucky imports by name instead of reaching into another tree: the agent-facing surface (`@lucky/agent`) and the tool contract (`@lucky/tools`). Both are libraries, not services — neither mounts anything into a host, and neither owns a store, a loop or a registry of its own beyond process state. Use `core/` when a module has to talk to agents or declare a tool; the services those modules talk to are dsh's own registries (`ctx.tools`, `ctx.sessions`) and the lucky-side plugins that project onto them.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`agent/`](agent/README.md) | The agent-facing surface: the turn entry, the live agent registry, the mode preference, the chat wire frames and the subagent dispatch primitive — all around dsh's native agent driver, which owns the loop | — |
| [`tools/`](tools/README.md) | The tool contract: `defineTool` (body plus identity over a zod schema) and the `ToolMeta` render-hint side-table the backend, the desktop and the dsh tool plugins share | — |

Neither package registers a service. A dsh tool plugin projects a `LuckyTool` onto a `ToolDefinition` and registers it into `ctx.tools`; the agent surface reads and writes process state and calls the driver.

-----

<a id="related-documentation"></a>
## Related documentation

Start with the package that matches the task, then the monorepo guide for how it is mounted.

- [agent package](agent/README.md) — the turn entry, the registry, the mode and the wire contract.
- [tools package](tools/README.md) — the declaration three consumer trees share.
- [session family](../session/README.md) — the conversation data these two pass around.
- [Monorepo guide](../../CLAUDE.md) — the boot phases, the dsh host and the frontend/backend relationship.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The domain name describes ownership, not layers: both packages exist because a contract two trees share must live in a package every consumer declares, never in one tree the other reaches into. Nothing here should grow a cordis service — a service belongs to a dsh plugin under `plugins/`, which is where the registration and projection live.

</details>
