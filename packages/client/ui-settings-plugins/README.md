---
description: "The console's 插件 page, contributed as a client plugin."
kind: "package-reference"
---

# @lucky/ui-settings-plugins

English | [中文](README.zh.md)

## Summary

The console's 插件 page, contributed as a client plugin.

## Understand the implementation

Installed rows, the profile root, pending build approvals and the search dialog follow dsh’s plugin manager. A search hit (or a typed path/git/tarball) goes through `/api/v1/plugins/inspect` first; the confirm card shows the package facts and faces (`client`/`host`/`bundle`) and only then offers install. An install carries a `requestId` and streams `plugin-manager.install-log` / `install-state` over the event socket into the dialog’s log. Bundle rows get an enable/disable toggle (`/api/v1/plugins/select`); every change is applied live through `plugins:changed`.
