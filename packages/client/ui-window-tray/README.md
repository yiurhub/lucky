---
description: "The tray popup window plugin: the desktop tray's right-click menu, merged from window-plugin and host-plugin rows."
kind: "package-reference"
---

# @lucky/ui-window-tray

English | [中文](README.zh.md)

## Summary

The tray popup renders Lucky's desktop tray right-click menu. Client plugins contribute rows through `ctx.trayItems` and host plugins add rows over the `tray.menu` RPC; the popup merges them, evaluates visibility and checked or enabled state against the shell's live context, and sorts them into groups. It shows the pet show/hide row only when a model is available, and plugin config can pin the menu width or scale.

<a id="use-this-package"></a>
## Use this package

`package.json` declares `lucky.client` with `windows: ["tray"]` and exports `./client` (the plugin entry), `./tray.js` (`TrayMenu`) and `./model.js` (pure model helpers). In the tray document (`ctx.windowName === 'tray'`) the plugin mounts `TrayMenu` into `#app` directly — no shared window frame or providers — and unmounts it when its effect disposes. The tray entry in `apps/web/src/entries/tray.tsx` boots only plugins whose manifest includes `tray` or `*` and defers installed plugin bundles until after the built-in rows are live (`deferThirdParty`), so the popup never waits on the manifest fetch.

A row registered on `ctx.trayItems` carries `{ icon (component or node), label, group, order, type, checked, enabled, visible, danger, panel, run, keepOpen }`. `label`, `checked`, `enabled` and `visible` may be values or functions of the row context; `type: 'separator'` renders a separator; `panel` is a React component rendered as the level-2 panel to the left of the level-1 panel at the same height; `keepOpen` keeps the menu open after the action. Rows share a `group` (default `plugins`) and sort by `order` (default `100`) then registration sequence; adjacent separators collapse and leading or trailing separators are trimmed. Host-plugin rows from `tray.menu` carry serialized fields (`id`, `label`, `icon` name, `group`, `order`, `type`, `checked`, `enabled`) and route clicks back through `tray.click`.

The row context exposes `petVisible`, `petAvailable` (true only while the followed session's persona resolves to an installed Live2D model) and `isVisible(name)`. The pet plugin uses these to hide its show/hide row when no model exists and to switch its label between Show character and Hide character; the console plugin contributes the Console row that opens the console window. Left-clicking the tray icon runs the first action registered on `ctx.trayClick` with the same context, and the shell queues a cold click until the document calls `shell.tray.ready()`. `ctx.trayMenuConfig` layers `width` (clamped 140–480px) or `scale` (clamped 0.75–1.75) in registry order; omitting both lets the menu size to its content. Styling reads the shared `--lucky-alias-*` tokens so the menu follows the global theme.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The package separates a pure model from the React adapter. `buildTrayModel` in [`src/model.ts`](src/model.ts) takes the registered `ctx.trayItems` entries, the host `TrayMenuItem` rows, the live `TrayMenuContext` and a host click dispatcher; it resolves every predicate, collapses separators, groups rows by `group`, and sorts sections by their lowest row order then registration sequence. `mergeTrayConfig` folds registered `TrayMenuConfig` values in order and clamps width and scale. Because the model is pure, it is unit-tested without React.

`TrayMenu` in [`src/tray.tsx`](src/tray.tsx) subscribes to the client registries with `useRegistry`, reads the locale revision so labels re-resolve on language changes, and listens to the shell's `tray:open` and `tray:activate` events, applying the published visibility snapshot before each open. Host rows are fetched from `tray.menu` on every open (and once after the first paint when the menu starts closed), with structural equality skipping redundant state updates. A host row click calls `tray.click` with its id and ignores failure so the menu still closes. Resolved rows go to the shared `TrayMenu` view from `@lucky/ui-primitives/menu.js`, whose `onFit` and `onClose` callbacks call `shell.tray.fit` and `shell.tray.close`.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Client plugin entry: mounts `TrayMenu` into `#app` in the tray document |
| [`src/tray.tsx`](src/tray.tsx) | React adapter: registries, shell events and state, host RPC rows, fit and close wiring |
| [`src/model.ts`](src/model.ts) | Pure row resolution, grouping and sorting, separator cleanup and config merging |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-primitives package](../ui-primitives/README.md) — the shared `TrayMenu`, `MenuPanel` and `MenuItem` primitives.
- [ui-window-pet package](../ui-window-pet/README.md) — contributes the pet show/hide and Quit rows.
- [ui-window-console package](../ui-window-console/README.md) — contributes the Console row.
- [runtime package](../runtime/README.md) — `ctx.trayItems`, `ctx.trayMenuConfig`, `ctx.trayClick` and the shell bridge.
- [contracts package](../contracts/README.md) — the serialized `TrayMenuItem` shape shared with host plugins.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a window only and contributes no model context.

#### KV Cache effect

None — the tray menu only dispatches local UI actions and never alters the model prompt or conversation prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what kinds of rows the tray menu can carry and when they appear. They are current package constraints, not a task backlog.

- **Host-plugin rows are data-only** — `TrayMenuItem` rows from `tray.menu` cannot supply level-2 panels, `run` callbacks, `danger` styling or `keepOpen`.
- **Visibility is a snapshot at open time** — row predicates evaluate against the shell state published when the menu opens; changes made while it stays open are not pushed.
- **Installed plugin rows arrive after first paint** — installed bundles load after the built-in rows are live, so their rows can appear a moment after the popup opens.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
