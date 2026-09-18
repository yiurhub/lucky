---
description: "The brand art both lucky apps ship — the favicon and the installer icon — owned in one package and resolved through `import.meta.url`, so no app reaches into another's tree."
kind: "package-reference"
---

# @lucky/assets

English | [中文](README.zh.md)

## Summary

Use this package to get the app art without knowing where it lives. It exports the absolute URL and filesystem path of the favicon and of the PNG icon, resolved relative to the package's own location, so the backend can serve the icon, the Electron main process can stamp a window, the renderer can import the file as an asset, and the packager can hand electron-builder a path — all from one copy. The package carries no code beyond those four constants and no dependency; it is the one home for a file that used to exist twice, once per app.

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
import { faviconPath, iconPath } from '@lucky/assets';
```

### When to choose it

Use it whenever a file from this package is needed. Do not copy an asset into an app tree, and do not build a path by hand into another package's directory: the app packages do not ship each other's sources, so a hand-built path works in the workspace and breaks in the packaged build — which is exactly the failure this package removes.

### What assets gives you

- **`faviconPath`** — the absolute path of the `.ico`, for anything that takes a filesystem path: the backend's `/favicon.ico` route, the console-icon helper, `BrowserWindow`'s `icon`, electron-builder's target config.
- **`faviconUrl`** — the same file as a `file:` URL, for APIs that take a URL.
- **`iconPath`** / **`iconUrl`** — the same art as a PNG, which is the form the macOS and Linux electron-builder targets require; an `.ico` cannot be read there.
- **`@lucky/assets/favicon.ico`** — the subpath export, so a bundler can treat the file as a static asset import (`renderer/brand.ts` imports it this way and gets a bundled URL back).

### Observable success and failures

Resolution is a plain `new URL('./assets/…', import.meta.url)` plus `fileURLToPath`, so a consumer either gets the path of a file that exists or gets one that does not — there is no lookup, no fallback and no error path. That is deliberate: a missing asset should fail at the point of use, where the fix is obvious, rather than resolve to some other directory's copy.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

A package that carries its own `assets/` directory and resolves them through `import.meta.url` is how an image stays addressable from any app — the pattern dsh uses for its badge art. The alternative, one copy per app plus a build step keeping them in sync, has no owner: nothing fails when the two drift, and the packaged layout usually exposes it first.

The package ships as hand-written JavaScript with a `.d.ts` beside it rather than as TypeScript, because it has no logic to compile — the four constants and their types are the whole surface, and a build step would add a generated artifact between the source and the consumer for nothing.

### Source map

| File | Role |
|---|---|
| [`index.js`](index.js) | The four exports: `faviconUrl`, `faviconPath`, `iconUrl`, `iconPath`, each resolved from `import.meta.url` |
| [`index.d.ts`](index.d.ts) | Their types (`URL` / `string`) |
| [`assets/favicon.ico`](assets/favicon.ico) | The brand icon the backend serves and the desktop uses for window chrome |
| [`assets/icon.png`](assets/icon.png) | The same art as a PNG, for the targets that cannot read an `.ico` |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/api-server](../api/server/README.md) — serves the icon at `/favicon.ico`.
- [`apps/server/src/index.ts`](../../apps/server/src/index.ts) — stamps the backend console window with it.
- [`apps/desktop/src/main/window-options.ts`](../../apps/desktop/src/main/window-options.ts) and [`renderer/brand.ts`](../../apps/desktop/renderer/brand.ts) — the desktop's two consumers.
- [`apps/desktop/electron-builder.config.mjs`](../../apps/desktop/electron-builder.config.mjs) — the packaging consumer.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Two files, no lookup** — adding an asset means adding an export by hand; there is no directory scan or manifest.
- **`import.meta.url` must survive the consumer's build** — a bundler that rewrites or inlines the expression breaks the resolution; the desktop imports the subpath form for that reason, and the main process imports the constants.
- **No Windows path normalisation is applied** — `fileURLToPath` handles the drive-letter form, but a consumer that string-concatenates onto `faviconPath` is on its own.
- **The ICO is the only browser-served asset** — `/favicon.ico` is wired by hand in the API server, so a second web-served file needs its own route.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The rule to keep is one owner per file: if a second copy of this art appears in an app tree, the drift is invisible until a release shows the wrong icon. Open question: whether the ICO's web route belongs here as a helper (it currently lives in the API server, which is the only consumer that needs it).

</details>
