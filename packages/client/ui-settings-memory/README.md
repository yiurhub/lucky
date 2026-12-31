---
description: "The console's Memory page: an L1/L2/L3 memory graph, readable index, detail sidebar, budget meters and a consolidate action over the backend memory.graph data."
kind: "package-reference"
---

# @lucky/ui-settings-memory

English | [中文](README.zh.md)

## Summary

The Memory page visualizes lucky's memory as a layered graph: L1 atoms (memory entries, profile atoms, knowledge facts and documents), L2 scenes (the source block owning a group of atoms) and L3 profile/persona nodes. It reads the bound session's graph from the backend, so notes, knowledge files and the persona card stay the single source of truth. Layer tabs focus the view, budget meters show character usage, the right rail mirrors the graph as a searchable, keyboard-navigable index, and a detail sidebar shows the selected node. A Consolidate button runs a memory distillation pass and refreshes the graph.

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

The package declares `lucky.client.windows = ["console"]` and registers the `memory` page into `ctx.pages` (icon `nav-memory`, order 30).

- The header offers Refresh and Consolidate memory; consolidation runs `memory.distill` for the bound session, toasts the scene and profile counts, and refetches the graph.
- Layer tabs All / L3 Profile / L2 Scene / L1 Atom focus the graph with animated totals; the budget strip reports memory and user `charCount/charLimit` plus the session label.
- The canvas is a fixed 1000 × 640 SVG hierarchy (not a force simulation): atoms sit under their scene, scenes support the profile or persona, and member, support and relate edges exist only for real relations. Nodes can be clicked, browsed with arrow keys and located through search; reduced motion is respected.
- With no node selected the right rail lists L3, L2 and L1 nodes; selecting a node opens the detail sidebar with its layer and kind badge, title, meta, trait chips, budget bar, body text and close button.
- The page renders a loading skeleton, a retryable error state, an engine-not-ready note when the backend reports `available: false`, and an empty state when the graph has no nodes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` registers the page lazily. `src/memory-panel.tsx` owns the query (`invoke('memory.graph', { session })` from `@lucky/client-runtime/remote`, keyed by the active session and refetched on page activation, window focus and after consolidation), the layer tabs, budget meters, right rail and detail sidebar. `src/memory/graph.ts` derives nodes, links and layer totals from the payload with deterministic coordinates, token-overlap relate links and a collapse of atoms beyond `MAX_VISIBLE_ATOMS = 10` into a More node. `src/memory/brain-graph.tsx` renders the SVG bands, edges, search hits and keyboard navigation; `src/locales.ts` holds the bilingual copy and `src/memory-panel.module.css` the scoped styles.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/memory](../../memory/memory/README.md) — the engine-neutral memory package whose notes and knowledge files feed this graph.
- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry and refresh helper.
- [@lucky/ui-primitives](../ui-primitives/README.md) — `NavTabs`, `TextInput`, `EmptyState`, `Skeleton` and icons.
- [@lucky/client-runtime](../runtime/README.md) — the RPC client, stores, i18n and toast bus.
- [@lucky/ui-settings-general](../ui-settings-general/README.md) — the session selector that chooses which session's memory is shown.

-----

<a id="model-experience"></a>
## Model Experience

The page displays memory that other packages inject into prompts (the session `MEMORY.md`, `USER.md`, knowledge facts and the bound persona card) and its Consolidate action triggers an LLM distillation through `memory.distill`. The package itself contributes no prompt section or tool, so it adds no model context.

#### KV Cache effect

It contributes no model context, so it has no effect on the KV cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The graph always reads the bound session (`settings.sessionId`, falling back to `main`); memory from other sessions is not visible, matching the per-session isolation of notes.
- At most 10 atoms per scene are drawn on the canvas; remaining atoms collapse into a More node and are not individually selectable.
- The page refreshes on activation, window focus, manual Refresh or consolidation only; it does not subscribe to live memory updates.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
