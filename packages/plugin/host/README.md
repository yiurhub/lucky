---
description: "Boots the lucky-agent host plugin tree from the default profile and reloads it after install/remove/update."
kind: "package-reference"
---

# @lucky/plugin-host

English | [中文](README.zh.md)

## Summary

`@lucky/plugin-host` is the host half of the lucky-agent plugin runtime. It reads the default profile's installed packages, mounts every package with a Node entry as a Cordis plugin on one context, and provides `ctx.lucky` (config, events, log, agent, sessions, personas). Install, remove and update call `reloadLuckyPlugins()`, which disposes the running plugin fibers and boots the current profile again — the same lifecycle the browser kernel gives the client half.

## Use this package

The bootstrap `plugins` phase calls `bootLuckyPlugins()`. The plugin manager routes call `reloadLuckyPlugins()` after a successful install/remove/update. `getPluginContext()` exposes the live tree for a host service that needs it.

A host plugin package carries the `lucky-agent` keyword and a Node entry (`exports["."]` or `main`); a package may also declare `lucky.client` and `exports["./client"]` to carry a browser half under the same install.
