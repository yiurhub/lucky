---
description: "The lucky-agent plugin domain: Lucky's own plugin packages, separate from the dsh plugin tree."
kind: "package-group"
---

# plugin/ — Lucky's own plugin packages

English | [中文](README.zh.md)

## Summary

Packages here manage `lucky-agent` plugins — packages that extend Lucky's windows, pages, pet surfaces and backend services. They are not dsh plugins: dsh plugins declare the `dsh` field and compose the dsh tree; these declare the `lucky` field and are installed under `~/.lucky/profiles/default`. The two ecosystems share the Cordis plugin shape but never mix their manifests or their package managers.

## Packages

| Package | Role |
|---|---|
| [`manager/`](manager/README.md) | Install, remove, update, version-lookup and search `lucky-agent` packages in the pnpm plugin root |
| [`agent-sdk/`](agent-sdk/README.md) | The typed authoring contract: host services and the browser plugin surfaces |
| [`host/`](host/README.md) | Boots the host half from the default profile and rebuilds it after an install/remove/update |
