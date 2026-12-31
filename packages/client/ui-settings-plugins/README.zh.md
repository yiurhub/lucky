---
description: "控制台的插件页，作为 client 插件贡献。"
kind: "package-reference"
---

# @lucky/ui-settings-plugins

[English](README.md) | 中文

## Summary

控制台的插件页，作为 client 插件贡献。

## 实现

页面直接渲染 dsh 自己的 `PluginManagerPage`（从 `@deepseek-ai/dsh-client-ui-plugin-manager` 源码导入），配 dsh 的 `PluginManagerController`、导航 store、CSS 与中英文字典——lucky 不维护自己的插件 UI。`bridge.ts` 是 provider 层接缝：用 lucky 的 RPC（`pluginManager.*`）应答 dsh 的 `remote.pluginManager` / `pluginInventory` / `pluginRegistryProbe` 调用，把 lucky 的语言与主题接入 dsh 标准 props，并把 lucky 内置插件（`plugins.list` 的服务端内置行 + web 构建的客户端插件）作为只读 bundle（`official:false`、`availability:'installation'`、`readOnlyReason:'unaddressable'`、各带一个组件行）列进贡献的“内置插件”工作区 section，选中后由 dsh 原生详情页展示 hero、描述、版本、只读状态行、组件区和概述文档。服务端内置插件由后端 bundle 列表给出，带宿主 inventory 的实时组件行与本地化 README 文档；后端看不到的客户端内置插件由 bridge 追加，带一个活动的合成客户端组件行，拿不到 README 时用内置元数据生成 markdown，因此详情不会落进 dsh 的空组件/详情读取失败状态。dsh 的配置 ledger 保持为空（不出现任何 dsh 官方 bundle、条目或预设）；dsh 的插件管理文案由 `locales.ts` 的 `dsh.*` 键覆盖，使安装弹窗的标题、提示与“填入示例”预设只描述 lucky 插件（只读原因文案也一并覆盖）；后端也独立拒绝非 lucky 的 spec。lucky 只贡献一个槽位：`plugins.add.actions` 打开 npm `lucky-agent` 搜索（`plugins.search`），选中条目交给 dsh 安装弹窗（`installFrom`）。`dsh/*.js` 是带本地 `.d.ts` 类型的运行时代理，指向 dsh 源码（dsh 客户端源码按 React 19 类型编写，lucky 用 React 18 编译）。事件 socket 的 `plugins.changed` 与安装/更新进度事件驱动 dsh 的 controller（`appendLog` / `installProgress` / `updateProgress`）。
