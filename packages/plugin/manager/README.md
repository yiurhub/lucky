---
description: "Install, remove, update and search lucky-agent plugin packages in the ~/.lucky/profiles/default pnpm root."
kind: "package-reference"
---

# @lucky/plugin-manager

English | [中文](README.zh.md)

## Summary

Manages lucky's own plugin root: the packages tagged `lucky-agent` that extend Lucky's windows, pages and pet surfaces. The root is a pnpm project, so install, remove, update, the lockfile and transitive dependencies follow pnpm's version model — the same design dsh uses for its profile plugins. A package without the `lucky-agent` keyword, a `./client` export, and `lucky.client.platform = "web"` is not a lucky plugin and is refused at install time.

## Use this package

`listPlugins()` reads the root manifest, adopts local package directories already sitting under the root, and resolves each dependency to its browser entry. `installPlugin(spec)` accepts the dsh spec forms — registry name/range, absolute directory, git URL, and tarball URL/HTTP — then verifies the tag before returning. `removePlugin(id)`, `updatePlugin(id?)`, `listVersions(id)` and `searchPlugins(query)` complete the lifecycle. The API routes in `packages/api/server/src/routes/core/plugins.ts` expose the same functions.

## Understand the implementation

The root manifest is `~/.lucky/profiles/default/package.json`. A `file:` or `link:` dependency resolves from the root; every other dependency resolves from `node_modules`. Commands run through the shell because Windows reaches pnpm through `pnpm.cmd`; every argument is quoted and every spec is parsed before it reaches pnpm. A package that fails validation during install is rolled back with `pnpm remove`.

## Known limitations

Install, remove and update are synchronous requests; the console page shows the pnpm output when the call settles. Open windows reload installed plugins automatically when the backend announces `plugins:changed`.
