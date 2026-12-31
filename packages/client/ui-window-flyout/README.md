---
description: "The flyout window plugin: transient persona, voice and Live2D motion/expression menus opened from the pet window."
kind: "package-reference"
---

# @lucky/ui-window-flyout

English | [中文](README.zh.md)

## Summary

Flyout windows provide the pet's transient menus — persona picker, voice controls and Live2D motions and expressions — in a small transparent window that fits itself to the content and centers over the companion. All menu kinds share one surface, row geometry, entrance motion and keyboard contract, and only one flyout is open at a time. It closes on Escape, on selection, or when focus leaves the window.

<a id="use-this-package"></a>
## Use this package

`package.json` declares `lucky.client` with `windows: ["flyout"]` and exports `./client`. The plugin runs only in the `flyout` document (`ctx.windowName === 'flyout'`), reads the `kind` query parameter, lazy-loads `FlyoutRoot` with the shared console stylesheet and mounts it through `mountWindow` without a window frame. An unknown `kind` renders an empty "unknown panel" state.

- **Personas** — lists only personas whose bound `live2d_model` or id-matched model is installed (`personaHasLive2dModel` from `@lucky/live2d/persona-model.js`), marks the current persona, and on selection asks the persistent pet window to bind that persona for the session (`requestPersonaBind` on the persona channel) then closes. It refreshes on `personas.changed`, `config.changed` and `live2d.changed` server events and shows skeleton rows while loading.
- **Voice** — four control rows: enable voice, auto-play, volume (0–1, step 0.05) and speech rate (0.5–2, step 0.1). Each change writes persisted settings through `updateSettings`; the panel re-reads settings on mount, on flyout state pushes and on `settings:updated`.
- **Motions & expressions** — loads the bound model descriptor and lists motions and expressions; selecting a motion plays it through `dispatchLive2D`, selecting an expression replaces the current one, and the trailing `+` button stacks it. The panel stays open for repeated playback.

All three panels share one layout spec:

- **Surface and size** — one dsh `MenuPanel` surface, a fixed 240px card width, a scroll viewport capped at 312px, 4px card padding and a 10px transparent window inset for the shadow.
- **Rows and typography** — 34px minimum row height, 6px/8px row padding, 12px row radius, 13px/20px type and the dsh hover/focus fill; section labels use 11px/15px tertiary text with a count; empty and loading rows keep the same height with centered 13px/20px tertiary copy. Voice control rows use a flexible label, a 32px value column and a 104px right-aligned control slot with the shared `Toggle`, `Slider` and `Skeleton` primitives.
- **Motion** — one 160ms fade + 4px rise entrance; menu rows and the expression stack button use 120ms color transitions and a 0.985 active press; `prefers-reduced-motion` drops the entrance and movement while keeping state color changes.
- **Interaction** — Escape closes; ArrowUp, ArrowDown, Home and End move between enabled `menuitem` rows unless focus is inside a form control; the window closes on blur after the shell's focus-settle window.
- **Data channels** — the window has no `StoresProvider`; seed values and live updates travel on `BroadcastChannel('lucky:flyout')` (`onFlyoutState`), while `shell.flyout.open`, `close` and `resize` drive the OS window.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The flyout document picks one panel from the `kind` query parameter (`FlyoutRoot`) and shares `FlyoutShell`, `FlyoutSection`, `FlyoutControlRow`, `useFitWindow` and `useFlyoutKeyboard`. A `ResizeObserver` on the root reports the measured border box through `shell.flyout.resize()`, skipping unchanged sizes; the desktop main process clamps the size to its 420×600 hard cap, reveals the window after `ready-to-show` at the measured size, centers it over the pet window and re-centers on later fits. Only the current flyout's renderer may resize its window.

`PersonaFlyout` opens its own server-event socket through `connectEvents` because the flyout has no shared store providers, and delegates the bind write to the persistent pet window so closing the transient flyout cannot abort the request. `TtsFlyout` treats persisted settings as the source of truth and re-reads them on every state push and `settings:updated` event. `ModelsFlyout` loads `currentPersona()` and `live2dModel()` and reacts to the `models` state payload carrying a `personaId`. An unknown `kind` falls through to `UnknownFlyout`, an empty panel rather than an error.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Client plugin entry; reads `kind` and mounts `FlyoutRoot` for the `flyout` document |
| [`src/flyout.tsx`](src/flyout.tsx) | The three panels, unknown fallback, shared shell, measurement, keyboard and control-row helpers |
| [`src/flyout.module.css`](src/flyout.module.css) | Unified surface, row geometry and motion rules |
| [`src/locales.ts`](src/locales.ts) | `flyout` namespace messages in Chinese and English |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-window-pet package](../ui-window-pet/README.md) — opens flyouts from its action panel and performs the persona bind write.
- [ui-primitives package](../ui-primitives/README.md) — the menu primitives, `Toggle`, `Slider`, `Skeleton` and `Icon` used by the panels.
- [live2d package](../../live2d/live2d/README.md) — `personaHasLive2dModel` and the Live2D model metadata the pickers read.
- [ui-window package](../ui-window/README.md) — `mountWindow` and the shared console stylesheet the flyout loads.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a window only and contributes no model context.

#### KV Cache effect

None — the flyout edits local UI settings and Live2D playback and never alters the model prompt or conversation prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe how the flyout fits into the pet window. They are current package constraints, not a task backlog.

- **Placement is centered, not anchored** — content is measured in CSS pixels and centered over the pet window rather than anchored to the action-panel icon that opened it.
- **No type-ahead search** — long persona, motion or expression lists scroll inside the 312px viewport instead of filtering as you type.
- **Model resources load on open** — the motions and expressions panel refreshes on a flyout state push but does not listen for live model changes while it stays open.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
