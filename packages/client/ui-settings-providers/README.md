---
description: "The console's 模型 page, contributed as a client plugin."
kind: "package-reference"
---

# @lucky/ui-settings-providers

English | [中文](README.zh.md)

## Summary

The console's 模型 page, contributed as a client plugin.

Its provider add/edit modal's TTS preset editor and the usage-query script editor validate `{{name}}` templates through the shared `@lucky/util-core/template.js` engine: unclosed or invalid placeholders surface localized diagnostics with field paths and positions while editing, and block saving until fixed. Both editors document the same escape rules (`\{{`, `\}}`, `\\`).
