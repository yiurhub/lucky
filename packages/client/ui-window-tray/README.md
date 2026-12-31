---
description: "The Tray popup window: the desktop tray's right-click menu, built from window-plugin and host-plugin rows."
kind: "package-reference"
---

# @lucky/ui-window-tray

English | [中文](README.zh.md)

## Summary

The Tray popup window, contributed as a client plugin. Any client plugin
(not just window plugins) can register rows on `ctx.trayItems`; the tray
document boots the built-in plugins that contribute to the tray window and
loads installed bundles after its first paint (never holding the popup behind
the manifest fetch), merged with host-plugin rows from the `tray.menu` RPC. Rendering goes through the shared
`TrayMenu` component from `@lucky/ui-primitives/menu.js` (dsh menu primitives). Each row supports `{ icon (component or node),
label, group, order, type, checked, enabled, visible, danger, panel, run,
keepOpen }`; `panel` is a React component rendered as the level-2 panel to the
left of the level-1 panel at the same height.
`ctx.trayMenuConfig` sets an optional fixed `width` or `scale` (omitted =
content-adaptive). The row context carries `petVisible`, `isVisible(name)` and
`petAvailable` (from the shell, true only while the followed session's persona
resolves to an installed Live2D model), so the pet show/hide row hides when no
model exists to display. Styling reads the shared `--lucky-alias-*` tokens so the
popup follows the global theme.
