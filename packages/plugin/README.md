---
description: "The lucky-agent plugin domain: Lucky's own plugin packages, separate from the dsh plugin tree."
kind: "package-group"
---

# plugin/ — Lucky's own plugin packages

English | [中文](README.zh.md)

## Summary

Packages here manage `lucky-agent` plugins — packages that extend Lucky's windows, pages, pet surfaces and backend services. They live in the active dsh profile under `$DSH_HOME/profiles/web` or `$DSH_HOME/profiles/desktop` (dsh's profile forms); the host half is a dsh bundle patch (`dsh.bundle.patch`) and the browser half is `lucky.client`. Installation, removal, updates and bundle selection use dsh's `PluginManager`; this domain reads the lucky faces, searches npm and migrates the retired lucky profile roots.

## Packages

| Package | Role |
|---|---|
| [`manager/`](manager/README.md) | Read lucky faces from the active dsh profile, search npm |
| [`agent-sdk/`](agent-sdk/README.md) | The typed authoring contract: host services and the browser plugin surfaces |
| [`host/`](host/README.md) | Provides lucky's host services (`ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.luckyConfig`) on the dsh host context and bridges events |
| [`cc-switch/`](cc-switch/README.md) | Builtin provider-source plugin: registers cc-switch presets, catalog rows, icons and native usage queries through `ctx.adapters` |
