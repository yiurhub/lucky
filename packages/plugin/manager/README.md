---
description: "Reads the active dsh profile's lucky-agent plugins and searches npm for the lucky-agent tag."
kind: "package-reference"
---

# @lucky/plugin-manager

English | [中文](README.zh.md)

## Summary

Reads lucky plugins out of the active dsh profile (`$DSH_HOME/profiles/web` for the browser web head, `$DSH_HOME/profiles/desktop` under the desktop shell). Lucky plugins are ordinary profile packages declaring lucky faces (`lucky.client` with `exports["./client"]`, a Node host entry, or a `dsh.bundle.patch` host face); the `lucky-agent` keyword is the npm search channel. Installation, removal, updates and bundle selection belong to dsh's own `PluginManager`; this package only resolves the lucky faces for the console and searches the npm registry.

## Use this package

`listPlugins()` reads the active profile manifest, resolves each lucky dependency to its browser entry, host entry and bundle patches, and reports whether its bundle is selected in `dsh.profile.bundles`. `pluginRootPath()` names the active profile directory. `searchPlugins(query)` queries the npm registry for `lucky-agent`. `clientPluginGraph()` publishes the browser graph (`{ rev, plugins }` rows carrying `id`, a revisioned `url` and dsh's artifact `rev` from `artifactRevision()` — the mtime/ctime/size hash); `bundleUrl(id, rev)` builds that revisioned URL.

`packages/api/server/src/rpc/core.ts` serves `plugins.list` / `plugins.search` from this package and passes the dsh-shaped `pluginManager.*` RPCs to dsh's `PluginManager`. `isLuckyPluginManifest(value)` / `isLuckyPluginDir(dir)` / `isLuckyRegistryPlugin(name, version, registry)` recognize a lucky plugin at install time (a lucky manifest field or the `lucky-agent` keyword): `pluginManager.inspect` refuses non-lucky npm and local-path specs before install, and `installBundle` verifies the package pnpm fetched (git/tarball) and removes it when it is not a lucky plugin. `readBuiltinReadme(id, language)` returns a built-in package's localized README as dsh `BundleDetail` markdown (no BOM or front matter, capped), backing the plugin page's detail document.

## Understand the implementation

Profile layout, bundle selection and package installs are dsh's (`readProfileManifest` / `writeProfileManifest`, `dsh.profile.bundles`, `dsh.bundle.patch`). A `file:` or `link:` dependency resolves from the profile root; every other dependency resolves from the profile's `node_modules`.
