---
description: "The windows' theme: the dsh design-token stylesheet every window loads, the light/dark/system runtime behind ctx.theme, and the bridge that mirrors the dsh page's token overrides."
kind: "package-reference"
---

# @lucky/ui-theme

English | [中文](README.zh.md)

## Summary

`@lucky/ui-theme` owns Lucky's global style-token layer. Every window paints from the `--lucky-*` vocabulary; `dsh-tokens.ts` holds the readable `LUCKY_TOKEN_MAP` table (one row per Lucky token → the default dsh token) and emits the alias sheet the web build prepends to `dsh-theme.css`, so dsh's design system is the default implementation and a community dsh theme's inline overrides still flow through. `tokens.ts` is the extension seam: a client plugin or another agent integration stacks token layers with dsh's own `overrideTokens` shape (source id + `--token` → light/dark values); the default dsh sheet is the fallback. `theme.ts` is the document-wide runtime: one light/dark/system preference, resolved through `prefers-color-scheme`, projected onto `body[data-ds-dark-theme]` and `html[data-ds-theme-source]`, and kept in step across windows; a local palette change drops the prior-mode inline token sample and stale samples from the other mode are ignored. `plugin.ts` is the Cordis face: a built-in client plugin that provides `ctx.theme` (including `overrideTokens`) and owns those listeners for its fiber's lifetime. the `theme.set` RPC persists the preference and mirrors it into dsh's own `ui-theme` settings, so a change in either UI follows in the other.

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

```ts
import { applyDshTheme, connectDshThemeBridge, useOptionalTheme } from '@lucky/ui-theme/theme.js';
import '@lucky/ui-theme/dsh-theme.css';

applyDshTheme();            // once per window, before first paint
connectDshThemeBridge();    // subscribe to the token overrides the agents window samples

const { mode, tokens } = useOptionalTheme();   // inside React, if the window needs them
```

The stylesheet import is not optional and not lazy: every component in `@lucky/ui-primitives` resolves `--lucky-*` variables, so a window that skips it renders unstyled rather than merely plain.

### When to choose it

Every Lucky window loads it — pet, console, ask, approval, flyout, bubbles. There is no partial adoption: the token map is global by design, and a window that wanted a different theme would override alias tokens on `body` (the way a dsh community theme does) rather than fork this package.

### What `@lucky/ui-theme` gives you

- **`dsh-theme.css`** — the token sheets (base, corner-shape, design-platform, focus, onboarding, scrollbar, gradient-shadow-text, shiki) plus Lucky's compatibility map for `--ink-*`, `--mac-*` and the typography/motion aliases.
- **`applyDshTheme()`** — read the stored mode (`system` follows `prefers-color-scheme`), set or clear `body[data-ds-dark-theme]`, set `color-scheme` so form controls follow, and publish `html[data-ds-theme-source]` for Electron's native theme mirror.
- **`applyTheme(mode)`** — the same, for an explicit mode rather than the stored one.
- **`plugin.ts`** — the built-in client plugin behind `ctx.theme`: `get()`, `set(mode)`, `subscribe(fn)`. It starts the OS-preference and cross-window listeners as fiber effects; `@lucky/theme-sync` installs the backend read/write face.
- **`connectDshThemeBridge()`** — subscribe to the overrides the main process relays from the dsh page and re-apply them inline on this window's `body`.
- **`applyDshTokenOverrides(tokens)` / `clearDshTokenOverrides()`** — the apply/clear halves of that bridge, for a caller that already has the values.
- **`useOptionalTheme()`** — the React face: the current mode and token record, without requiring a provider.

### Observable success and failures

A window that loads the stylesheet but skips `applyDshTheme()` renders in light mode regardless of the preference — the dark selector is an attribute, not a media query. The bridge is idempotent: a token override applied twice sets the same inline value, and `clearDshTokenOverrides()` removes exactly what the bridge added, so a theme turned off in the dsh UI does not leave values stranded on `body`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The package separates *declaration* from *application*. `dsh-theme.css` only declares tokens and the map onto Lucky's names; nothing in it is stateful, and the cascade does the work. `theme.ts` only applies state — an attribute, an inline variable — and never restyles. That is what lets a community dsh theme reach these windows: the alias tokens are consumed by reference, so an override on the dsh page's `body`, relayed as an inline variable, flows through every `var()` in every panel without an edit.

### Source map

| File | Role |
|---|---|
| [`src/dsh-theme.css`](src/dsh-theme.css) | The token sheets (prepended by the build) plus the Lucky compatibility map and the pet's transparent-background rules |
| [`src/theme.ts`](src/theme.ts) | Mode resolution, the dark attribute, the override bridge and the React face |

### Why the sheets are prepended

dsh ships no token stylesheets a consumer could link — `ui-theme/src/client/styles.ts` imports each sheet, and the client build compiles them into its bundle's module-resource registry as CSS text. `dsh-tokens.js` (`src/dsh-tokens.ts`) reads them back out of that bundle for both builds: the web app's vite config prepends the text to `dsh-theme.css`, and the desktop shell's `tsdown` pass inlines it into the main process, which injects it into the dsh page it hosts. A sheet whose installed bundle revision lags dsh's source is overridden by an entry in that module's own `OVERRIDES` table, keyed by sheet name.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain.
- [ui-primitives package](../ui-primitives/README.md) — the components that consume these tokens.
- [main process's theme bridge](../../../apps/desktop/src/agents-dsh.ts) — where the overrides are sampled from the dsh page.

-----

<a id="model-experience"></a>
## Model Experience

None — this package is presentation. It composes no prompt text and registers no tool.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **The compatibility map is a migration scar** — `--ink-*` and `--mac-*` exist because panels predate the dsh tokens. Every entry is a name that should eventually be rewritten to the `--lucky-*` token it aliases.
- **Mode lives in `localStorage` per window** — every window reads and writes the same key, and the storage event is what keeps them in step. A window that fails to read it silently falls back to `system`.
- **The bridge depends on the agents window** — the overrides are sampled from the dsh page's computed style, so a community theme reaches Lucky's windows only while that window exists.
- **Token typos are silent** — a misspelled `--lucky-*` name resolves to nothing and renders unstyled; nothing validates the names against the sheets.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This was `apps/desktop/renderer/ui/theme.ts` plus a `renderer/dsh-theme.css` that the renderer's build plugin targeted by path. It became a package when the console moved out of the renderer and needed the theme without reaching back into an app tree. The stylesheet moved with it, which is why the build plugin now matches `/ui-theme/src/dsh-theme.css` — the one place the plugin and the package are coupled.

</details>
