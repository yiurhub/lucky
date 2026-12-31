---
description: "控制台的模型页，作为 client 插件贡献。"
kind: "package-reference"
---

# @lucky/ui-settings-providers

[English](README.md) | 中文

## Summary

控制台的模型页，作为 client 插件贡献。

provider 添加/编辑弹窗中的 TTS 预设编辑器与用量查询脚本编辑器通过共享的 `@lucky/util-core/template.js` 引擎校验 `{{name}}` 模板：未闭合或非法的占位符在编辑时给出带字段路径与位置的本地化诊断，并在修正前阻止保存；两个编辑器提示同一套转义规则（`\{{`、`\}}`、`\\`）。
