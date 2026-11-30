---
description: "The console's shared registry, appearance hook, scoped styles and page-facing helpers; each page plugin owns its panel."
kind: "package-reference"
---

# @lucky/ui-settings

English | [中文](README.zh.md)

## Summary

`@lucky/ui-settings` holds the console's shared registry facade, appearance hook, scoped-style helper and page-facing utilities. Each page is its own client plugin package (`@lucky/ui-settings-general`, `-providers`, … `-plugins`, including the lucky-agent plugin manager) declaring `lucky.client`; the package owns its panel implementation and registers into `ctx.pages` (id, label, icon, render, prefetch, order). The shell renders whichever is selected, each as its own lazily imported chunk. `panels.tsx` keeps `HOME_PAGE`, the nav hooks, `renderPanel`/`navigateTo` and the hover prefetch (each page plugin supplies its own `prefetch`); the console's *shell* lives in `@lucky/ui-window-console`. The same registry is a third-party plugin's extension point: a bundle registers a page (or shadows a built-in with `override`) and the nav picks it up with no build. `scoped.ts` is the piece that makes the stylesheets work: the panels keep the original stylesheets' class text verbatim and `makeScoped()` swaps only the module's own tokens for their hashed names at render time.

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
import { useCapsuleItems, HOME_PAGE, prefetchPanel, renderPanel, type Page } from '@lucky/ui-settings/panels.js';
import { prefetchConsoleVendors } from '@lucky/ui-settings/prefetch-vendors.js';
import { useAppearance } from '@lucky/ui-settings/appearance.js';

