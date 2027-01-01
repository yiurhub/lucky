---
description: "The console page for skills, MCP servers and the tool catalog: hub search and install, skill update checks, MCP authorization and manual manifests, and per-tool enable toggles."
kind: "package-reference"
---

# @lucky/ui-settings-tools

English | [中文](README.zh.md)

## Summary

Manage what the agent can call across three tabs — Skills, MCP, and Tools — that share one hub search over install sources. Enable, disable, view, uninstall and update installed skills, with per-skill and update-all actions backed by upstream checks. Install MCP servers from the official registry or built-in picks, add or amend manual manifests, toggle and remove them, and complete OAuth authorization. The Tools tab lists every registered tool grouped by source and toggles those that have a registration bridge.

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

The page is registered as the console's `tools` page (`order: 60`, icon `nav-tools`) and mounts only in the console window. The Skills tab is shown first; visited tabs stay mounted with their subscriptions intact. Each tab's search surface shares the hub behavior: queries shorter than two characters wait, typing is debounced, the gear opens the per-kind source manager (built-in and custom install sources, plugin-registered adapters, base URL validation), and hits open a full pre-install preview with install or update actions. A skill query containing `/` such as `owner/repo/skill` offers direct installation on Enter.

Installed skills are checked for upstream changes on load, refresh and activation when a derivable upstream id exists — hub-installed skills, default-seeded skills, and legacy sidecars whose `owner/repo` source implies the upstream. Available updates show as a count in the zone header, an icon-only Update action on each card, the preview footer and a hub hit, plus an Update-all control when updates exist. Refresh forces a fresh check; no polling loop runs. Clicking an installed skill toggles it, and right-clicking opens its detail modal (`SKILL.md`, source, install date, path, frontmatter). MCP servers registered by an installed plugin are read-only rows; configured ones can be toggled, edited, removed, refreshed, or sent through the OAuth flow, and the add modal validates names, URLs, headers, commands and environment variables. The Tools tab groups rows into built-in, skill, Live2D, agent-native (read-only) and MCP (read-only, managed by its server) and toggles a tool when the backend reports it toggleable.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`tools-panel.tsx` holds the tab strip and keeps each visited tab mounted inside a `PanelActivationProvider`, so a hidden tab keeps its rows and event subscriptions and refreshes on activation via `useRefreshOnActivate`. `tools/hub-search.tsx` is the shared search surface (`kind: 'skill' | 'mcp' | 'provider'`, the provider mode reused by `@lucky/ui-settings-providers`) with 300 ms debounce, epoch-guarded responses, 60-item provider pages, progressive reveal in chunks of 16, source tabs, `SourcesModal`, and the pre-install `PreviewModal`; it also runs `checkSkillUpdates` for matched installed hits so hub cards can show Update. `skills-tab.tsx` computes update availability from `checkSkillUpdates` (forced on Refresh), applies optimistic enable toggles reconciled by `skill.enabled-changed`, and renders the detail modal; MCP rows patch from `mcp.status-changed` and `mcp.enabled-changed`, and OAuth waits end from the engine-reported `needsAuth` and `authPhase` transitions. `tools-tab.tsx` mirrors `tool.enabled-changed`, and `mcp-tab.tsx` drives add/amend/inspect modal states and per-row locks. Localization lives in `tools/locales.ts`.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Console page registration (`tools`, order 60) |
| [`src/tools-panel.tsx`](src/tools-panel.tsx) | Tab strip and kept-alive tab panels |
| [`src/tools/hub-search.tsx`](src/tools/hub-search.tsx) | Shared hub search, direct install, preview hookup, update checks |
| [`src/tools/skills-tab.tsx`](src/tools/skills-tab.tsx) | Installed skills, update checks, toggle, detail modal |
| [`src/tools/mcp-tab.tsx`](src/tools/mcp-tab.tsx) | MCP server rows, OAuth wait states, add/amend/inspect |
| [`src/tools/tools-tab.tsx`](src/tools/tools-tab.tsx) | Source-grouped tool catalog showing each tool's enabled state and toggle |
| [`src/tools/sources-modal.tsx`](src/tools/sources-modal.tsx) | Per-kind install source management: enable/disable built-ins and custom sources, left-click a custom source to edit and right-click to swap its switch for a delete button; no footer, every change saves at once |
| [`src/tools/hub-preview.tsx`](src/tools/hub-preview.tsx) | Full pre-install preview modal |
| [`src/tools/mcp-add.tsx`](src/tools/mcp-add.tsx) | MCP manifest form and telemetry panel |
| [`src/tools/skill-detail-modal.tsx`](src/tools/skill-detail-modal.tsx) | `SKILL.md` detail viewer |
| [`src/tools/locales.ts`](src/tools/locales.ts) | `tools` namespace messages (zh/en) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page mounts through.
- [@lucky/skill](../../skill/skill/README.md) — the skill hub/store layer and default-skill seeding.
- [@lucky/mcp](../../mcp/mcp/README.md) — the console side of the MCP seam.
- [@lucky/tools](../../core/tools/README.md) — the tool contract and metadata side-table.
- [@lucky/ui-settings-providers](../ui-settings-providers/README.md) — reuses this package's hub search for provider catalog browsing.

-----

<a id="model-experience"></a>
## Model Experience

Directly: the tool registry rows here are the catalog a turn binds, so disabling a tool removes its schema, installed and enabled skills enter the skill catalog, and an enabled MCP server registers `mcp__<server>__<tool>` tools.

#### KV Cache effect

Toggling a tool, enabling or disabling a skill, or changing an MCP server's tools alters the schema and skill catalog portion of the request, so prefix reuse is lost from the first changed tool or catalog entry onward.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- MCP servers registered by an installed plugin are read-only in this page: their toggle and remove affordances are hidden and their configuration is owned by the plugin.
- Agent-native tools are read-only rows; only tools with a registration bridge report as toggleable and can be switched here.
- Skill update checks require a derivable upstream id; hand-written skills without an upstream are not checked and show no update action.
- Hub search needs at least two characters, and skill installation by direct `owner/repo/skill` requires a slash in the query.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
