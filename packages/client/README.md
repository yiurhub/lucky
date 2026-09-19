---
description: "The client domain map: the shapes the desktop app's main process, preload and renderer all agree on — passed by package, never by one tree reaching into another's sources."
kind: "package-group"
---

# client/ — the desktop client's shared contracts

English | [中文](README.zh.md)

## Summary

`apps/desktop` is one Electron app with three runtime contexts — the main process, the sandboxed preload and the browser renderer — that cannot import each other's sources: the main process is bundled by `tsdown` for node, the renderer by vite for the browser, and the preload bridges the two across a context-isolation boundary. Every value they must agree on (window sizing, the IPC envelope shapes, the ask/approval payloads, the dsh host state) therefore lives here, in a package each of them declares as a dependency and imports by name. This group holds that contract surface and nothing that behaves.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Every package here is a library: none registers a `ctx` service, ships a composition row, or owns state. The domain has no `ctx` key of its own — the packages are consumed by `apps/desktop`'s two build passes (vite for the renderer, tsdown for the main process), not by the dsh tree.

| Package | Role | ctx key |
|---|---|---|
| [`contracts/`](contracts/README.md) | The desktop client's shared shapes — window metrics, IPC envelopes, ask/approval/config schemas and the dsh host-state channel | — |
| [`runtime/`](runtime/README.md) | The renderer's application layer — the backend API clients, the stores, the event bus, TTS/voice and the cross-cutting helpers | — |
| [`ui-theme/`](ui-theme/README.md) | The dsh token stylesheet every window loads, and the runtime that applies the mode and the dsh page's token overrides | — |
| [`ui-primitives/`](ui-primitives/README.md) | The shared UI kit — controls, layout primitives, overlays, window chrome and the icon set every window composes from | — |
| [`ui-components/`](ui-components/README.md) | The composed widgets above the kit — the modal shell, the toast stack, the pet's action panel — and the curated icon index | — |
| [`chat/`](chat/README.md) | The pet's conversation surface — the streamed bubble, the composer and its triggers, and the SSE turn client | — |
| [`live2d-stage/`](live2d-stage/README.md) | The pet's Live2D runtime — the stage controller and the React binding that mounts it | — |
| [`ui-settings/`](ui-settings/README.md) | The console — every settings panel behind one registry | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [Desktop app](../../apps/desktop/README.md) — the shell that consumes these packages.
- [settings/ family](../settings/README.md) — where the `Live2DConfig` / `McpServerSpec` shapes these re-export are actually owned.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The domain exists because of the bundle boundary, not because of a capability: `apps/desktop/src` and `apps/desktop/renderer` are two separate TypeScript programs with disjoint module graphs, so a shape both need has no home inside either. Before this package the shapes lived under `apps/desktop/src/shared/` and the renderer reached into them through an alias — which is exactly the cross-tree path import CLAUDE.md forbids, and which broke silently the moment the preload's module format (CJS) diverged from the package's (ESM). Anything shared across the boundary goes through `exports` here.

</details>