const [page, setPage] = useState<Page>(HOME_PAGE);
useCapsuleItems().map(p => <NavButton icon={p.icon} label={p.label} onClick={() => { prefetchPanel(p.value); setPage(p.value) }} />);
const body = renderPanel(page, setPage);
await prefetchConsoleVendors();         // warm the heavy editors before opening
```

The named surface is small on purpose — the console shell imports the registry, the appearance hook and the vendor prefetcher, and every panel implementation stays internal so one can be reorganised without touching a caller. The console's *shell* (the titlebar, the nav strip, the panel seat) is `@lucky/ui-window/console.js`; this package supplies the panels the page plugins render and the registry they register into.

### When to choose it

Reach for it from the console window. It is not a component library: a panel is a full page that reads the runtime's stores and talks to the backend through the HTTP API clients, and it assumes the console's chrome (the shared titlebar, the nav strip). Nothing here is reusable in the pet window, and nothing here is a primitive — those are two packages down.

### What `@lucky/ui-settings` gives you

- **`panels.js`** — the `Page` type (a page id), `HOME_PAGE`, the `pages` registry, `useCapsuleItems()`, `renderPanel(page, navigate)`, `navigateTo(page)` and `prefetchPanel(page)` for warming one panel's chunk before it is selected.
- **`prefetch-vendors.js`** — `prefetchConsoleVendors()`: load the editor, chart and diff-viewer chunks before a panel that needs them opens, so the first open does not flash a skeleton.
- **`appearance.js`** — `useAppearance()` and the nav-mode accessors: side or top nav, collapsed or not, persisted per window.
- **`scoped.ts`** — `makeScoped(styles)`, the class-name scoper every panel renders through.
- **`color.ts`** / **`tools/shared.js`** — the small cross-page helpers (theme-alpha tints, catalog-hit types, row timing) shared by more than one page.
- **The panels** — `general/` (session, effort, workdir, hotkeys, voice model), `personas/`, `memory/` (with its force graph), `sessions/` (charts, diff viewer, occupancy), `usage/` (KPIs, heatmap, trend, tables), `tools/` (MCP, skills, the hub), `providers/` (catalogue, add/edit modals, usage scripts), `tts/` (the engines and the per-provider voice library behind them), `gateway/` (platforms, logs, metrics), `backend/`, `permissions/`, `about/`.

### Observable success and failures

Every panel follows the same contract: a read that fails resolves to `null` or an `ok: false` envelope and the panel renders its `EmptyState` rather than throwing. The one gate they share is the health store — a panel that fired its reads at mount would log a failure on every launch, because the console is created hidden and warmed before the backend answers, and the backend's HTTP listener binds before the dsh host a session read needs has settled. A panel that reads sessions waits for `hostReady` as well as `live`. Panels subscribe to the server-event socket and re-read on the events that concern them, so a change made elsewhere lands without a manual refresh.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

A panel is a leaf: it renders, it reads the runtime's stores, and it calls the backend — it never reaches into another panel. The registry is the only place that knows the set, so adding a panel is one array entry and one `render` function. Each panel is a `lazy()` chunk of its own, which is why `prefetch-vendors.ts` exists as an explicit warm-up for the vendors they share rather than a static import.

### Source map

| Path | Role |
|---|---|
| [`src/panels.tsx`](src/panels.tsx) | The panel registry — the one place that knows the set |
| [`src/scoped.ts`](src/scoped.ts) | `makeScoped` — maps a CSS module's tokens without rewriting class lists |
| [`src/prefetch-vendors.ts`](src/prefetch-vendors.ts) | Warms the editor/viewer chunks |
| [`src/general/`](src/general) | Session, effort, workdir, hotkeys, voice model |
| [`src/providers/`](src/providers) | The model catalogue and its add/edit/usage-script modals |
| [`src/tools/`](src/tools) | MCP, skills and the registry hub |
| [`src/sessions/`](src/sessions) | Charts, the diff viewer, context occupancy |
| [`src/usage/`](src/usage) | KPIs, heatmap, trend, request/model/provider tables |
| [`src/gateway/`](src/gateway) | Messaging platforms, logs, metrics |
| [`src/memory/`](src/memory) | The knowledge base and its force graph |
| [`src/tts/`](src/tts) | The voice library behind an engine's voice, grouped by provider |
| [`src/assets/platforms/`](src/assets/platforms) | The gateway platform marks |

### The readiness gate

The console is created hidden at boot and shown on demand, so its panels mount before the backend has finished starting. Panels that read at mount therefore see a backend that is not there yet — the earlier behaviour was a `GET /api/v1/sessions failed` on every launch. The gate is the health store: `live` for the backend answering at all, and `hostReady` — the backend's own `host: 'ready'` verdict — for the panels whose read needs the dsh host, because a session read in that window comes back empty and a bind 404s. Panels read on that edge, and again on the server events that concern them.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain.
- [client-runtime package](../runtime/README.md) — the stores and API clients every panel uses.
- [ui-primitives package](../ui-primitives/README.md) — the kit the panels are built from.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, but broadly: this is where the user configures what the model sees. The general panel's persona and effort selection, the memory panel's knowledge base, the tools panel's enabled set and the providers panel's model catalogue all shape a turn — none of them composes prompt text itself.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **Panels are large files** — `provider-add-modal.tsx` and `hub-search.tsx` are each near a thousand lines. They were moved verbatim rather than split, so the size is inherited, not introduced.
- **The registry is runtime-extensible** — the built-ins register at module load, and a Lucky plugin bundle (loaded before the console renders) can add a page or shadow a built-in; the nav and the page seat follow the registry, not a build-time list.
- **Panels read the backend directly** — over HTTP, which is what lets the same panel render in a browser tab and in a desktop window.
- **No tests** — the panels are covered by running the console; there is no render suite.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

These 75 files were `apps/desktop/renderer/ui/settings/`, reached through `@renderer/ui/settings/*` — with a second copy of the window wrappers under `renderer/pages/window/` that the older `@renderer/ui/window/*` shims forwarded to. The extraction is what made the console's dependency list legible: it needed `@lucky/ui-primitives`, `@lucky/client-runtime` and `@lucky/contracts`, plus exactly five widgets and the stage controller — and those five plus the controller are why `@lucky/ui-components` and `@lucky/live2d-stage` exist as packages today.

</details>
