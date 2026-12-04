---
description: "控制台的插件页，作为 client 插件贡献。"
kind: "package-reference"
---

# @lucky/ui-settings-plugins

[English](README.md) | 中文

## Summary

控制台的插件页，作为 client 插件贡献。

## 实现

已安装列表、profile 根、待批准的构建和搜索弹窗都按 dsh 的 plugin manager 形态。搜索结果（或输入的路径/git/tarball）先走 `/api/v1/plugins/inspect`；确认卡片展示包事实与能力面（`client`/`host`/`bundle`），之后才提供安装。安装携带 `requestId`，把 `plugin-manager.install-log` / `install-state` 通过事件 socket 流式写进弹窗日志。bundle 行有启用/停用开关（`/api/v1/plugins/select`）；所有变更通过 `plugins:changed` 即时生效。
