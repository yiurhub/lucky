---
description: "Global design-token stylesheet built on dsh tokens, the light/dark/system theme runtime behind ctx.theme, and the bridge that mirrors dsh page token overrides."
kind: "package-reference"
---

# @lucky/ui-theme

English | [中文](README.zh.md)

## Summary

`@lucky/ui-theme` owns the global style-token layer and theme runtime loaded by every Lucky window. Components paint from the `--lucky-*` vocabulary, whose default values alias dsh's `--dsw-*` and `--ds-*` design tokens, so dsh's token sheets and community dsh themes supply the palette. The package also provides the light/dark/system preference runtime behind `ctx.theme`, a layered token-override seam, the bridge that mirrors alias token overrides sampled from the dsh page, and a global icon-press motion.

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

Every window imports `@lucky/ui-theme/dsh-theme.css` (plus `@lucky/ui-theme/system.css` for root layout and effect tokens), calls `applyDshTheme()` before first paint, then `connectDshThemeBridge()`; both live in `@lucky/ui-theme/theme.js`. The web build composes the package's `./client` plugin (`src/plugin.ts`) for every window (`lucky.client`: `platform: "web"`, `windows: ["*"]`), which starts the document listeners and provides `ctx.theme`: `get()` returns a `ThemeSnapshot` (`mode`, `resolved`, `revision`), `set(mode)` switches and persists the preference, `subscribe(fn)` returns a disposer, and `overrideTokens(source, tokens)` stacks a token layer of `--token` → `{ light, dark }` values and returns a disposer. `theme.js` also exports `useThemeMode()`, `useOptionalTheme()`, `initTheme()`, `setThemeMode()`, `adoptRemoteMode()`, and `setThemeRemote()`; `tokens.js` exports `overrideThemeTokens()` and `applyThemeTokenLayers()`; build consumers import `tokenSheets()` and `dshTokenSheets()` from `dsh-tokens.js`; the package exports `./dsh-theme.css`, `./system.css`, `./theme.js`, `./tokens.js`, `./client`, `./dsh-tokens.js`, and `./icon-feedback.js`. No configuration is required.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Declaration and application are separate. `src/dsh-tokens.ts` holds the readable `LUCKY_TOKEN_MAP` table (one row per `--lucky-*` token and its default `--dsw-*` / `--ds-*` source, grouped into surfaces, labels, borders, states, brand, tooltip, scrollbar, typography, motion, radius/shadow, layout specifics, and static palette). `tokenAliases()` emits `body { --lucky-X: var(--dsw-X) }` for aliased rows and, for pinned rows with a Lucky-owned `value`, declares the lucky token and feeds the dsh token from it on both `body` and `body[data-ds-dark-theme]`. `dshTokenSheets()` reads the dsh sheet texts out of the installed `@deepseek-ai/dsh-client-ui-theme/lib/client.js` bundle in dsh's import order (`base`, `corner-shape`, `design-platform`, `focus`, `onboarding`, `scrollbar`, `gradient-shadow-text`, `shiki`, plus any new sheets), substituting the inlined `OVERRIDES.scrollbar` rules; `tokenSheets()` appends `tokenAliases()`. The web build prepends `tokenSheets().css` to `dsh-theme.css`, while the desktop shell's `tsdown` pass inlines `dshTokenSheets().css` for the hosted dsh page.

`src/theme.ts` owns mode state under `localStorage` key `dsh:theme-mode`, resolves `system` through `prefers-color-scheme`, and writes dsh's document contract on every publish: toggles `body[data-ds-dark-theme]`, sets `documentElement.style.colorScheme` and `html[data-ds-theme-source]`, and calls `applyThemeTokenLayers(resolved)`. Switching the resolved palette clears inline dsh token overrides; `applyDshTokenOverrides()` drops a sample whose `data-ds-dark-theme` flag does not match the current resolved palette, then applies the other properties inline on `body`. `initTheme()` wires the media-query and cross-window `storage` listeners; `connectDshThemeBridge()` subscribes once to the `dsh:theme-tokens` channel on `window.lucky.events`; `applyDshTheme()` applies persisted attributes and installs `installIconFeedback()`.

`src/plugin.ts` provides `ctx.theme` and owns `initTheme()` as a fiber effect, `src/tokens.ts` renders registered layers in registration order into one `<style id="lucky-theme-tokens">` block on `body` for the resolved mode (removing a layer restores the default sheet), `src/icon-feedback.ts` plays a 320 ms spring scale pop on a pressed control's icon through one delegated `pointerdown` listener per document (Web Animations API with CSS class fallback, skipping disabled, inert, sprite, and reduced-motion cases), `src/dsh-theme.css` holds the alias compatibility indirections for console/ask/approval/agents documents plus body reset and transparent pet/bubbles backgrounds, and `src/system.css` holds root layout and effect tokens such as blur, chart, bubble, toast, motion, radius, and fallback font stacks.

| File | Role |
|---|---|
| [`src/theme.ts`](src/theme.ts) | Mode state, document attributes, override bridge, and React face |
| [`src/tokens.ts`](src/tokens.ts) | Layered token overrides injected on `body` in registration order |
| [`src/plugin.ts`](src/plugin.ts) | Cordis client plugin providing `ctx.theme` |
| [`src/dsh-tokens.ts`](src/dsh-tokens.ts) | `LUCKY_TOKEN_MAP`, alias sheet emission, dsh sheet extraction |
| [`src/dsh-theme.css`](src/dsh-theme.css) / [`src/system.css`](src/system.css) | Window token CSS, compatibility indirections, layout and effect tokens |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-primitives package](../ui-primitives/README.md) — the components and CSS that consume the `--lucky-*` tokens.
- [theme-sync package](../theme-sync/README.md) — the built-in plugin that binds the backend theme preference to this runtime.
- [ui-window package](../ui-window/README.md) — the shared window frame and console styles that load these sheets.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no model context.

#### KV Cache effect

None; theme styles and token layers change rendering only and never affect model requests or cached prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the package needs special care. They are current constraints, not a task backlog.

- The preference lives in `localStorage` under `dsh:theme-mode`; windows stay in step through the `storage` event, and a window that cannot read storage falls back to `system`.
- Community-theme overrides reach Lucky windows only through the desktop main process sampling the dsh page in the agents window; samples whose dark flag does not match the resolved palette are discarded, and the overrides are inline on `body`.
- Token names are not validated: a misspelled `--lucky-*` name resolves to nothing and renders unstyled; legacy compatibility indirections (`--ink-*`, `--font-*`, `--t-*`, `--ease-out`) remain for console, ask, approval, and agents documents.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
