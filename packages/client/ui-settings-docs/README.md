---
description: "The console's Plugin Dev page: renders the markdown plugin guide natively from the build manifest inside the settings frame."
kind: "package-reference"
---

# @lucky/ui-settings-docs

English | [中文](README.zh.md)

## Summary

The Plugin Dev page renders the repository's markdown plugin guide natively inside the console settings frame. Plugin authors get a sidebar, search and Markdown document layout through dsh's `MarkdownText` with no separate docs server and no iframe. The page is pinned to the bottom of the settings navigation, above Plugins.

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

The package declares `lucky.client.windows = ["console"]` and registers the `plugin-docs` page into `ctx.pages` (icon `nav-docs`, `placement: 'bottom'`, order 60). Selecting Plugin Dev loads `/plugin-docs/manifest.json` from the same origin as the app and renders its navigation, search results and Markdown page with Lucky primitives and dsh's `MarkdownText`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` registers the page lazily with a `prefetch` for `src/docs-panel.tsx`. The panel fetches the `plugin-docs/manifest.json` asset emitted by `scripts/build-docs.mjs` from `docs/**/*.md` and `docs/site.json`, filters pages locally, and renders the selected document through `MarkdownText`; internal absolute links switch pages without leaving the console. `src/docs-panel.module.css` provides the native layout and `src/locales.ts` supplies the page, search and state copy.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page registers into.
- [@lucky/client-runtime](../runtime/README.md) — i18n message helpers used for the page label, search and states.
- [@lucky/ui-settings-plugins](../ui-settings-plugins/README.md) — the Plugins console page the guide sits above and documents.
- [@lucky/ui-window-console](../ui-window-console/README.md) — the console shell that hosts the settings navigation.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a console page only and contributes no model context.

#### KV Cache effect

It contributes no model context, so it has no effect on the KV cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The docs manifest is built into the web dist; when it is absent the page shows its local error state instead of documentation.
- Anchors inside a document are not deep-linked across page switches; absolute page links open at the top of the target page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
