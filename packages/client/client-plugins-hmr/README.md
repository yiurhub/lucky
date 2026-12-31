---
description: "Hot reload of served client artifacts: the browser half of dsh's client-hmr design for lucky's plugin graph and web document."
kind: "package-reference"
---

# @lucky/client-plugins-hmr

English | [中文](README.zh.md)

## Summary

`@lucky/client-plugins-hmr` is a built-in browser plugin loaded into every window that boots installed bundles. It follows the backend's `plugins:changed` graph events and `plugins:rebuilt` frames (`{ id, rev }`, the shape of dsh client-hmr's rebuilt frame) and delegates to the client plugin kernel: graph changes reconcile installed entries by revision (unchanged entries keep their running fiber, changed revisions replace only that entry, removed plugins dispose), a rebuilt plugin bundle replaces one entry, and a rebuilt `@lucky/web` document reloads the page because the built-in plugins are compiled into that build.

## Use this package

Nothing to configure: the web build composes it as a built-in plugin (`lucky.client.platform = "web"`, all windows). The backend's client-artifact watch (`packages/api/server/src/web-build-watch.ts`) stat-polls each installed plugin bundle and the built document every 500 ms (hourly when packaged) and emits the rebuilt frames on the bus; the event socket delivers them to every window. On every socket (re)connect the browser reconciles against the manifest graph — the stream's baseline.

## Understand the implementation

- `plugins:changed` → `syncInstalledPlugins()` (dsh `ClientEntries.sync` shape): fetch `/client-plugins/manifest.json` (rows carry `id`, revisioned `url`, `rev`), compare revisions, and swap only changed entries.
- `plugins:rebuilt` `{ id, rev }` → `reloadInstalledPlugin(id, rev)` (dsh `ClientEntries.reload` shape) for a plugin row, or `window.location.reload()` when `id` is `@lucky/web`.
- Bundles are fetched at their revisioned URL and imported as Blob modules; the new script is fetched before the old fiber is torn down, so a failed download leaves the running entry active.
- Page-local failures are published through `installedPluginState` (`{ syncing, failures }`, dsh's `ClientEntryState` shape); one plugin failing does not stop the others.

## Limits

- Revisions come from filesystem metadata (mtime, ctime, size), so a content change that preserves all three is invisible.
- A rebuilt document reloads the whole page; built-in plugins are not individual fibers in the installed graph.
