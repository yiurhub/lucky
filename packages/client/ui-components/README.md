---
description: "The desktop's composed widgets: the modal shell, the toast stack, the pet's action panel, the provider icon and the source-backed icon picker."
kind: "package-reference"
---

# @lucky/ui-components

English | [中文](README.zh.md)

## Summary

`@lucky/ui-components` sits one level above `@lucky/ui-primitives`: where the kit is buttons and fields, this is the widgets a window assembles them into. `form-modal/` is the modal shell every edit dialog uses, with its save-phase chrome; `toast.tsx` is the transient notice stack; `action-panel.tsx` is the pet window's right-click menu, which lists the plugin-contributed pet actions from the shared runtime registry; `provider-icon.tsx` and `icon-picker.tsx` render icons served by the registered provider sources; no icon assets are bundled here. The package is presentation with one exception — the action panel's actions go through `@lucky/client-runtime` — and it owns no state.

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

```tsx
import { FormModal, Field } from '@lucky/ui-components/form-modal/index.js';
import { ToastItem } from '@lucky/ui-components/toast.js';
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js';
import { parseDiff } from '@lucky/ui-components/diff.js';

<FormModal open={open} title="New persona" phase={phase} onConfirm={() => void submit()} onOpenChange={setOpen}>…</FormModal>;
<ProviderIcon name={p.displayName} icon={p.icon} iconUrl={p.iconUrl} size={20} />;
```

Every specifier names a file; the package declares no barrel, because a barrel here would pull every widget into a window that merely wants a toast.

### When to choose it

Reach for it when a widget is wanted by more than one window or by a package that cannot see the app tree. `form-modal`, `provider-icon`, `icon-picker`, `inspector-seal` and `heartbeat-dot` are the five the console depends on; `action-panel`, `bubble-overlay` and `toast` are the pet window's; `diff.js` is the approval window's. Nothing here is a primitive; those live one package down.

### What `@lucky/ui-components` gives you

- **`form-modal/`** — `FormModal` and `Field`, plus `useSaveAction` re-exported: the modal shell with idle/saving/success/error chrome and the minimum-hold timing that keeps a fast save perceptible. `FormModal` supports controlled `open` and uncontrolled `defaultOpen` via `onOpenChange`, optional `description`, names its dialog via `aria-labelledby`, ignores Enter while `saving`, and blocks Escape/backdrop/close dismissal for the duration of the save. `Field` wires `htmlFor` to a single child control and renders `error` as a `role="alert"` message in place of the hint.
- **`toast.tsx`** — `ToastItem`: one transient notice, animated in and out with reduced-motion respected.
- **`action-panel.tsx`** — the pet's context menu: each row is a `ctx.petActions` contribution; items are keyboard-navigable (`menuitem` + ArrowUp/ArrowDown/Home/End) and close on Escape/outside click. Built-in functions stay fixed with `退出` pinned at the bottom; visibility-triggered entries and newly registered plugin actions open in a `更多` column anchored to the `更多` row directly above `退出`. Slots are 40px with 4px gaps; the column is vertically centered in the pet window (eight rows leave 6px margins in 360px); the column scrolls on wheel with its scrollbar hidden and no pagination rows, while the fixed main column stays in place. Row tips use the shared dsh `Tooltip` primitive (portal, viewport-aware placement, delayed hover, immediate keyboard focus, reduced-motion aware) with Lucky's caret arrow and no native `title` attribute on the anchors, so only one tooltip ever shows.
- **`bubble-overlay.tsx`** — the bubble stack's animated presentation layer.
- **`provider-icon.tsx` / `icon-picker.tsx`** — provider art from the local source catalog, with a searchable picker built on `SearchInput`. `IconPicker` supports controlled `value` and uncontrolled `defaultValue`, reports through `onValueChange(icon, iconUrl)`, and shows an adaptive neutral skeleton grid while the local catalog loads. The monogram fallback uppercases single-word names; `ProviderIcon` falls back to it when an image fails to load.
- **`inspector-seal.tsx`** — the wax-stamp motif the manifest modals use, with its `InspectorSealState` vocabulary (the state union itself lives in `@lucky/client-runtime`, so the save-phase machine and the stamp cannot drift).
- **`diff.ts`** — `parseDiff`, the unified-diff parser behind the approval window's file header: one file's name, path and insertion/deletion counts.
- **Provider icons** — `ProviderIcon` renders a server-served `iconUrl` (or custom image source) with a monogram fallback; `IconPicker` filters the local source icon catalog passed by its caller.

