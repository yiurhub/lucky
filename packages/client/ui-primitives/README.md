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
import { Button, Section, TextInput, SearchInput, Modal, Tabs, EmptyState, Icon } from '@lucky/ui-primitives';
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js';

<Section index={1} title="模型">
  <TextInput defaultValue="default" clearable onValueChange={onName} />
  <SearchInput placeholder="搜索模型" onValueChange={setQuery} />
  <Button variant="primary" onClick={save}>保存</Button>
</Section>
<Icon name="settings" size={16} />
```

### When to choose it

Reach for the kit before writing any element that another window already renders. A new visual treatment belongs in the primitive, not in the caller: a panel that hand-rolls a button is a panel that will drift from the theme the next time the tokens change. What does *not* belong here is anything bound to application state — `HeartbeatDot` reads the health store, so it lives one package up, in `@lucky/ui-components/heartbeat-dot.js`, rather than drag the stores into the kit.

`CodeEditor` is deliberately absent from the barrel: it pulls CodeMirror, and a barrel re-export would make every window that imports any primitive — including ask and approval, through the window shell — download it. Import it by subpath (`@lucky/ui-primitives/code-editor.js`).

### What `@lucky/ui-primitives` gives you

- **Controls** — `TextInput`, `TextArea`, `Toggle`, `Slider`, `Button`, `Link` (`controls.tsx`), plus `Dropdown`, `SearchableSelect`, `ChipInput` and `SearchInput` for choosing/searching. Every form control supports controlled (`value`/`checked`/`values`/`open`) and uncontrolled (`defaultValue`/`defaultChecked`/`defaultValues`/`defaultOpen`) usage through the exported `useControllableState` cell; value edits report through `onValueChange` (strings, numbers, ids, arrays), `Toggle` through `onCheckedChange`, and all native inputs forward their ref, accept `id`/`name`/`required`/`disabled`/`readOnly`, and expose `size` (`sm`/`md`) plus `invalid` where meaningful. Control heights follow the shared scale: `Button` is `sm` 28px (row/toolbar default), `field` 32px (in-form action beside a 32px `dsh-field`) or `md` 36px (modal CTA); `Dropdown` offers a 32px `field` form face (`variant="field"`) next to its 36px pill and 28px `sm` compact sizes. `TextInput` clear/reveal affordances hide when disabled or read-only. Prop types (`ButtonProps`, `TextInputProps`, `SearchInputProps`, …) are exported from the barrel.
- **Layout** — `Section`/`Field` for a titled group, `Card`, `DataRow`, `ChannelStrip` with `ChannelStatusTag` (the strip-head status badge), `NavTabs`/`Tabs` with controlled/uncontrolled selection (`value`/`defaultValue`/`onValueChange`) and Left/Right/Home/End navigation — `Tabs` supports an underline (default) or segmented `capsule` variant in `sm`/`md` sizes, plus `AdaptiveGridSkeleton` (with `renderItem`/`label` for custom adaptive grids) and its `useAdaptiveCount` hook. `Field` wires `htmlFor` to a single child control's `id`/`aria-describedby`/`aria-invalid`/`aria-required`, and renders validation messages with `role="alert"`.
- **Overlays** — `Modal`, `ModalShell` and `useModalPresence` for the enter/exit transition. `Modal`/`ModalShell` support `open`/`defaultOpen`/`onOpenChange`, trap Tab focus inside the top dialog, restore focus to the opener on close, lock body scroll while mounted, name the dialog through `aria-labelledby`/`aria-label`, render an optional `description`, expose `confirmLoading`/`confirmDisabled`, and ignore handled/IME keystrokes so nested comboboxes and editors keep their own Enter/Escape.
- **Comboboxes and search** — `Dropdown` (single/multi, searchable, custom values, portal positioning with viewport flip, hidden inputs for form submission) and `SearchableSelect` support controlled/uncontrolled selection and open state, wire `aria-expanded`/`aria-controls`/`aria-activedescendant` to their listbox, handle Arrow/Enter/Escape navigation (skipping disabled options), close on outside click and scroll the highlighted option into view. `SearchInput` is the shared search box (leading icon, optional `LoadingIndicator` spinner, clear button and trailing `actions` pinned to the right edge, `aria-busy`, `sm`/`md` sizes). `LoadingIndicator` is the shared ring spinner (compositor rotation, reduced-motion static) used by buttons, loading placeholders and inline status labels.
- **Window chrome** — `Titlebar` and `WindowControls` (the frameless-window buttons, over `shell.window.windowControls`), `useDragWindow` for the drag-to-move region, and `TITLEBAR_HEIGHT_VAR` — the `--ui-titlebar-h` custom property a mounted titlebar publishes its measured height under, for anything that has to sit clear of the chrome rather than assume an offset.
- **State placeholders** — `EmptyState`, `Skeleton`, `AsyncContent` (loading/error/empty in one wrapper) and `Badge`, the read-only label for states and annotations. `variant` selects filled `success` / `warn` / `error` / `info` / `neutral` / `accent`, hairline `outline` / `outline-success` / `outline-warn` / `outline-error` / `outline-business`, `solid-error`, monospace `code` or media `overlay`; `dot` prepends a status dot, `mono` switches to the code typeface, `pill` gives outline variants pill ends, and span attributes (`title`, `role`, `aria-*`) pass through. Error placeholders announce as `role="alert"`; loading placeholders set `aria-busy`.
- **`markdown-labels.js`** — `useMarkdownLabels()`: localized chrome copy (copy/copied, code/wrap/unwrap, footnotes) for dsh's `MarkdownText`, memoized per locale revision; also exported from the barrel.
- **The icon set** — `Icon` and the `IconName` union, over the inline `paths` map in `icon.tsx`; also importable by subpath (`@lucky/ui-primitives/icon.js`) so lightweight windows skip the full kit barrel.
- **`menu.js`** — the shared menu UI library, by subpath only (so dsh's menu graph never enters the barrel): `TrayMenu` (the distinct system tray right-click menu: level-1 panel + left level-2 panel component at the same height, adaptive/fixed width, scale, motion), `MenuPanel`, `MenuItem`, `MenuSeparator`, `MenuGroup`, plus dsh's anchored `Menu`, `MenuSurface`, `MenuItemButton` and types.
- **`code-editor.js`** — the CodeMirror editor, by subpath only; supports controlled `value` / uncontrolled `defaultValue` and reports edits through `onValueChange`.

### Observable success and failures

The kit renders from tokens, so a window that looks wrong is a missing or misspelled `--lucky-*` token rather than a missing class. `WindowControls` and `useDragWindow` are the two components with a runtime contract: they drive the shell's window API and are no-ops in a browser, where `shell` is `null` — which is what keeps the same components usable in a plain browser tab. Nothing here throws on a missing prop — a component with no children renders its frame.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The kit is a leaf: it imports `react` and `@lucky/client-runtime/host.js`'s null-safe `shell`, and nothing that carries application state. That is the property that lets every window — including the two lightweight MPA entries — depend on it without pulling the app graph along, and it is why the one state-bound component was pushed back out. Styling is token-first: components carry class names that resolve to `--lucky-*` variables, so the theme arrives through the cascade rather than through props, and a community dsh theme that overrides an alias token reaches these components without an edit.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The barrel — everything except the CodeMirror editor |
| [`src/controls.tsx`](src/controls.tsx) | `TextInput`, `TextArea`, `Toggle`, `Slider`, `Button`, `Link` |
| [`src/icon.tsx`](src/icon.tsx) | `Icon` and the `IconName` union, over the inline `paths` map |
| [`src/titlebar.tsx`](src/titlebar.tsx) / [`src/window-controls.tsx`](src/window-controls.tsx) | The shared window chrome and its frameless controls |
| [`src/modal.tsx`](src/modal.tsx) | `Modal`, `ModalShell`, `useModalPresence` |
| [`src/async-content.tsx`](src/async-content.tsx) / [`src/skeleton.tsx`](src/skeleton.tsx) / [`src/empty-state.tsx`](src/empty-state.tsx) / [`src/loading-indicator.tsx`](src/loading-indicator.tsx) | The loading/error/empty triad every panel repeats, plus the shared ring spinner |
| [`src/code-editor.tsx`](src/code-editor.tsx) | The CodeMirror editor — subpath-only |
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
