---
description: "The client domain map: the shapes the desktop shell's main process and preload and the web application's windows all agree on — passed by package, never by one tree reaching into another's sources."
kind: "package-group"
---

# client/ — the desktop client's shared contracts

English | [中文](README.zh.md)

## Summary

`apps/desktop` is one Electron shell with two runtime contexts — the main process and the sandboxed preload — and the browser windows it loads run the web application, `apps/web`, as a third: none of them can import another's sources, because the shell is bundled by `tsdown` for node, the application by its own vite build for the browser, and the preload bridges the two across a context-isolation boundary. Every value they must agree on (window sizing, the IPC envelope shapes, the ask/approval payloads, the dsh host state) therefore lives here, in a package each of them declares as a dependency and imports by name. This group holds that contract surface, plus the UI and runtime packages the windows are built from.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Most packages here are libraries — controls, stores, the conversation surface and the Live2D runtime. The client plugin packages (`ui-theme`, `theme-sync`, `client-plugins-hmr`, `ui-settings-*`, `ui-window-*`) declare `lucky.client` and register their contribution on the browser context the web app boots; the app's vite build reads those manifests into its composition. The domain is consumed by that vite build and by `apps/desktop`'s `tsdown` pass for the main process and the preload, not by the dsh tree.

| Package | Role | ctx key |
|---|---|---|
| [`contracts/`](contracts/README.md) | The desktop client's shared shapes — window metrics, IPC envelopes, ask/approval/config schemas and the dsh host-state channel | — |
| [`runtime/`](runtime/README.md) | The windows' application layer — the backend API clients, the stores, the event bus, TTS/voice and the cross-cutting helpers | — |
| [`ui-theme/`](ui-theme/README.md) | The dsh token stylesheet every window loads, and the runtime that applies the mode and the dsh page's token overrides | — |
| [`ui-primitives/`](ui-primitives/README.md) | The shared UI kit — controls, layout primitives, overlays, window chrome and the icon set every window composes from | — |
| [`ui-components/`](ui-components/README.md) | The composed widgets above the kit — the modal shell, the toast stack, the pet's action panel, provider icon and source-backed icon picker | — |
| [`chat/`](chat/README.md) | The pet's conversation surface — the streamed bubble, the composer and its triggers, and the SSE turn client | — |
| [`live2d-stage/`](live2d-stage/README.md) | The pet's Live2D runtime — the stage controller and the React binding that mounts it | — |
| [`ui-settings/`](ui-settings/README.md) | The console's shared panel implementations and page registry | — |
| [`ui-settings-*/`](ui-settings-general/README.md) | One console page per package, each declaring `lucky.client` and registering into `ctx.pages` | — |
| [`ui-window/`](ui-window/README.md) | The window documents, shared frame, providers and console stylesheet | — |
| [`ui-window-*/`](ui-window-pet/README.md) | One window per package, each declaring `lucky.client` and registering into `ctx.windows` | — |
| [`theme-sync/`](theme-sync/README.md) | The theme preference's backend sync plugin | — |
| [`client-plugins-hmr/`](client-plugins-hmr/README.md) | Installed-plugin hot reload | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [Web app](../../apps/web/README.md) — the application that renders these packages in a browser and inside the shell.
- [Desktop app](../../apps/desktop/README.md) — the shell around that application.
- [settings/ family](../settings/README.md) — where the `Live2DConfig` / `McpServerSpec` shapes these re-export are actually owned.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The domain exists because of the bundle boundary, not because of a capability: `apps/desktop/src` and `apps/web` are two separate TypeScript programs with disjoint module graphs, so a shape both need has no home inside either. Before this package the shapes lived under `apps/desktop/src/shared/` and the renderer reached into them through an alias — which is exactly the cross-tree path import CLAUDE.md forbids, and which broke silently the moment the preload's module format (CJS) diverged from the package's (ESM). Anything shared across the boundary goes through `exports` here.

</details>