### Observable success and failures

`FormModal` is the widget with a real contract: the caller owns `useSaveAction` and passes its `phase` down, so an action that resolves without throwing lands on `success` and one that throws lands on `error` with the thrown message; the modal surfaces that phase in its status line and confirm button. The toast stack is the opposite — a notice is fire-and-forget, and losing one under a burst is accepted rather than queued.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The package holds the widgets that sit *between* the kit and a window: they compose `@lucky/ui-primitives`, they read the runtime, and they are shape-stable across windows. The one architectural decision it encodes is that a component reading application state is still allowed — unlike `@lucky/ui-primitives`, which is a leaf — as long as the state it reads is shared rather than one window's. `heartbeat-dot.tsx` is the case that started in the kit and was pushed here for exactly that reason.

### Source map

| File | Role |
|---|---|
| [`src/form-modal/`](src/form-modal) | `FormModal`, `Field` and the `useSaveAction` re-export |
| [`src/action-panel.tsx`](src/action-panel.tsx) | The pet's right-click menu, over the UI, persona and chat stores |
| [`src/bubble-overlay.tsx`](src/bubble-overlay.tsx) | The bubble stack's animated presentation |
| [`src/toast.tsx`](src/toast.tsx) / [`src/heartbeat-dot.tsx`](src/heartbeat-dot.tsx) | Transient notice; the backend-liveness dot |
| [`src/provider-icon.tsx`](src/provider-icon.tsx) / [`src/icon-picker.tsx`](src/icon-picker.tsx) | Provider art and the searchable picker |
| [`src/inspector-seal.tsx`](src/inspector-seal.tsx) / [`src/diff.ts`](src/diff.ts) | The wax-stamp motif; the unified-diff parser |

### Icons come from local provider sources

No icon registry is bundled. `IconPicker` receives the catalog returned by the `providers.providerIcons` RPC (published by the registered provider source plugin), and `ProviderIcon` renders that `iconUrl` or a custom image source, falling back to a monogram when no art resolves.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain.
- [ui-primitives package](../ui-primitives/README.md) — the kit these widgets compose.
- [client-runtime package](../runtime/README.md) — the stores the action panel and the heartbeat dot read.

-----

<a id="model-experience"></a>
## Model Experience

No. The action panel is client UI over `ctx.petActions` contributions and the provider icon renders existing provider metadata; neither composes prompt text, registers a tool or exposes state to the model.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **No barrel, by necessity** — every consumer imports a file path; a barrel would eagerly pull every widget into windows that need only one.
- **Two widgets read state, the rest do not** — the boundary between this package and the kit is a judgement call per component, not a rule a linter can check.
- **The diff parser is minimal** — `parseDiff` describes the whole diff as one file and counts lines by their leading character; a diff whose headers it does not recognize reports `Unknown file` rather than erroring.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

These were `apps/desktop/renderer/components/` and `renderer/icons/`, whose files had accumulated a layer of re-export shims under `renderer/ui/components/` — each a two-line file forwarding to the real one, so a call site could name either path. The extraction deleted the shims, and the package boundary then settled the question the shims existed to dodge: a widget that reads application state is not a kit primitive, and `heartbeat-dot` moved from `@lucky/ui-primitives` to here on that test.

</details>
