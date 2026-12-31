---
description: "Reads lucky-agent plugins out of the active dsh profile, searches npm for the lucky-agent tag, and reads built-in package READMEs as detail documents."
kind: "package-reference"
---

# @lucky/plugin-manager

English | [中文](README.zh.md)

## Summary

Reads lucky plugins out of the active dsh profile (`$DSH_HOME/profiles/web` for the browser web head, `$DSH_HOME/profiles/desktop` under the desktop shell). Lucky plugins are ordinary profile packages declaring lucky faces (`lucky.client` with `exports["./client"]`, a Node host entry, or a `dsh.bundle.patch` host face); the `lucky-agent` keyword is the npm search channel. Installation, removal, updates and bundle selection belong to dsh's own `PluginManager`; this package resolves the lucky faces for the console, searches the npm registry, and reads built-in package READMEs as detail documents.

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

`listPlugins()` reads the active profile manifest, resolves each lucky dependency to its browser entry, host entry and bundle patches, and reports whether its bundle is selected in `dsh.profile.bundles`. `pluginRootPath()` names the active profile directory. `searchPlugins(query)` queries the npm registry for `lucky-agent`. `clientPluginGraph()` publishes the browser graph (`{ rev, plugins }` rows carrying `id`, a revisioned `url` and dsh's artifact `rev` from `artifactRevision()` — the mtime/ctime/size hash); `bundleUrl(id, rev)` builds that revisioned URL.

`packages/api/server/src/rpc/core.ts` serves `plugins.list` / `plugins.search` from this package and passes the dsh-shaped `pluginManager.*` RPCs to dsh's `PluginManager`. `isLuckyPluginManifest(value)` / `isLuckyPluginDir(dir)` / `isLuckyRegistryPlugin(name, version, registry)` recognize a lucky plugin at install time (a lucky manifest field or the `lucky-agent` keyword): `pluginManager.inspect` refuses non-lucky npm and local-path specs before install, and `installBundle` verifies the package pnpm fetched (git/tarball) and removes it when it is not a lucky plugin.

`readBuiltinReadme(id, language)` returns a server built-in package's real localized README as `{ path, markdown }`: the active language's file first (`README.zh.md` for a zh language, else `README.md`), falling back to the other, with any BOM and leading YAML front matter stripped and the text capped at 64 KiB. `pluginManager.readBundleDetail` (in `packages/api/server/src/rpc/core.ts`) calls it for server built-in plugins and returns the document as dsh's `BundleDetail` markdown (`{ status: 'found', origin: 'readme', path, markdown }`), or `{ status: 'none' }` when no README can be read.

Client-only built-in packages live in the web build rather than in the backend's dependency closure, so their READMEs travel as build-emitted detail assets: the web build (`apps/web/vite.config.ts`) writes `client-plugin-details/<slug>.json` (`{ en, zh }`, front matter stripped, capped at 64 KiB) beside the web document for every client package. The plugin page bridge (`packages/client/ui-settings-plugins/src/bridge.ts`) loads that asset on demand when `pluginManager.readBundleDetail` has no server answer for a client built-in, picking the requested language and falling back to the other.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section covers how the profile and its faces are read; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **dsh owns the profile.** Layout, bundle selection and package installs are dsh's (`readProfileManifest` / `writeProfileManifest`, `dsh.profile.bundles`, `dsh.bundle.patch`). A `file:` or `link:` dependency resolves from the profile root; every other dependency resolves from the profile's `node_modules`.
- **Faces come from the manifest.** The browser face is `lucky.client.platform === 'web'` with `exports["./client"]`; the host entry is `exports["."]` or `main`; bundle patches come from `dsh.bundle.patch`. A package without a bundle patch reads as `enabled`; one with patches is enabled only while its name is listed in `dsh.profile.bundles`.
- **Manifest reads are memoized by stat signature** and invalidated when the file's mtime or size changes, so repeated console reads do not re-parse every package manifest.
- **Built-in READMEs have two sources.** Server built-ins are read from the resolved package directory by `readBuiltinReadme`; browser-only client built-ins are invisible to the backend, so the web build emits their READMEs as `client-plugin-details/<slug>.json` assets and the plugin page bridge serves them.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Profile reading, lucky-face resolution, artifact revisions and URLs, npm search, recognition helpers and `readBuiltinReadme` |
| [`packages/api/server/src/rpc/core.ts`](../../api/server/src/rpc/core.ts) | `pluginManager.*` RPC handlers and the `readBundleDetail` dispatch between server built-ins and dsh's `PluginManager` |
| [`packages/client/ui-settings-plugins/src/bridge.ts`](../../client/ui-settings-plugins/src/bridge.ts) | Plugin page bridge: client built-in bundles and the build-emitted README detail assets |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/plugin-host`](../host/README.md) — provides lucky's host services on the host context and relays the plugin-manager events the console listens to.
- [`packages/api/server/src/rpc/core.ts`](../../api/server/src/rpc/core.ts) — the RPC surface over this package and dsh's `PluginManager`.
- [`packages/client/ui-settings-plugins/src/bridge.ts`](../../client/ui-settings-plugins/src/bridge.ts) — how the plugin page loads client built-ins and their READMEs.
- [`apps/web/vite.config.ts`](../../../apps/web/vite.config.ts) — the client-plugin build that emits the detail assets.
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) — the composition rows for lucky's built-ins.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the package never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only the active profile is read** — `pluginRoot()` follows the process's active profile (web or desktop); there is no cross-profile listing.
- **Server built-ins are resolved from this module's require graph** — `readBuiltinReadme` can only read a package the backend can resolve; browser-only client packages are served by the bridge's detail assets instead.
- **README reads are raw text** — only a BOM and a leading YAML front matter are stripped, and the text is capped at 64 KiB; nothing validates or renders the markdown.
- **Search is registry-only** — `searchPlugins` returns npm keyword hits for `lucky-agent` (at most 20) and never installs anything.
- **Malformed entries are skipped silently** — a package whose manifest cannot be parsed or that has no lucky face simply does not appear in `listPlugins()`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The profile and its bundles stay dsh's: this package never writes the manifest and never installs or removes a package. A new lucky face belongs in `isLuckyPluginManifest` / `listPlugins` together with its resolver, and a new server built-in must ship its README pair inside the package so `readBuiltinReadme` can find it; a client built-in's README is picked up by the web build's detail asset emission.

</details>
