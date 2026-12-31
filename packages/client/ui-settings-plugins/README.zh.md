---
description: "控制台的插件页，作为 client 插件贡献。"
kind: "package-reference"
---

# @lucky/ui-settings-plugins

[English](README.md) | 中文

## Summary

控制台的插件页，作为 client 插件贡献。

## 实现

页面直接渲染 dsh 自己的 `PluginManagerPage`（从 `@deepseek-ai/dsh-client-ui-plugin-manager` 源码导入），配 dsh 的 `PluginManagerController`、导航 store、CSS 与中英文字典——lucky 不维护自己的插件 UI。`bridge.ts` 是 provider 层接缝：用 lucky 的 RPC（`pluginManager.*`）应答 dsh 的 `remote.pluginManager` / `pluginInventory` / `pluginRegistryProbe` 调用，把 lucky 的语言与主题接入 dsh 标准 props，并把 lucky 内置插件（`plugins.list` 的服务端内置行 + web 构建的客户端插件）列进 dsh 的“内置”侧栏分组。lucky 只贡献两个槽位：`plugins.add.actions` 打开 npm `lucky-agent` 搜索（`plugins.search`），选中的条目交给 dsh 的安装弹窗（`installFrom`）；`plugins.item` 渲染内置插件的描述。`dsh/*.js` 是带本地 `.d.ts` 类型的运行时代理，指向 dsh 源码（dsh 客户端源码按 React 19 类型编写，lucky 用 React 18 编译）。事件 socket 的 `plugins.changed` 与安装/更新进度事件驱动 dsh 的 controller（`appendLog` / `installProgress` / `updateProgress`）。
