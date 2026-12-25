---
description: "Reads the active dsh profile's lucky-agent plugins, searches npm for the lucky-agent tag, and migrates legacy lucky plugin roots."
kind: "package-reference"
---

# @lucky/plugin-manager

English | [中文](README.zh.md)

## Summary

Reads lucky plugins out of the active dsh profile (`$DSH_HOME/profiles/web` for the browser web head, `$DSH_HOME/profiles/desktop` under the desktop shell). Lucky plugins are ordinary profile packages declaring lucky faces (`lucky.client` with `exports["./client"]`, a Node host entry, or a `dsh.bundle.patch` host face); the `lucky-agent` keyword is the npm search channel. Installation, removal, updates and bundle selection belong to dsh's own `PluginManager`; this package only resolves the lucky faces for the console, searches the npm registry and adopts the pre-profile lucky plugin roots into the dsh profile once.

## Use this package

`listPlugins()` reads the active profile manifest, resolves each lucky dependency to its browser entry, host entry and bundle patches, and reports whether its bundle is selected in `dsh.profile.bundles`. `pluginRootPath()` names the active profile directory. `searchPlugins(query)` queries the npm registry for `lucky-agent`. `migrateLegacyLuckyProfile(targetDir)` merges dependencies and bundle selections from the retired `~/.lucky/profiles/{default,web,desktop}` and `~/.lucky/plugins` roots into the dsh profile, runs pnpm, and drops the legacy roots.

The lifecycle RPC handlers in `packages/api/server/src/rpc/core.ts` (`plugins.*`) speak to dsh's `PluginManager`.

## Understand the implementation

Profile layout, bundle selection and package installs are dsh's (`readProfileManifest` / `writeProfileManifest`, `dsh.profile.bundles`, `dsh.bundle.patch`). A `file:` or `link:` dependency resolves from the profile root; every other dependency resolves from the profile's `node_modules`.
