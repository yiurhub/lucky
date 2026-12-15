---
description: "Provides ctx.lucky on the dsh host tree and relays dsh's plugin-manager events onto lucky's bus."
kind: "package-reference"
---

# @lucky/plugin-host

English | [中文](README.zh.md)

## Summary

`@lucky/plugin-host` is the dsh row that provides lucky's host plugin service, `ctx.lucky` (config, events, log, agent, sessions, personas, adapters, tray), on the dsh host tree. It also relays dsh's `plugin-manager/install-state`, `plugin-manager/install-log` and `plugin-manager/changed` events onto lucky's event bus so the console's live install log and `plugins:changed` refresh ride the same socket.

## Use this package

The lucky bundle patch mounts it as the `lucky-host` row. Host plugins are dsh rows whose packages declare `dsh.bundle.patch`; their rows `inject: ['lucky']` and register through `ctx.lucky`. Installed lucky plugins are composed by dsh's own profile loader, and installs/updates/selection go through dsh's `PluginManager`.
