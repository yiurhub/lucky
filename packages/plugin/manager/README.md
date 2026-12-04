---
description: "Install, remove, update and search lucky-agent plugin packages in the ~/.lucky/profiles/default pnpm root."
kind: "package-reference"
---

# @lucky/plugin-manager

English | [中文](README.zh.md)

## Summary

Manages lucky's own plugin root: the packages that extend Lucky's windows, pages and pet surfaces. The root is a pnpm project, so install, remove, update, the lockfile and transitive dependencies follow pnpm's version model — the same design dsh uses for its profile plugins. A package is recognized by its lucky faces (`lucky.client.platform = "web"` with a `./client` export, a Node host entry, or a `lucky.bundle.patch`), the way dsh recognizes a bundle by its manifest rather than a tag; the `lucky-agent` keyword is only the npm search channel.

## Use this package

`listPlugins()` reads the root manifest, adopts local package directories already sitting under the root, and resolves each dependency to its browser entry, host entry and bundle patches (plus whether its bundle is selected). `inspectPlugin(spec)` reads a local manifest or a registry name through `pnpm view` in the profile before anything installs — dsh's inspect shape. `installPlugin(spec, requestId?)` accepts the dsh spec forms — registry name/range, absolute directory, git URL, and tarball URL/HTTP — streams the pnpm run over `plugin-manager:install-log` / `install-state`, and verifies a lucky face before returning. `setPluginEnabled(id, enabled)` selects/deselects one bundle in `lucky.profile.bundles` without touching the package. `removePlugin(id)`, `updatePlugin(id?)`, `listVersions(id)` and `searchPlugins(query)` complete the lifecycle. The API routes in `packages/api/server/src/routes/core/plugins.ts` expose the same functions.

## Understand the implementation

The root manifest is `~/.lucky/profiles/default/package.json`. A `file:` or `link:` dependency resolves from the root; every other dependency resolves from `node_modules`. Commands run through the shell because Windows reaches pnpm through `pnpm.cmd`; every argument is quoted and every spec is parsed before it reaches pnpm. A package that fails validation during install is rolled back with `pnpm remove`.

## Known limitations

Install, remove and update are single HTTP calls; an install streams its pnpm log and state over the event socket while remove/update return their captured output. Open windows reload installed plugins automatically when the backend announces `plugins:changed`.
