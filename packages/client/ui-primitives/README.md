---
description: "The shared UI kit: the controls, layout primitives, overlays, window chrome and the icon set every window composes from, so a panel never restyles a button."
kind: "package-reference"
---

# @lucky/ui-primitives

English | [中文](README.zh.md)

## Summary

`@lucky/ui-primitives` is the component kit every Lucky window builds from — the pet overlay, the console, ask, approval, the flyout and the agents shell all render the same controls, cards, modals and titlebar. It exists so a panel composes a `Button`, a `Section` or a `Modal` instead of restyling one: the dsh token vocabulary (`--lucky-*`, mapped onto Lucky's names by `@lucky/ui-theme/dsh-theme.css`) is consumed here once, and every call site inherits the theme, the focus rings and the motion. The package is presentation only — it holds no application state, makes no backend call, and owns no route; the one thing it reaches for is the shell's `window` API, for the chrome it draws.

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
import { Button, Section, Modal, Tabs, EmptyState, Icon } from '@lucky/ui-primitives';
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js';

<Section title="模型">
  <Button variant="primary" onClick={save}>保存</Button>
</Section>
<Icon name="settings" size={16} />
```

### When to choose it

Reach for the kit before writing any element that another window already renders. A new visual treatment belongs in the primitive, not in the caller: a panel that hand-rolls a button is a panel that will drift from the theme the next time the tokens change. What does *not* belong here is anything bound to application state — `HeartbeatDot` reads the health store, so it lives one package up, in `@lucky/ui-components/heartbeat-dot.js`, rather than drag the stores into the kit.

`CodeEditor` and `ConfigViewer` are deliberately absent from the barrel: they pull CodeMirror and `@uiw/react-json-view`, and a barrel re-export would make every window that imports any primitive — including ask and approval, through the window shell — download both. Import them by subpath, which is what the two specifiers above do.

### What `@lucky/ui-primitives` gives you

- **Controls** — `TextInput`, `TextArea`, `Toggle`, `Slider`, `Button`, `Link` (`controls.tsx`), plus `Dropdown`, `SearchableSelect` and `ChipInput` for choosing from a set.
- **Layout** — `Section`/`Field` for a titled group, `Card`, `DataRow`, `ChannelStrip`, `NavTabs`/`Tabs`, `AdaptiveGridSkeleton` with its `useAdaptiveCount` hook.
- **Overlays** — `Modal`, `ModalShell` and `useModalPresence` for the enter/exit transition.
- **Window chrome** — `Titlebar` and `WindowControls` (the frameless-window buttons, over `shell.window.windowControls`), `useDragWindow` for the drag-to-move region, and `TITLEBAR_HEIGHT_VAR` — the `--ui-titlebar-h` custom property a mounted titlebar publishes its measured height under, for anything that has to sit clear of the chrome rather than assume an offset.
- **State placeholders** — `EmptyState`, `Skeleton`, `AsyncContent` (loading/error/empty in one wrapper), `Badge`.
- **The icon set** — `Icon` and the `IconName` union, over the inline `paths` map in `icon.tsx`.
- **`code-editor.js` / `config-viewer.js`** — the CodeMirror editor and the JSON viewer, by subpath only.

### Observable success and failures

The kit renders from tokens, so a window that looks wrong is a missing or misspelled `--lucky-*` token rather than a missing class. `WindowControls` and `useDragWindow` are the two components with a runtime contract: they drive the shell's window API and are no-ops in a browser, where `shell` is `null` — which is what keeps the same components usable in a plain browser tab. Nothing here throws on a missing prop — a component with no children renders its frame.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The kit is a leaf: it imports `react`, the icon packages and `@lucky/client-runtime/host.js`'s null-safe `shell`, and nothing that carries application state. That is the property that lets every window — including the two lightweight MPA entries — depend on it without pulling the app graph along, and it is why the one state-bound component was pushed back out. Styling is token-first: components carry class names that resolve to `--lucky-*` variables, so the theme arrives through the cascade rather than through props, and a community dsh theme that overrides an alias token reaches these components without an edit.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The barrel — everything except the two heavy editors |
| [`src/controls.tsx`](src/controls.tsx) | `TextInput`, `TextArea`, `Toggle`, `Slider`, `Button`, `Link` |
| [`src/icon.tsx`](src/icon.tsx) | `Icon` and the `IconName` union, over the inline `paths` map |
| [`src/titlebar.tsx`](src/titlebar.tsx) / [`src/window-controls.tsx`](src/window-controls.tsx) | The shared window chrome and its frameless controls |
| [`src/modal.tsx`](src/modal.tsx) | `Modal`, `ModalShell`, `useModalPresence` |
| [`src/async-content.tsx`](src/async-content.tsx) / [`src/skeleton.tsx`](src/skeleton.tsx) / [`src/empty-state.tsx`](src/empty-state.tsx) | The loading/error/empty triad every panel repeats |
| [`src/code-editor.tsx`](src/code-editor.tsx) / [`src/config-viewer.tsx`](src/config-viewer.tsx) | The CodeMirror editor and JSON viewer — subpath-only |
| [`src/env.d.ts`](src/env.d.ts) | Pulls the `window.lucky` ambient declaration in, so the kit typechecks standalone |

### The icon set

`src/icon.tsx` keeps every glyph as one inline `paths` entry — a 24×24 outline at 1.6px stroke, drawn in `currentColor` — and `IconName` is derived from those keys, so adding an icon is one entry with no separate union to keep in sync. The curated 111-asset brand index is a different thing, and it lives in `@lucky/ui-components`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain these packages belong to.
- [contracts package](../contracts/README.md) — the `window.lucky` surface `shell` is typed from, and the `IconName`-adjacent shapes the panels pass around.
- [ui-theme package's token map](../ui-theme/src/dsh-theme.css) — where the `--lucky-*` tokens these components consume are bound to Lucky's names.

-----

<a id="model-experience"></a>
## Model Experience

None — this package composes no prompt text and registers no tool. It is the render half of the desktop client, downstream of every decision that reaches the model.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **The barrel is not free** — importing one primitive loads the whole kit's module graph. A window that needs a single control and nothing else pays for the rest.
- **It cannot hold state-bound components** — anything reading a store drags the application graph in, so such components live one package up and the kit loses the cohesion it would otherwise have.
- **Tokens are consumed, not validated** — a misspelled `--lucky-*` name resolves to nothing and renders unstyled; nothing in the build catches it.
- **It is consumed by path, not built** — the package's `exports` point at `src/`, so vite compiles these sources directly and there is no `lib/`. A consumer outside the web app's bundler cannot use it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

These components were `apps/desktop/renderer/components/primitives/` plus `components/icon.tsx`, reached through a `@renderer/ui/primitives` barrel that was itself a re-export of a re-export. The extraction collapsed three alias hops into one package specifier and, more usefully, made the kit's boundary checkable: a component that reaches for a store now fails to resolve rather than quietly coupling a window to the app. `HeartbeatDot` is the one that failed that test; it sits one package up, in `@lucky/ui-components`, which is the outcome the boundary was for.

</details>
