---
description: "The Console window plugin: the shared settings sidebar, page host and tray row that opens the settings window."
kind: "package-reference"
---

# @lucky/ui-window-console

English | [中文](README.zh.md)

## Summary

The Console is Lucky's settings window: a sidebar with the persona avatar capsule, page list and collapse rail (or a compact top capsule), a host for the lazily loaded settings pages, a connection indicator and the toast stack. It opens Home immediately, keeps visited pages mounted, and shows a per-panel retry card when one page fails. In the tray menu it contributes the Console row that opens this window.

<a id="use-this-package"></a>
## Use this package

`package.json` declares `lucky.client` with `windows: ["console", "tray"]` and exports `./client`. In the tray document (`ctx.windowName === 'tray'`) the plugin registers `core:console` in the `windows` group at order 20 with the console icon and the localized label; its action opens the console window through `openShellWindow('console')`. In the `console` document it lazy-loads `Settings` together with the shared console stylesheets and mounts it through `mountWindow(render, true)`, which wraps the body in the standard window frame (titlebar and window providers); the inner `WindowShell` suppresses its own titlebar.

Navigation comes from the `pages` registry in `@lucky/client-runtime/plugins/host.js`. Home is the first page; pages with `placement: 'bottom'` sit in the plugins footer in the side layout or after a separator at the end of the capsule in the top layout, and a page whose plugin unregisters while selected falls back to Home. The Appearance preference chooses the `side` or `top` layout and whether the sidebar is collapsed; in the collapsed rail, right-clicking the avatar reveals the expand affordance. Hovering a page prefetches its chunk, the Home chunk is prefetched on mount, and shared panel vendor chunks are warmed when the browser is idle.

The avatar capsule shows the current persona's avatar or initial, a `HeartbeatDot` liveness indicator, the persona name and the followed session id. A `!` warning appears beside the name only when a persona is loaded, the session is live and `hasModel` is explicitly `false` — neither the persona's bound `live2d_model` nor its id-matched model is installed — and never while the load is pending. The connection pill follows the health probe with dsh's `ConnectionIndicator` timing: a reconnect state stays visible for at least 800 ms and a recovered state confirms for two seconds; clicking reconnect reloads the window. Notices from the `ui:toast` bus render in a body-level portal so they stack above dialogs.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The window is a host over the settings page registry, not a page itself. `Settings` reads `useRegistry(pages)` from `@lucky/ui-settings/panels.js`, tracks the selected page, and renders each visited page inside its own `Suspense` boundary and per-panel `PanelBoundary` error boundary. Visited panels stay mounted and inactive ones are hidden with `display: none`, so state and animations survive page switches; after 800 ms a shown panel gets `is-cached` so CSS entrance animations do not replay on redisplay. A panel that throws renders an inline retry card instead of unmounting the window.

`useInit()`, `useHealthProbe()` and the persona, UI and health stores supply the data. Because every OS window has its own in-process `bus`, the window subscribes to `ui:toast` and routes notices into this window's UI store; the toast stack is portalled to `document.body` so it paints above body-level modal masks. `useAppearance` owns the navigation mode and collapsed state.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Client plugin entry: tray row in the tray document, window mount in the console document |
| [`src/console.tsx`](src/console.tsx) | `Settings`: navigation layouts, avatar capsule, connection pill, panel host and toasts |
| [`src/locales.ts`](src/locales.ts) | `console` namespace messages in Chinese and English |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-window package](../ui-window/README.md) — `mountWindow`, the standard window frame and the console stylesheets.
- [ui-settings package](../ui-settings/README.md) — the page registry, panel rendering and appearance state the Console hosts.
- [ui-primitives package](../ui-primitives/README.md) — the icons, empty states and loading indicators the frame composes.
- [runtime package](../runtime/README.md) — the stores, plugin registries, health probe and i18n the Console reads.
- [ui-window-tray package](../ui-window-tray/README.md) — the tray window that hosts the Console row.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a window only and contributes no model context.

#### KV Cache effect

None — settings navigation and panels never modify the model prompt or conversation prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define how the Console behaves for page authors and users. They are current package constraints, not a task backlog.

- **Top-layout tabs are icon-only** — page labels are exposed only as tooltips and accessible names, not as visible text in the top capsule.
- **Visited pages stay mounted** — every page opened in the window keeps its state and resources alive, hidden, until the window closes.
- **The persona warning is binary and late** — it appears only after `hasModel` resolves to `false` for a loaded, live persona, and it covers only the followed session's current persona.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
