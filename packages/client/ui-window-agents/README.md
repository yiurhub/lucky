---
description: "Client plugin for the Agents window: the titlebar and waiting shell above the embedded dsh web app, plus its tray row."
kind: "package-reference"
---

# @lucky/ui-window-agents

English | [中文](README.zh.md)

## Summary

`@lucky/ui-window-agents` serves the Agents window and its tray entry. In the `agents` document it mounts `AgentsShell`, the standard titlebar and a waiting placeholder, and reports the measured titlebar height so the desktop main process can place the dsh web app beneath it in a child view. In the `tray` document it registers the `core:agents` row and left-click activation that open the Agents window. The embedded dsh app is a separate document owned by the main process; this package renders only the chrome and readiness state.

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

The package declares `lucky.client` (`platform: "web"`, `windows: ["agents", "tray"]`) and exports `./client` → `src/client.tsx`. In `tray`, `apply(ctx)` contributes the `core:agents` tray row (group `windows`, order 30, `nav-agents` icon, localized label) that calls `openShellWindow('agents')`, and registers the same action for tray left-click. In `agents`, it lazily loads `AgentsShell` with `@lucky/ui-window/style-console.css` and mounts it through `WindowProviders` and `mountWindow` from `@lucky/ui-window`. No user configuration is required.

The desktop main process (`apps/desktop/src/agents-dsh.ts`) pushes `DshHostState` (`{ generation, url }`) over the `DSH_HOST_STATE_CHANNEL` (`agents-dsh:state`) shell event and receives the titlebar height on `AGENTS_TITLEBAR_CHANNEL`; `AgentsShell` calls `shell.window.setTitlebarHeight()` with the measured `.ui-titlebar` height on mount and whenever a `ResizeObserver` sees it change.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` exports `name` and `apply(ctx)`. It branches on `ctx.windowName`: in `tray` it registers the tray item and left-click through `ctx.trayItems.register` / `ctx.trayClick.register` inside `ctx.effect`; in `agents` it mounts the lazy `AgentsShell` inside `WindowProviders` and `Suspense`; any other document is a no-op.

`src/agents.tsx` renders `Titlebar` with `variant="standard"` and title `Lucky Agents` when `shell` exists, and a waiting placeholder (app icon, `LoadingIndicator`, localized `starting` text) until the host state arrives. State updates from `DSH_HOST_STATE_CHANNEL` are deduped by `generation` and `url`, so republished snapshots do not re-render. `src/locales.ts` registers the `agents` namespace with `zh` and `en` messages for `tray.agents` and `starting`.

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Plugin entry: tray row registration and Agents document mount |
| [`src/agents.tsx`](src/agents.tsx) | `AgentsShell`: titlebar, height reporting, host-state wait |
| [`src/locales.ts`](src/locales.ts) | `agents` locale namespace (`tray.agents`, `starting`) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-window package](../ui-window/README.md) — `WindowProviders`, `mountWindow`, and the shared console stylesheet.
- [contracts package](../contracts/README.md) — `DshHostState`, the host-state channel, and the titlebar channel.
- [ui-primitives package](../ui-primitives/README.md) — `Titlebar` and `LoadingIndicator`.
- [ui-window-tray package](../ui-window-tray/README.md) — the tray menu that hosts the `core:agents` row.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no model context. The embedded dsh web app is a separate document owned by the desktop main process and supplies its own model-facing surfaces.

#### KV Cache effect

None; this window renders chrome and a waiting state, not conversation content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the Agents window needs special care. They are current constraints, not a task backlog.

- Without the desktop shell (`window.lucky` absent) the agents document omits the titlebar and stays on the waiting placeholder, because host state is pushed by the main process.
- The agents document owns only the titlebar and placeholder; the embedded app view's placement, URL rewriting, and readiness belong to the desktop main process.
- The window's localized strings cover only `zh` and `en`; other locales have no dedicated copy in this package.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
