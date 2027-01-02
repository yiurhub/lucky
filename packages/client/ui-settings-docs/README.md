---
description: "The console's Plugin Dev page: embeds the VitePress plugin guide built from docs/ and served at /plugin-docs/ inside the settings frame."
kind: "package-reference"
---

# @lucky/ui-settings-docs

English | [中文](README.zh.md)

## Summary

The Plugin Dev page embeds the VitePress guide built from the repository's `docs/` tree and served at `/plugin-docs/`. Plugin authors get the standard documentation layout — navigation, sidebar and search — inside the console settings frame, with no separate docs server. The page is pinned to the bottom of the settings navigation, above Plugins.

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

The package declares `lucky.client.windows = ["console"]` and registers the `plugin-docs` page into `ctx.pages` (icon `nav-docs`, `placement: 'bottom'`, order 60). Selecting Plugin Dev renders a full-height frame whose `src` is `/plugin-docs/`; all browsing, sidebar links and search happen inside the embedded documentation site.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` registers the page lazily with a `prefetch` for `src/docs-panel.tsx`. The panel is a single `<iframe src="/plugin-docs/">` styled through `src/docs-panel.module.css`; `src/locales.ts` supplies the page label and iframe title. The site itself is produced by `scripts/build-docs.mjs`, which installs VitePress dependencies under `docs/` when missing, runs the docs build and copies `docs/.vitepress/dist` into `apps/web/public/plugin-docs`, so the backend and the desktop shell serve the same web dist.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page registers into.
- [@lucky/client-runtime](../runtime/README.md) — i18n message helpers used for the page label and title.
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

- The page is only an iframe around `/plugin-docs/`; when the docs site was not built into the served web dist the frame shows the server's not-found response instead of a fallback.
- Navigation, search and the docs site's own layout live entirely inside the iframe; the console's language switch and theme bridge do not reach into it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
