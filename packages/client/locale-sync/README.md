---
description: "Locale preference backend sync"
kind: "package-reference"
---

# @lucky/locale-sync

English | [中文](README.zh.md)

## Summary

Locale preference backend sync: reads the shared dsh locale setting on boot, writes the console's pick through the `locale` RPC namespace, and adopts a change made in dsh's own settings UI from the `locale.changed` event.
