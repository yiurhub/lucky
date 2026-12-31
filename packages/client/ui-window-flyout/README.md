---
description: "The pet window's transient menu flyouts, contributed as a client plugin."
kind: "package-reference"
---

# @lucky/ui-window-flyout

English | [中文](README.zh.md)

## Summary

The `flyout` window plugin renders the pet window's transient menu panels (`personas`, `tts`, `models`) in one frameless transparent OS window. Every kind shares one surface, geometry, motion and interaction spec built on the dsh menu primitives from `@lucky/ui-primitives/menu.js` (`MenuPanel`, `MenuItem`, `MenuSeparator`).

## Unified flyout spec

- **Surface and size** — one dsh menu surface (`MenuSurface` material + `--dsw-elevation-prominent` shadow + `--dsw-radius-lg`), 240px fixed card width, max height 320px with an internal scroll viewport, 4px card padding and a 10px transparent window inset for the shadow. All three flyouts use the same box.
- **Rows and typography** — 34px minimum row height, 6px/8px row padding, 12px row radius, 13px/20px type, dsh hover/focus fill; section labels are 11px/15px tertiary text with a tabular count; empty and loading states share the same row height and centered 13px/20px tertiary copy. TTS control rows use the same geometry: flexible label, 32px value column and a 104px right-aligned control slot, with shared `Toggle` / `Slider` / `Skeleton` primitives.
- **Placement and reveal** — the renderer measures its own panel and reports the border box through `shell.flyout.resize()`. Main (`apps/desktop/src/flyout.ts`) reveals the window at that exact size after `ready-to-show`, centered on the pet window on both axes and clamped to the display work area; later fits (skeleton to loaded content) re-center the same window. Only one flyout exists at a time.
- **Motion** — one shared 160ms fade + 4px rise entrance; menu rows and the expression stack action use 120ms color transitions and a 0.985 active press. `prefers-reduced-motion` removes the entrance and movement while keeping state color changes.
- **Interaction** — Escape closes; window blur closes after the focus-settle window; ArrowUp/ArrowDown/Home/End walk menu rows while form controls keep their own keys; a persona selection binds and closes the flyout; the persona list offers only personas whose bound (`live2d_model`) or id-matched Live2D model is installed (the shared `@lucky/live2d/persona-model.js` predicate); model motion/expression rows stay open for repeated playback and expression rows expose a trailing `+` stack action.
- **Data channels** — the window has no `StoresProvider`. Seed values and live updates travel on the same-origin `BroadcastChannel('lucky:flyout')`; TTS also re-reads persisted settings and listens for `settings:updated`, and personas/models refresh on `personas.changed` / `config.changed` / `live2d.changed`.

## Source map

| File | Role |
|---|---|
| `src/client.tsx` | Client plugin entry; mounts `FlyoutRoot` for the `flyout` document |
| `src/flyout.tsx` | The three panels and the shared shell, sizing, keyboard and control-row helpers |
| `src/flyout.module.css` | The unified surface and motion rules |

## Known limitations

- Content is measured in CSS pixels and centered over the pet window; it does not anchor to the individual action-panel icon that opened it.
- Model and persona rows do not have type-ahead search; long lists scroll within the 320px maximum height.
